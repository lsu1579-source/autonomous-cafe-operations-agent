import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS } from '../src/config/products.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runSimulation } from '../src/sim/engine.js';
import { computeForecastErrors } from '../src/sim/forecastAccuracy.js';
import { createFixedOrderStrategy } from '../src/strategies/fixedOrder.js';
import { createMovingAverageStrategy } from '../src/strategies/movingAverage.js';
import { createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';
import { EARLY_DAYS, LATE_DAYS, RUN_TOTAL_KEYS, decisionRecordCounts, forecastErrorSums, runExperiment, summarizeRun } from '../src/experiment/runner.js';
import { fingerprint } from '../src/experiment/fingerprint.js';
import { AC5_EVIDENCE, judgeAC5 } from '../src/experiment/criteria.js';
import { REFERENCE_SALES_SENSITIVITY_PERCENTS, scaleReferenceSales, withScaledReferenceSales } from '../src/experiment/referenceSales.js';
import { runTuning } from '../src/experiment/tuning.js';
import { DEFAULT_PARAMS, PARAMETER_CANDIDATES } from '../src/experiment/candidates.js';
import { buildFinalEvaluationPlan } from '../src/experiment/plan.js';
import { runEvaluation, stockoutCorrectionEffect } from '../src/experiment/evaluation.js';
import { STATUS } from '../src/experiment/criteria.js';
import { SEED_SETS } from '../src/experiment/seeds.js';

const SEEDS = ['runner-a', 'runner-b'];
const DAYS = 30;

/** 시나리오 생성 횟수를 세는 generate */
function countingGenerate() {
  const calls = [];
  const generate = (opts) => {
    calls.push(opts.seed);
    return generateScenario(opts);
  };
  return { generate, calls };
}

/** create 호출 횟수를 세는 전략 정의 */
function countingStrategy(def) {
  let created = 0;
  return {
    get created() {
      return created;
    },
    definition: { ...def, create: () => ((created += 1), def.create()) },
  };
}

const baseConditions = () => [
  { key: 'fixed', strategy: createFixedOrderStrategy(), closingDiscount: false },
  { key: 'ma', strategy: createMovingAverageStrategy(), closingDiscount: false },
  { key: 'agent', strategy: createAdaptiveAgent(), closingDiscount: false },
];

test('반복 실행: 시드마다 시나리오 1번 생성, 실행마다 create 1번, 실행 횟수 = 시드 × 조건, 같은 설정이면 결과 동일', () => {
  const { generate, calls } = countingGenerate();
  const agent = countingStrategy(createAdaptiveAgent());
  const conditions = [...baseConditions().slice(0, 2), { key: 'agent', strategy: agent.definition, closingDiscount: false }];
  const progress = [];
  const r1 = runExperiment({ durationDays: DAYS, seeds: SEEDS, purpose: 'test', conditions, generate, onProgress: (p) => progress.push(p) });
  assert.deepEqual(calls, SEEDS);
  assert.equal(r1.scenarioCount, 2);
  assert.equal(r1.executionCount, 6);
  assert.equal(agent.created, 2, '시드마다 새 인스턴스');
  assert.equal(progress.length, 6);
  assert.deepEqual(progress.at(-1), { done: 6, total: 6, seed: 'runner-b', key: 'agent' });
  assert.deepEqual(Object.keys(r1.runs), ['fixed', 'ma', 'agent']);
  for (const recs of Object.values(r1.runs)) assert.deepEqual(recs.map((r) => r.seed), SEEDS);
  assert.ok(Object.isFrozen(r1) && Object.isFrozen(r1.runs.agent));
  assert.deepEqual(r1.conditions.map((c) => c.strategyId), conditions.map((c) => c.strategy.id));

  const r2 = runExperiment({ durationDays: DAYS, seeds: SEEDS, purpose: 'test', conditions: baseConditions() });
  assert.equal(JSON.stringify(r2.runs), JSON.stringify(r1.runs), '재현성');
});

test('독립성: 조건 순서·시드 순서·함께 실행한 조건과 무관하게 같은 결과 (상태 오염 없음)', () => {
  const all = runExperiment({ durationDays: DAYS, seeds: SEEDS, purpose: 'test', conditions: baseConditions() });
  const reversed = runExperiment({ durationDays: DAYS, seeds: [...SEEDS].reverse(), purpose: 'test', conditions: baseConditions().reverse() });
  const alone = runExperiment({ durationDays: DAYS, seeds: [SEEDS[1]], purpose: 'test', conditions: [baseConditions()[2]] });
  for (const key of ['fixed', 'ma', 'agent']) {
    const bySeed = (recs) => Object.fromEntries(recs.map((r) => [r.seed, r]));
    assert.deepEqual(bySeed(reversed.runs[key]), bySeed(all.runs[key]), key);
  }
  assert.deepEqual(alone.runs.agent[0], all.runs.agent[1]);
  // 같은 전략 정의를 두 조건에 써도 인스턴스가 따로 만들어진다
  const def = createAdaptiveAgent();
  const twice = runExperiment({
    durationDays: DAYS,
    seeds: [SEEDS[0]],
    purpose: 'test',
    conditions: [
      { key: 'a1', strategy: def, closingDiscount: false },
      { key: 'a2', strategy: def, closingDiscount: false },
    ],
  });
  assert.deepEqual(twice.runs.a1, twice.runs.a2);
  assert.deepEqual(twice.runs.a1[0], all.runs.agent[0]);
  // 직접 runSimulation한 결과와 같다
  const directResult = runSimulation({ scenario: generateScenario({ seed: SEEDS[0], durationDays: DAYS }), strategy: createAdaptiveAgent() });
  const direct = summarizeRun(directResult, SEEDS[0], { durationDays: DAYS, discountExpected: false });
  const { fingerprints, ...summaryOnly } = all.runs.agent[0];
  assert.deepEqual(direct, summaryOnly);
  assert.equal(fingerprints.result, fingerprint(directResult), '운영 결과 전체 지문');
  assert.equal(fingerprints.scenario, fingerprint(generateScenario({ seed: SEEDS[0], durationDays: DAYS })), '시나리오 지문');
  assert.equal(all.scenarioFingerprints[SEEDS[0]], fingerprints.scenario);
});

test('입력 검사: 시나리오를 만들기 전에 잘못된 시드·조건·기간을 거부한다', () => {
  const { generate, calls } = countingGenerate();
  const ok = { durationDays: DAYS, seeds: SEEDS, purpose: 'test', conditions: baseConditions(), generate };
  const bad = (patch, Err) => assert.throws(() => runExperiment({ ...ok, ...patch }), Err);
  bad({ durationDays: 45 }, RangeError);
  bad({ seeds: [] }, TypeError);
  bad({ seeds: ['runner-a', , 'runner-b'] }, /희소 배열/); // eslint-disable-line no-sparse-arrays
  bad({ seeds: ['runner-a', 'runner-a'] }, RangeError);
  bad({ seeds: ['runner-a', 3] }, TypeError);
  bad({ seeds: [SEED_SETS.development[0]] }, RangeError); // test 용도에 예약 접두사
  bad({ seeds: [SEED_SETS.tuning[0]] }, RangeError);
  bad({ seeds: [SEED_SETS.evaluation[0]] }, RangeError);
  bad({ seeds: [SEED_SETS.evaluation[0]], purpose: 'evaluation' }, RangeError); // 허용 플래그 없음
  bad({ seeds: ['runner-a'], purpose: 'tuning' }, RangeError); // 선정 시드 목록에 없음
  bad({ purpose: 'production' }, TypeError);
  bad({ conditions: [] }, TypeError);
  bad({ conditions: [baseConditions()[0], , baseConditions()[1]] }, /희소 배열/); // eslint-disable-line no-sparse-arrays
  bad({ conditions: [baseConditions()[0], { ...baseConditions()[1], key: 'fixed' }] }, RangeError);
  bad({ conditions: [{ ...baseConditions()[0], extra: 1 }] }, TypeError);
  bad({ conditions: [{ ...baseConditions()[0], key: 'bad key' }] }, TypeError);
  bad({ conditions: [{ ...baseConditions()[0], closingDiscount: 'no' }] }, TypeError);
  bad({ conditions: [{ key: 'x', strategy: {}, closingDiscount: false }] }, TypeError);
  bad({ conditions: [null] }, TypeError);
  bad({ generate: 'nope' }, TypeError);
  bad({ onProgress: 1 }, TypeError);
  assert.deepEqual(calls, [], '거부된 실행은 시나리오를 만들지 않는다');
});

const r0 = (scenario) => runSimulation({ scenario, strategy: createFixedOrderStrategy() });

test('실행 요약: 기존 지표·예측 오차 계산과 일치, 상품별 합 = 전체, 결정 이유 점검', () => {
  const scenario = generateScenario({ seed: 'runner-summary', durationDays: DAYS });
  for (const closingDiscount of [false, true]) {
    const result = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount });
    const s = summarizeRun(result, 'runner-summary', { durationDays: DAYS, discountExpected: closingDiscount });
    assert.equal(s.durationDays, DAYS);
    assert.equal(s.closingDiscount, closingDiscount);
    for (const k of RUN_TOTAL_KEYS) {
      const expected = k === 'discountRevenue' ? result.metrics.discount.total.discountRevenue : result.metrics.total[k];
      assert.equal(s.totals[k], expected, k);
      assert.ok(Number.isSafeInteger(s.totals[k]), `${k} 정수`);
      assert.equal(PRODUCT_IDS.reduce((acc, id) => acc + s.byProduct[id][k], 0), s.totals[k], `${k} 상품별 합`);
    }
    // 예측 오차: 기존 computeForecastErrors와 같은 MAE·건수
    const cases = [
      [s.forecast.early, 0, EARLY_DAYS - 1],
      [s.forecast.late, DAYS - LATE_DAYS, DAYS - 1],
    ];
    for (const [sums, fromDay, toDay] of cases) {
      const ref = computeForecastErrors(result, { fromDay, toDay });
      assert.equal(sums.count, ref.overall.count);
      assert.equal(sums.missing, ref.overall.missing);
      assert.ok(Math.abs(sums.absErrorSum / sums.count - ref.overall.mae) < 1e-12);
      for (const id of PRODUCT_IDS) {
        assert.equal(sums.byProduct[id].count, ref.byProduct[id].count);
        if (ref.byProduct[id].mae !== null) assert.ok(Math.abs(sums.byProduct[id].absErrorSum / sums.byProduct[id].count - ref.byProduct[id].mae) < 1e-12);
      }
      assert.equal(sums.count + sums.missing, (toDay - fromDay + 1) * PRODUCT_IDS.length);
    }
    // 결정 이유: 개업 전 + 0 ~ 28일차 발주 결정(마지막 날은 발주 없음) = 30 × 5, 할인 켬이면 30일 × 5
    assert.deepEqual({ ...s.reasons }, {
      orderDecisionsExpected: DAYS * PRODUCT_IDS.length,
      orderDecisionsRecorded: DAYS * PRODUCT_IDS.length,
      ordersWithReason: DAYS * PRODUCT_IDS.length,
      unexpectedOrderDecisions: 0,
      discountDecisionsExpected: closingDiscount ? DAYS * PRODUCT_IDS.length : 0,
      discountDecisionsRecorded: closingDiscount ? DAYS * PRODUCT_IDS.length : 0,
      discountsWithReason: closingDiscount ? DAYS * PRODUCT_IDS.length : 0,
    });
    assert.equal(result.dailyLog.at(-1).decision, null, '마지막 날 발주 없음은 정상');
    assert.equal(JSON.stringify(s).includes('dailyLog'), false, '일별 로그는 남기지 않는다');
  }
  // 이유가 비어 있는 결정은 이유 있음으로 세지 않는다 (엔진이 막는 상황을 결과 사본으로 흉내 냄)
  const tampered = structuredClone(runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true }));
  tampered.dailyLog[3].decision.orders.cake.reason = ' ';
  delete tampered.dailyLog[4].discount.decision.bagel.reason;
  const t = summarizeRun(tampered, 'runner-summary', { durationDays: DAYS, discountExpected: true });
  assert.equal(t.reasons.orderDecisionsRecorded, t.reasons.orderDecisionsExpected);
  assert.equal(t.reasons.ordersWithReason, t.reasons.orderDecisionsExpected - 1);
  assert.equal(t.reasons.discountsWithReason, t.reasons.discountDecisionsExpected - 1);
  // 할인 결정을 지원하지 않는 전략은 할인을 켜도 예상 할인 결정 0건 (정상 제외)
  const fixedOn = summarizeRun(runSimulation({ scenario, strategy: createFixedOrderStrategy(), closingDiscount: true }), 'runner-summary', {
    durationDays: DAYS,
    discountExpected: false,
  });
  assert.equal(fixedOn.reasons.discountDecisionsExpected, 0);
  assert.equal(fixedOn.reasons.discountDecisionsRecorded, 0);
  assert.throws(() => summarizeRun(r0(scenario), 'runner-summary', { durationDays: DAYS }), TypeError, '예상값 필수');
  assert.throws(() => summarizeRun(r0(scenario), 'runner-summary', { durationDays: 60, discountExpected: false }), RangeError, '운영 기간 불일치');
  // forecastErrorSums는 임의 구간에도 computeForecastErrors와 같다
  const r = runSimulation({ scenario, strategy: createMovingAverageStrategy() });
  for (const [a, b] of [[0, 0], [3, 17], [0, DAYS - 1]]) {
    const mine = forecastErrorSums(r, a, b);
    const ref = computeForecastErrors(r, { fromDay: a, toDay: b });
    assert.equal(mine.count, ref.overall.count);
    assert.equal(mine.missing, ref.overall.missing);
    if (ref.overall.mae !== null) assert.ok(Math.abs(mine.absErrorSum / mine.count - ref.overall.mae) < 1e-12);
  }
});

test('참고 판매량 래퍼: 100%는 원래 전략과 결과 동일, 80·120%는 정수 반올림값, 다른 context 항목은 그대로', () => {
  assert.deepEqual(REFERENCE_SALES_SENSITIVITY_PERCENTS, [80, 100, 120]);
  assert.deepEqual(OPENING_REFERENCE_SALES, { sandwich: 18, bagel: 12, cake: 6, pudding: 8, cookie: 22 });
  assert.deepEqual(scaleReferenceSales(OPENING_REFERENCE_SALES, 80), { sandwich: 14, bagel: 10, cake: 5, pudding: 6, cookie: 18 });
  assert.deepEqual(scaleReferenceSales(OPENING_REFERENCE_SALES, 120), { sandwich: 22, bagel: 14, cake: 7, pudding: 10, cookie: 26 });
  assert.deepEqual(scaleReferenceSales(OPENING_REFERENCE_SALES, 100), OPENING_REFERENCE_SALES);
  assert.deepEqual(scaleReferenceSales({ sandwich: 5, bagel: 15, cake: 25, pudding: 1, cookie: 3 }, 50), { sandwich: 3, bagel: 8, cake: 13, pudding: 1, cookie: 2 }, '0.5는 올림');
  assert.throws(() => scaleReferenceSales({ ...OPENING_REFERENCE_SALES, cake: 1 }, 10), RangeError, '0이 되면 거부');
  assert.throws(() => scaleReferenceSales(OPENING_REFERENCE_SALES, 0), RangeError);
  assert.throws(() => scaleReferenceSales(OPENING_REFERENCE_SALES, 80.5), RangeError);
  assert.throws(() => withScaledReferenceSales({}, 80), TypeError);

  const scenario = generateScenario({ seed: 'runner-ref', durationDays: DAYS });
  for (const make of [createFixedOrderStrategy, createAdaptiveAgent]) {
    const plain = runSimulation({ scenario, strategy: make(), closingDiscount: true });
    const wrapped = runSimulation({ scenario, strategy: withScaledReferenceSales(make(), 100), closingDiscount: true });
    assert.equal(JSON.stringify(wrapped.dailyLog), JSON.stringify(plain.dailyLog), `${make().id} 100%`);
    assert.deepEqual(wrapped.metrics, plain.metrics);
  }

  // 전달되는 context: 참고 판매량만 바뀌고 나머지 항목·값·키 순서는 같다
  const seen = [];
  const spy = {
    id: 'spy',
    name: 'spy',
    create: () => ({
      decideOrders(ctx) {
        seen.push(ctx);
        return createFixedOrderStrategy().create().decideOrders(ctx);
      },
    }),
  };
  runSimulation({ scenario, strategy: spy });
  const original = seen.splice(0);
  const def = withScaledReferenceSales(spy, 120);
  assert.equal(def.id, 'spy-ref120');
  // 같은 원래 context를 래퍼에 직접 넘겨, 안쪽 전략이 받는 context를 비교한다(뒤 날짜의 기록은 발주에 따라 달라지므로)
  const instance = def.create();
  for (const ctx of original) instance.decideOrders(ctx);
  assert.equal(seen.length, original.length);
  seen.forEach((ctx, i) => {
    assert.ok(Object.isFrozen(ctx));
    assert.deepEqual(Object.keys(ctx), Object.keys(original[i]));
    assert.deepEqual(ctx.openingReferenceSales, { sandwich: 22, bagel: 14, cake: 7, pudding: 10, cookie: 26 });
    assert.deepEqual({ ...ctx, openingReferenceSales: null }, { ...original[i], openingReferenceSales: null });
    for (const k of Object.keys(ctx)) if (k !== 'openingReferenceSales') assert.equal(ctx[k], original[i][k], `${k}는 같은 객체를 그대로 넘긴다`);
  });
  assert.deepEqual(original[0].openingReferenceSales, OPENING_REFERENCE_SALES, '원래 context는 바뀌지 않는다');
  // 80%면 고정 발주의 결과가 실제로 달라진다 (래퍼가 효과를 낸다)
  const r80 = runSimulation({ scenario, strategy: withScaledReferenceSales(createFixedOrderStrategy(), 80) });
  const r100 = runSimulation({ scenario, strategy: createFixedOrderStrategy() });
  assert.ok(r80.metrics.total.orderedQuantity < r100.metrics.total.orderedQuantity);
});

test('파라미터 선정 축소 실행(테스트 시드): 공식 실행이 아님을 표시하고, 선정 결과 구조와 실행 횟수를 남긴다', () => {
  const tuning = runTuning({ seeds: SEEDS, durationDays: DAYS, purpose: 'test', strategyKeys: ['fixedOrder', 'movingAverage'] });
  assert.equal(tuning.official, false);
  assert.equal(tuning.executionCount, 100);
  assert.equal(tuning.scenarioCount, 2);
  assert.equal(tuning.conditionCount, 50);
  for (const key of ['fixedOrder', 'movingAverage']) {
    const s = tuning.strategies[key];
    assert.equal(s.candidates.length, 25);
    assert.equal(s.ranking.length, 25);
    assert.equal(s.ranking[0].id, s.selection.candidateId);
    assert.equal(s.ranking[0].differenceFromBestMean, 0);
    const best = Math.max(...s.candidates.map((c) => c.summary.profit.sum));
    assert.equal(s.selection.bestProfitSum, best);
    assert.equal(s.candidates.find((c) => c.id === s.selection.candidateId).summary.profit.sum, best);
    assert.deepEqual(tuning.selectedParams[key], s.selection.params);
    assert.equal(s.defaultCandidateId, PARAMETER_CANDIDATES[key].find((c) => c.isDefault).id);
    assert.equal(s.selectedVsDefault.seedCount, 2);
  }
  assert.throws(() => runTuning({ seeds: SEEDS, durationDays: DAYS, purpose: 'evaluation', strategyKeys: ['fixedOrder'] }), RangeError);
});

test('최종 평가 계획: 겹치는 조건은 한 번만 실행하고 논리 조건 수와 실행 조건 수를 따로 기록', () => {
  const allDefault = buildFinalEvaluationPlan(DEFAULT_PARAMS);
  assert.equal(allDefault.logicalConditionCount, 10);
  assert.equal(allDefault.executionConditionCount, 6, '선정값 = 기본값이면 기본 4개 조건이 재사용된다');
  const byKey = Object.fromEntries(allDefault.logicalConditions.map((c) => [c.key, c]));
  assert.equal(byKey['adaptiveAgent-default'].executionKey, byKey['adaptiveAgent-selected'].executionKey);
  assert.notEqual(byKey['adaptiveAgent-selected-closing-discount'].executionKey, byKey['adaptiveAgent-selected'].executionKey);
  assert.equal(byKey['adaptiveAgent-selected-no-stockout-correction'].params.stockoutCorrection, false);
  assert.equal(allDefault.executionConditions.reduce((n, c) => n + c.logicalConditions.length, 0), 10);

  const changed = buildFinalEvaluationPlan({ ...DEFAULT_PARAMS, movingAverage: { orderFactor: 1.3, windowDays: 5 } });
  assert.equal(changed.executionConditionCount, 7);
  assert.throws(() => buildFinalEvaluationPlan({ fixedOrder: DEFAULT_PARAMS.fixedOrder }), TypeError);
  assert.throws(() => buildFinalEvaluationPlan({ ...DEFAULT_PARAMS, extra: {} }), TypeError);
  assert.throws(() => buildFinalEvaluationPlan({ ...DEFAULT_PARAMS, adaptiveAgent: { ...DEFAULT_PARAMS.adaptiveAgent, stockoutCorrection: false } }), RangeError);
  assert.throws(() => buildFinalEvaluationPlan({ ...DEFAULT_PARAMS, fixedOrder: { orderFactor: 9 } }));
});

test('최종 평가 실행 흐름(테스트 시드, 30일): 재현성 재실행, 비교 결과, 조건이 최종 기준과 다르면 판단 불가', () => {
  const plan = buildFinalEvaluationPlan(DEFAULT_PARAMS);
  const { generate, calls } = countingGenerate();
  const ev = runEvaluation({ plan, seeds: SEEDS, purpose: 'test', durationDays: DAYS, generate });
  assert.equal(ev.executionCount, 12, '실행 조건 6 × 시드 2');
  assert.equal(ev.reproducibilityExecutionCount, 12);
  assert.equal(calls.length, 4, '본 실행과 재현성 재실행에서 시드마다 1번씩');
  assert.equal(ev.logicalConditionCount, 10);
  assert.equal(ev.reproducibility.passed, true);
  assert.deepEqual(ev.criteria.map((c) => c.id), ['AC1', 'AC2', 'AC3', 'AC4', 'AC5']);
  for (const c of ev.criteria.slice(0, 4)) assert.equal(c.status, STATUS.NOT_EVALUABLE, c.id);
  assert.equal(ev.criteria[4].status, STATUS.NOT_EVALUABLE, '정보 접근 근거를 넘기지 않았다');
  assert.equal(ev.criteria[4].subChecks.reproducibility.status, STATUS.PASS);
  assert.equal(ev.criteria[4].subChecks.decisionReasons.status, STATUS.PASS);
  assert.equal(ev.overallStatus, STATUS.NOT_EVALUABLE);
  assert.equal(ev.comparisons.agentVsMovingAverage.seedCount, 2);
  const cond = Object.fromEntries(ev.conditions.map((c) => [c.key, c]));
  assert.deepEqual(cond['adaptiveAgent-default'].summary, cond['adaptiveAgent-selected'].summary);
  assert.equal(ev.stockoutCorrection.perSeed.length, 2);
  assert.ok(Array.isArray(ev.stockoutCorrection.worsened));
  // 악화 항목 판정: 손으로 정한 요약으로 확인
  const sm = (profitMean, waste, fill, stockout, early, late) => ({
    ratios: { wasteRate: waste, fillRate: fill },
    means: { stockoutDays: stockout },
    forecast: { early: { mae: early }, late: { mae: late } },
    byProduct: Object.fromEntries(['sandwich', 'bagel', 'cake', 'pudding', 'cookie'].map((id) => [id, { forecast: { early: { mae: early }, late: { mae: id === 'cake' ? late + 1 : late } } }])),
  });
  const eff = stockoutCorrectionEffect(sm(0, 0.05, 0.9, 10, 4, 3), sm(0, 0.04, 0.95, 8, 4, 3), { meanProfitDifference: -100, perSeed: [] });
  assert.deepEqual([...eff.worsened], ['평균 운영이익', '폐기율', '수요 충족률', '평균 품절 상품·일']);
  const eff2 = stockoutCorrectionEffect(sm(0, 0.03, 0.95, 5, 4, 3), { ...sm(0, 0.04, 0.9, 8, 4, 3), byProduct: sm(0, 0, 0, 0, 4, 2).byProduct }, { meanProfitDifference: 0, perSeed: [] });
  assert.deepEqual([...eff2.worsened], ['sandwich 후기 MAE', 'bagel 후기 MAE', 'cake 후기 MAE', 'pudding 후기 MAE', 'cookie 후기 MAE']);
  assert.throws(() => runEvaluation({ plan, seeds: [SEED_SETS.evaluation[0]], purpose: 'evaluation', durationDays: DAYS, generate }), RangeError);
  assert.equal(calls.length, 4, '허용 플래그 없는 최종 평가 시드는 생성 전에 거부');
  assert.throws(() => runEvaluation({ plan: {}, seeds: SEEDS, purpose: 'test' }), TypeError);
  // 재실행 결과가 다르면 재현성 실패로 기록하고 AC5는 미달
  let n = 0;
  const unstable = (opts) => generateScenario({ ...opts, seed: n++ < 2 ? opts.seed : `${opts.seed}-changed` });
  const ev2 = runEvaluation({ plan, seeds: SEEDS, purpose: 'test', durationDays: DAYS, generate: unstable });
  assert.equal(ev2.reproducibility.passed, false);
  assert.equal(ev2.criteria[4].subChecks.reproducibility.status, STATUS.FAIL);
  assert.equal(ev2.criteria[4].status, STATUS.FAIL);
  // 재실행에서 운영 결과·요약은 같고 시나리오의 기록용 이름(seed 표시)만 다르면: 요약 비교로는 못 찾고 지문 비교로 찾는다
  let m = 0;
  const relabeled = (opts) => {
    const sc = generateScenario(opts);
    return m++ < 2 ? sc : { ...sc, seed: `${sc.seed}-relabeled` };
  };
  const ev3 = runEvaluation({ plan, seeds: SEEDS, purpose: 'test', durationDays: DAYS, generate: relabeled, checkReproducibility: true });
  assert.equal(ev3.reproducibility.passed, false);
  assert.equal(ev3.reproducibility.differingRuns.length, 12, '모든 실행의 시나리오 지문이 다르다');
  assert.equal(ev3.reproducibility.comparedResultFingerprints, 12);
  assert.equal(ev3.reproducibility.comparedScenarioFingerprints, 2);
  assert.equal(ev.reproducibility.differingRuns.length, 0);
  assert.equal(ev.selection, null, '선정 결과 문서 없이 실행한 개발·테스트 흐름');
});

test('AC5 결정 기록 완전성 (수정 전 재현 사례): 기록이 빠지면 예상 건수보다 기록이 적어 AC5가 통과하지 않는다', () => {
  const scenario = generateScenario({ seed: 'runner-ac5', durationDays: 60 });
  const result = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true });
  const exp = { durationDays: 60, discountExpected: true };
  const judge = (reasons) =>
    judgeAC5({ informationAccess: { passed: true, testFiles: [...AC5_EVIDENCE.informationAccess.testFiles] }, reproducibility: { passed: true, comparedRuns: 1 }, decisionReasons: reasons });
  const ok = summarizeRun(result, 'runner-ac5', exp).reasons;
  assert.deepEqual(
    [ok.orderDecisionsExpected, ok.orderDecisionsRecorded, ok.ordersWithReason, ok.discountDecisionsExpected, ok.discountDecisionsRecorded, ok.discountsWithReason],
    [300, 300, 300, 300, 300, 300],
  );
  assert.equal(judge(ok).status, STATUS.PASS);

  // 0일차 발주 결정 기록을 없애고, 0일차 할인 기록의 supported를 false로 바꾼 사본
  const t = structuredClone(result);
  t.dailyLog[0].decision = null;
  t.dailyLog[0].discount.supported = false;
  const bad = summarizeRun(t, 'runner-ac5', exp).reasons;
  assert.deepEqual(
    [bad.orderDecisionsExpected, bad.orderDecisionsRecorded, bad.ordersWithReason, bad.discountDecisionsExpected, bad.discountDecisionsRecorded, bad.discountsWithReason],
    [300, 295, 295, 300, 295, 295],
  );
  assert.equal(judge(bad).status, STATUS.FAIL);

  // 개업 전 결정 기록 누락, 상품 하나의 기록 누락, 할인 기록 전체 누락, 마지막 날 예상 밖 발주 기록
  const t2 = structuredClone(result);
  t2.preOpening.decision = null;
  delete t2.dailyLog[5].decision.orders.cookie;
  t2.dailyLog[7].discount = { enabled: false };
  t2.dailyLog[59].decision = structuredClone(result.dailyLog[58].decision);
  const bad2 = decisionRecordCounts(t2, exp);
  // 이렇게 손상된 결과는 기존 예측 오차 계산이 거부하므로 실행 요약 자체가 만들어지지 않는다(통과하지 않음)
  assert.throws(() => summarizeRun(t2, 'runner-ac5', exp));
  assert.equal(bad2.orderDecisionsRecorded, 300 - 5 - 1);
  assert.equal(bad2.discountDecisionsRecorded, 300 - 5);
  assert.equal(bad2.unexpectedOrderDecisions, 1);
  assert.equal(judge(bad2).status, STATUS.FAIL);

  // 예상 할인 결정 여부는 실행 조건에서 정한다: 할인을 켜고 지원하는 전략인데 기록이 모두 미지원으로 바뀌어도 놓치지 않는다
  const t3 = structuredClone(result);
  for (const d of t3.dailyLog) d.discount.supported = false;
  const bad3 = summarizeRun(t3, 'runner-ac5', exp).reasons;
  assert.equal(bad3.discountDecisionsExpected, 300);
  assert.equal(bad3.discountDecisionsRecorded, 0);
  assert.equal(judge(bad3).status, STATUS.FAIL);
});

test('반복 실행의 할인 결정 예상 건수는 실행 조건(할인 켬 + 전략의 할인 결정 지원)으로 정한다', () => {
  const ex = runExperiment({
    durationDays: DAYS,
    seeds: [SEEDS[0]],
    purpose: 'test',
    conditions: [
      { key: 'agent-on', strategy: createAdaptiveAgent(), closingDiscount: true },
      { key: 'agent-off', strategy: createAdaptiveAgent(), closingDiscount: false },
      { key: 'fixed-on', strategy: createFixedOrderStrategy(), closingDiscount: true },
    ],
  });
  const exp = (k) => ex.runs[k][0].reasons.discountDecisionsExpected;
  assert.equal(exp('agent-on'), DAYS * PRODUCT_IDS.length);
  assert.equal(exp('agent-off'), 0);
  assert.equal(exp('fixed-on'), 0, '할인 미지원 전략은 정상 제외');
  assert.equal(ex.runs['agent-on'][0].reasons.discountsWithReason, DAYS * PRODUCT_IDS.length);
});

test('할인 결정 지원 여부는 전략 인스턴스를 만든 시점에 정한다: 실행 중 할인 결정을 버린 전략은 기록 누락으로 드러난다', () => {
  // 만들 때는 decideDiscounts가 있지만 개업 전 발주 때 스스로 지운다. 엔진은 매일 지원 여부를 다시 보므로
  // 운영 기록은 모든 날 supported: false가 되고, 실행이 끝난 뒤의 인스턴스에도 decideDiscounts가 없다.
  const base = createAdaptiveAgent();
  const dropping = {
    ...base,
    create() {
      const inner = base.create();
      const self = {
        decideOrders(ctx) {
          delete self.decideDiscounts;
          return inner.decideOrders(ctx);
        },
        decideDiscounts: (ctx) => inner.decideDiscounts(ctx),
      };
      return self;
    },
  };
  const ex = runExperiment({ durationDays: DAYS, seeds: [SEEDS[0]], purpose: 'test', conditions: [{ key: 'dropping', strategy: dropping, closingDiscount: true }] });
  const r = ex.runs.dropping[0].reasons;
  assert.equal(r.discountDecisionsExpected, DAYS * PRODUCT_IDS.length, '실행 조건(할인 켬 + 만든 시점의 지원)으로 예상');
  assert.equal(r.discountDecisionsRecorded, 0, '지원하지 않음으로 기록된 날은 할인 결정 기록으로 세지 않는다');
  const info = { passed: true, testFiles: [...AC5_EVIDENCE.informationAccess.testFiles] };
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: { passed: true, comparedRuns: 1 }, decisionReasons: r }).status, STATUS.FAIL);
});

test('운영 결과 지문: 요약·운영이익이 같아도 결정 이유 한 문장이 바뀌면 지문이 달라진다', () => {
  const scenario = generateScenario({ seed: 'runner-fp', durationDays: DAYS });
  const result = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true });
  const exp = { durationDays: DAYS, discountExpected: true };
  const changed = structuredClone(result);
  changed.dailyLog[10].decision.orders.cake.reason = '바뀐 이유 문장';
  // 수정 전 재현: 요약은 완전히 같다
  assert.equal(JSON.stringify(summarizeRun(changed, 'x', exp)), JSON.stringify(summarizeRun(result, 'x', exp)));
  assert.notEqual(fingerprint(changed), fingerprint(result));
  for (const mutate of [
    (r) => (r.dailyLog[3].discount.decision.sandwich.reason = '다른 할인 이유'),
    (r) => (r.dailyLog[3].decision.orders.bagel.forecast += 0.5),
    (r) => (r.publicLog.history[2].sold.cake += 1),
    (r) => (r.metrics.total.operatingProfit += 1),
  ]) {
    const c = structuredClone(result);
    mutate(c);
    assert.notEqual(fingerprint(c), fingerprint(result));
  }
  assert.equal(fingerprint(structuredClone(result)), fingerprint(result), '복사본은 같은 지문');
  const sc2 = structuredClone(scenario);
  sc2.days[0].walkInDemand.cake += 1;
  assert.notEqual(fingerprint(sc2), fingerprint(scenario), '시나리오 지문');
});

test('재현성 검사: 운영 요약이 같고 결정 이유만 달라지는 비결정적 전략도 찾아낸다', () => {
  // 인스턴스를 만들 때마다 이유 문장의 번호만 달라지는 전략(발주량·예측값은 같음)
  let instances = 0;
  const base = createAdaptiveAgent();
  const flaky = {
    ...base,
    create() {
      const inner = base.create();
      const serial = (instances += 1);
      return {
        decideOrders(ctx) {
          const d = inner.decideOrders(ctx);
          const orders = Object.fromEntries(Object.entries(d.orders).map(([id, o]) => [id, { ...o, reason: `${o.reason} (#${serial})` }]));
          return { orders };
        },
        decideDiscounts: (ctx) => inner.decideDiscounts(ctx),
      };
    },
  };
  const conditions = () => [{ key: 'flaky', strategy: flaky, closingDiscount: false }];
  const r1 = runExperiment({ durationDays: DAYS, seeds: [SEEDS[0]], purpose: 'test', conditions: conditions() });
  const r2 = runExperiment({ durationDays: DAYS, seeds: [SEEDS[0]], purpose: 'test', conditions: conditions() });
  const strip = (rec) => {
    const { fingerprints, ...rest } = rec;
    return rest;
  };
  assert.deepEqual(strip(r1.runs.flaky[0]), strip(r2.runs.flaky[0]), '요약은 같다');
  assert.notEqual(r1.runs.flaky[0].fingerprints.result, r2.runs.flaky[0].fingerprints.result, '운영 결과 지문은 다르다');
  assert.equal(r1.runs.flaky[0].fingerprints.scenario, r2.runs.flaky[0].fingerprints.scenario);
});
