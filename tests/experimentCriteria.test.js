import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTIVE_AGENT_DEFAULTS } from '../src/agent/adaptiveAgent.js';
import { MOVING_AVERAGE_DEFAULTS } from '../src/strategies/movingAverage.js';
import {
  AC5_EVIDENCE,
  FINAL_REQUIREMENTS,
  STATUS,
  combineStatuses,
  judgeAC1,
  judgeAC2,
  judgeAC3,
  judgeAC4,
  judgeAC5,
} from '../src/experiment/criteria.js';
import { makeRunRecord, officialForecastSpec, profitRecord } from './support/experimentFixtures.js';
import { SEED_SETS } from '../src/experiment/seeds.js';

const { PASS, FAIL, NOT_EVALUABLE } = STATUS;
/** 테스트용 축소 요구 조건: 용도 test, 시드 2개(c-1, c-2). 판정 규칙과 임계값은 최종 평가와 같다 */
const REQ = Object.freeze({ ...FINAL_REQUIREMENTS, purpose: 'test', seedCount: 2, seeds: Object.freeze(['c-1', 'c-2']) });

const agentCond = (records, extra = {}) => ({
  purpose: 'test',
  durationDays: 60,
  closingDiscount: false,
  strategyKey: 'adaptiveAgent',
  params: ADAPTIVE_AGENT_DEFAULTS,
  records,
  ...extra,
});
const maCond = (records, extra = {}) => ({
  purpose: 'test',
  durationDays: 60,
  closingDiscount: false,
  strategyKey: 'movingAverage',
  params: MOVING_AVERAGE_DEFAULTS,
  records,
  ...extra,
});
const twoProfits = (a, b) => [profitRecord('c-1', a), profitRecord('c-2', b)];

test('기준 상수: 최종 평가 조건은 60일·시드 100개·최종 평가 용도, 임계값 3%·90%', () => {
  assert.equal(FINAL_REQUIREMENTS.durationDays, 60);
  assert.equal(FINAL_REQUIREMENTS.seedCount, 100);
  assert.equal(FINAL_REQUIREMENTS.purpose, 'evaluation');
  assert.equal(FINAL_REQUIREMENTS.profitImprovementNumerator / FINAL_REQUIREMENTS.profitImprovementDenominator, 0.03);
  assert.equal(FINAL_REQUIREMENTS.fillRateNumerator / FINAL_REQUIREMENTS.fillRateDenominator, 0.9);
  assert.equal(combineStatuses([PASS, PASS]), PASS);
  assert.equal(combineStatuses([PASS, NOT_EVALUABLE]), NOT_EVALUABLE);
  assert.equal(combineStatuses([NOT_EVALUABLE, FAIL]), FAIL);
  assert.equal(combineStatuses([]), NOT_EVALUABLE);
});

test('AC1: 정확히 3% 개선은 통과, 3% 미만은 미달 (정수 합계 비교)', () => {
  // 이동평균 합계 2,000,000 → 3%는 2,060,000
  const ma = maCond(twoProfits(1_000_000, 1_000_000));
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(1_030_000, 1_030_000)), movingAverage: ma }, REQ).status, PASS);
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(1_030_000, 1_029_999)), movingAverage: ma }, REQ).status, FAIL);
  const r = judgeAC1({ agent: agentCond(twoProfits(1_100_000, 1_000_000)), movingAverage: ma }, REQ);
  assert.equal(r.status, PASS);
  assert.equal(r.measured.improvement, 0.05);
  // 부동소수점으로 계산하면 경계가 흔들리는 값: 이동평균 합 100, 에이전트 합 103 → 정확히 3%
  assert.equal(
    judgeAC1({ agent: agentCond(twoProfits(50, 53)), movingAverage: maCond(twoProfits(40, 60)) }, REQ).status,
    PASS,
  );
});

test('AC1: 데이터 누락·조건 불일치·비교 기준 이익 0 이하는 판단 불가(통과로 처리하지 않음)', () => {
  const ok = agentCond(twoProfits(200, 200));
  const ma = maCond(twoProfits(100, 100));
  const ne = (args, req = REQ) => {
    const r = judgeAC1(args, req);
    assert.equal(r.status, NOT_EVALUABLE, JSON.stringify(r.problems));
    return r;
  };
  ne({ agent: ok, movingAverage: undefined });
  ne({ agent: agentCond([profitRecord('c-1', 200)]), movingAverage: maCond([profitRecord('c-1', 100)]) }, REQ); // 시드 수 부족
  ne({ agent: ok, movingAverage: ma }, FINAL_REQUIREMENTS); // 용도·시드 수 불일치
  ne({ agent: agentCond([profitRecord('c-1', 200), profitRecord('c-3', 200)]), movingAverage: ma }); // 시드 목록 다름
  ne({ agent: agentCond(twoProfits(200, 200), { closingDiscount: true }), movingAverage: ma }); // 할인 켬
  ne({ agent: agentCond(twoProfits(200, 200), { params: { ...ADAPTIVE_AGENT_DEFAULTS, stockoutCorrection: false } }), movingAverage: ma });
  ne({ agent: agentCond(twoProfits(200, 200), { durationDays: 30 }), movingAverage: ma });
  ne({ agent: agentCond(twoProfits(200, 200), { strategyKey: 'fixedOrder' }), movingAverage: ma });
  ne({ agent: agentCond([profitRecord('c-1', 1), , profitRecord('c-2', 1)]), movingAverage: ma }); // eslint-disable-line no-sparse-arrays
  const zero = ne({ agent: ok, movingAverage: maCond(twoProfits(-50, 50)) });
  assert.match(zero.problems[0], /0 이하/);
});

const effRecord = (seed, { received, disposed, sold, demand }) =>
  makeRunRecord(seed, { products: { sandwich: { operatingProfit: 1, receivedQuantity: received, disposedQuantity: disposed, fullPriceSoldQuantity: sold, totalDemand: demand } } });

test('AC2: 폐기율이 낮아야 하고(같으면 미달) 충족률 90% 경계는 통과, 두 조건 모두 필요', () => {
  const ma = maCond([effRecord('c-1', { received: 100, disposed: 10, sold: 80, demand: 100 }), effRecord('c-2', { received: 100, disposed: 10, sold: 80, demand: 100 })]);
  const agent = (disposed, sold) =>
    agentCond([effRecord('c-1', { received: 100, disposed, sold, demand: 100 }), effRecord('c-2', { received: 100, disposed, sold, demand: 100 })]);
  const pass = judgeAC2({ agent: agent(5, 90), movingAverage: ma }, REQ);
  assert.equal(pass.status, PASS, '충족률 정확히 90%');
  assert.equal(pass.subChecks.fillRate.agent, 0.9);
  const lowFill = judgeAC2({ agent: agent(5, 89), movingAverage: ma }, REQ);
  assert.equal(lowFill.status, FAIL);
  assert.equal(lowFill.subChecks.wasteRate.status, PASS);
  assert.equal(lowFill.subChecks.fillRate.status, FAIL);
  const equalWaste = judgeAC2({ agent: agent(10, 95), movingAverage: ma }, REQ);
  assert.equal(equalWaste.status, FAIL, '폐기율이 같으면 미달');
  assert.equal(equalWaste.subChecks.fillRate.status, PASS);
  // 합산 비율로 판정: 시드별 평균으로는 낮아도 합산으로는 같거나 높으면 미달
  const pooled = judgeAC2(
    {
      agent: agentCond([effRecord('c-1', { received: 10, disposed: 0, sold: 10, demand: 10 }), effRecord('c-2', { received: 190, disposed: 20, sold: 180, demand: 190 })]),
      movingAverage: ma,
    },
    REQ,
  );
  assert.equal(pooled.subChecks.wasteRate.agent, 0.1);
  assert.equal(pooled.subChecks.wasteRate.status, FAIL, '합산 20/200 = 10% = 이동평균 10% (시드별 평균은 5.3%)');
  // 분모 0: 입고 0 → 판단 불가, 정가 총수요 0 → 판단 불가
  const zeroReceived = agentCond([effRecord('c-1', { received: 0, disposed: 0, sold: 9, demand: 10 }), effRecord('c-2', { received: 0, disposed: 0, sold: 9, demand: 10 })]);
  assert.equal(judgeAC2({ agent: zeroReceived, movingAverage: ma }, REQ).status, NOT_EVALUABLE);
  const zeroDemand = agentCond([effRecord('c-1', { received: 10, disposed: 0, sold: 0, demand: 0 }), effRecord('c-2', { received: 10, disposed: 0, sold: 0, demand: 0 })]);
  assert.equal(judgeAC2({ agent: zeroDemand, movingAverage: ma }, REQ).status, NOT_EVALUABLE);
  // 한 조건이 미달이면 다른 조건이 판단 불가여도 미달
  const failAndNe = agentCond([effRecord('c-1', { received: 100, disposed: 50, sold: 0, demand: 0 }), effRecord('c-2', { received: 100, disposed: 50, sold: 0, demand: 0 })]);
  assert.equal(judgeAC2({ agent: failAndNe, movingAverage: ma }, REQ).status, FAIL);
});

const maeRecord = (seed, early, late) =>
  makeRunRecord(seed, { products: { sandwich: { operatingProfit: 1 } }, forecast: { early: { sandwich: early }, late: { sandwich: late } } });

test('AC3: 후기 MAE가 초기보다 낮아야 통과, 같거나 악화되면 미달, 유효 예측이 없으면 판단 불가', () => {
  const cond = (e, l) => agentCond([maeRecord('c-1', e, l), maeRecord('c-2', e, l)]);
  assert.equal(judgeAC3({ agent: cond({ absErrorSum: 28, count: 7 }, { absErrorSum: 90, count: 30 }) }, REQ).status, PASS, '4 → 3');
  assert.equal(judgeAC3({ agent: cond({ absErrorSum: 21, count: 7 }, { absErrorSum: 90, count: 30 }) }, REQ).status, FAIL, '3 → 3 같음');
  assert.equal(judgeAC3({ agent: cond({ absErrorSum: 14, count: 7 }, { absErrorSum: 90, count: 30 }) }, REQ).status, FAIL, '2 → 3 악화');
  const none = judgeAC3({ agent: cond({ absErrorSum: 0, count: 0, missing: 7 }, { absErrorSum: 90, count: 30 }) }, REQ);
  assert.equal(none.status, NOT_EVALUABLE);
  assert.equal(none.measured.earlyMissing, 14);
  // 건수 가중: 시드 1 (7건 오차 28), 시드 2 (1건 오차 1) → 29/8, 시드별 평균 (4 + 1)/2 = 2.5와 다르다
  const weighted = judgeAC3(
    { agent: agentCond([maeRecord('c-1', { absErrorSum: 28, count: 7 }, { absErrorSum: 90, count: 30 }), maeRecord('c-2', { absErrorSum: 1, count: 1 }, { absErrorSum: 90, count: 30 })]) },
    REQ,
  );
  assert.equal(weighted.measured.earlyMae, 29 / 8);
  assert.equal(weighted.status, PASS, '29/8 = 3.625 > 3');
});

test('AC4: 할인 켬의 폐기율이 낮고 이익이 같거나 높아야 통과. 이익 같음은 통과, 폐기율 같음은 미달, 파라미터가 다르면 판단 불가', () => {
  const rec = (seed, profit, disposed, closingDiscount = false) =>
    makeRunRecord(seed, { closingDiscount, products: { sandwich: { operatingProfit: profit, receivedQuantity: 100, disposedQuantity: disposed } } });
  const off = agentCond([rec('c-1', 1000, 10), rec('c-2', 1000, 10)]);
  const on = (profit, disposed) => agentCond([rec('c-1', profit, disposed, true), rec('c-2', profit, disposed, true)], { closingDiscount: true });
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: on(1100, 5) }, REQ).status, PASS);
  const sameProfit = judgeAC4({ agentDiscountOff: off, agentDiscountOn: on(1000, 5) }, REQ);
  assert.equal(sameProfit.status, PASS, '이익이 같으면 통과');
  assert.equal(sameProfit.subChecks.profit.status, PASS);
  const sameWaste = judgeAC4({ agentDiscountOff: off, agentDiscountOn: on(1100, 10) }, REQ);
  assert.equal(sameWaste.status, FAIL, '폐기율이 같으면 미달');
  assert.equal(sameWaste.subChecks.wasteRate.status, FAIL);
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: on(999, 5) }, REQ).status, FAIL, '이익 감소');
  const otherParams = agentCond([rec('c-1', 1100, 5, true), rec('c-2', 1100, 5, true)], { closingDiscount: true, params: { ...ADAPTIVE_AGENT_DEFAULTS, initialCv: 0.5 } });
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: otherParams }, REQ).status, NOT_EVALUABLE);
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: { ...on(1100, 5), closingDiscount: false } }, REQ).status, NOT_EVALUABLE);
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: undefined }, REQ).status, NOT_EVALUABLE);
  // 조건 표시는 켬이지만 실행 기록이 끔이면 판단 불가
  assert.equal(judgeAC4({ agentDiscountOff: off, agentDiscountOn: agentCond([rec('c-1', 1100, 5), rec('c-2', 1100, 5)], { closingDiscount: true }) }, REQ).status, NOT_EVALUABLE);
});

test('AC5: 근거별 판정. 근거가 없거나 필요한 테스트를 실행하지 않았으면 판단 불가, 하나라도 실패하면 미달', () => {
  const info = { passed: true, testFiles: [...AC5_EVIDENCE.informationAccess.testFiles] };
  const rep = { passed: true, comparedRuns: 700 };
  const reasons = {
    orderDecisionsExpected: 300,
    orderDecisionsRecorded: 300,
    ordersWithReason: 300,
    unexpectedOrderDecisions: 0,
    discountDecisionsExpected: 300,
    discountDecisionsRecorded: 300,
    discountsWithReason: 300,
  };
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: rep, decisionReasons: reasons }).status, PASS);
  assert.equal(judgeAC5().status, NOT_EVALUABLE, '근거 없음');
  assert.equal(judgeAC5({ reproducibility: rep, decisionReasons: reasons }).status, NOT_EVALUABLE, '정보 접근 근거 없음');
  const partialFiles = judgeAC5({ informationAccess: { passed: true, testFiles: ['tests/informationAccess.test.js'] }, reproducibility: rep, decisionReasons: reasons });
  assert.equal(partialFiles.status, NOT_EVALUABLE, '일부 테스트만 실행');
  assert.match(partialFiles.subChecks.informationAccess.problem, /engineInformation/);
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: { passed: true, comparedRuns: 0 }, decisionReasons: reasons }).status, NOT_EVALUABLE);
  const zeroDiscount = { ...reasons, discountDecisionsExpected: 0, discountDecisionsRecorded: 0, discountsWithReason: 0 };
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: rep, decisionReasons: zeroDiscount }).status, NOT_EVALUABLE, '할인 결정 점검 없음');
  assert.equal(judgeAC5({ informationAccess: { ...info, passed: false }, reproducibility: rep, decisionReasons: reasons }).status, FAIL);
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: { passed: false, comparedRuns: 10 }, decisionReasons: reasons }).status, FAIL);
  assert.equal(judgeAC5({ informationAccess: info, reproducibility: rep, decisionReasons: { ...reasons, ordersWithReason: 299 } }).status, FAIL);
  // 테스트 개수가 많다는 것만으로는 통과하지 않는다: 근거 항목이 정해진 형식이어야 한다
  assert.equal(judgeAC5({ informationAccess: { passed: true, testCount: 999 }, reproducibility: rep, decisionReasons: reasons }).status, NOT_EVALUABLE);
  for (const files of Object.values(AC5_EVIDENCE).map((e) => e.testFiles)) assert.ok(files.length > 0);
});

test('AC5 결정 기록 완전성: 기록이 통째로 빠지면 이유가 있는 기록 수가 기록 수와 같아도 미달', () => {
  const info = { passed: true, testFiles: [...AC5_EVIDENCE.informationAccess.testFiles] };
  const rep = { passed: true, comparedRuns: 10 };
  const ok = {
    orderDecisionsExpected: 300,
    orderDecisionsRecorded: 300,
    ordersWithReason: 300,
    unexpectedOrderDecisions: 0,
    discountDecisionsExpected: 300,
    discountDecisionsRecorded: 300,
    discountsWithReason: 300,
  };
  const judge = (r) => judgeAC5({ informationAccess: info, reproducibility: rep, decisionReasons: r }).subChecks.decisionReasons;
  assert.equal(judge(ok).status, PASS);
  // 수정 전 재현 사례: 0일차 발주·할인 기록이 빠져 295 / 295 (예상 300)
  const missingOrders = judge({ ...ok, orderDecisionsRecorded: 295, ordersWithReason: 295 });
  assert.equal(missingOrders.status, FAIL);
  // 기록 수와 이유 있는 기록 수를 각각 예상 건수와 비교해, 모자란 항목을 모두 문제 목록에 남긴다
  assert.deepEqual(missingOrders.problems, ['발주 결정 기록 295건 / 예상 300건', '이유가 있는 발주 결정 295건 / 예상 300건']);
  const missingDiscounts = judge({ ...ok, discountDecisionsRecorded: 295, discountsWithReason: 295 });
  assert.equal(missingDiscounts.status, FAIL);
  assert.deepEqual(missingDiscounts.problems, ['할인 결정 기록 295건 / 예상 300건', '이유가 있는 할인 결정 295건 / 예상 300건']);
  assert.equal(judge({ ...ok, discountsWithReason: 299 }).status, FAIL, '이유 없는 할인 기록');
  assert.equal(judge({ ...ok, unexpectedOrderDecisions: 1 }).status, FAIL, '마지막 날 예상 밖 발주 기록');
  assert.equal(judge({ ...ok, orderDecisionsRecorded: 301, ordersWithReason: 301 }).status, FAIL, '예상보다 많은 기록');
  assert.equal(judge({ ...ok, orderDecisionsExpected: 0, orderDecisionsRecorded: 0, ordersWithReason: 0 }).status, NOT_EVALUABLE);
  for (const bad of [undefined, null, Number.NaN, -1, 1.5, '300']) {
    assert.equal(judge({ ...ok, ordersWithReason: bad }).status, NOT_EVALUABLE, `잘못된 건수 ${String(bad)}`);
  }
  const { discountDecisionsRecorded, ...withoutKey } = ok;
  assert.equal(discountDecisionsRecorded, 300);
  assert.equal(judge(withoutKey).status, NOT_EVALUABLE, '항목 누락');
});

test('최종 평가 시드: 실행 기록의 시드 집합이 공식 평가 시드 목록과 정확히 같아야 판정한다 (순서 무관)', () => {
  const official = SEED_SETS.evaluation;
  const rec = (seed, profit, closingDiscount = false) =>
    makeRunRecord(seed, {
      closingDiscount,
      products: { sandwich: { operatingProfit: profit, receivedQuantity: 100, disposedQuantity: 5, fullPriceSoldQuantity: 95, totalDemand: 100 } },
      forecast: officialForecastSpec({ earlyMae: 4, lateMae: 3 }),
    });
  const conds = (seeds) => {
    const agent = agentCond(seeds.map((x) => rec(x, 2000)), { purpose: 'evaluation' });
    const ma = maCond(
      seeds.map((x) => makeRunRecord(x, { products: { sandwich: { operatingProfit: 1000, receivedQuantity: 100, disposedQuantity: 10 } } })),
      { purpose: 'evaluation' },
    );
    const on = agentCond(
      seeds.map((x) => ({ ...rec(x, 2100, true), totals: { ...rec(x, 2100, true).totals, disposedQuantity: 2 } })),
      { purpose: 'evaluation', closingDiscount: true },
    );
    return [
      judgeAC1({ agent, movingAverage: ma }),
      judgeAC2({ agent, movingAverage: ma }),
      judgeAC3({ agent }),
      judgeAC4({ agentDiscountOff: agent, agentDiscountOn: on }),
    ].map((r) => r.status);
  };
  assert.deepEqual(conds([...official]), [PASS, PASS, PASS, PASS], '공식 시드 100개');
  assert.deepEqual(conds([...official].reverse()), [PASS, PASS, PASS, PASS], '순서만 다름');
  // 수정 전 재현 사례: 임의 이름 100개 → 이제 판단 불가
  const synthetic = official.map((_, i) => `synthetic-${i + 1}`);
  assert.deepEqual(conds(synthetic), Array(4).fill(NOT_EVALUABLE));
  assert.deepEqual(conds([...official.slice(0, 99), 'other-1']), Array(4).fill(NOT_EVALUABLE), '하나만 다른 이름');
  assert.deepEqual(conds(official.slice(0, 99)), Array(4).fill(NOT_EVALUABLE), '누락');
  assert.deepEqual(conds([...official.slice(0, 99), official[0]]), Array(4).fill(NOT_EVALUABLE), '중복');
  const one = judgeAC1({
    agent: agentCond(synthetic.map((x) => profitRecord(x, 2000)), { purpose: 'evaluation' }),
    movingAverage: maCond(synthetic.map((x) => profitRecord(x, 1000)), { purpose: 'evaluation' }),
  });
  assert.match(one.problems.join(' '), /시드 집합이 요구 시드 목록과 다릅니다/);
  // 최종 평가 요구 조건의 시드 목록을 다른 목록으로 바꿔도 판정하지 않는다
  const forged = { ...FINAL_REQUIREMENTS, seeds: synthetic };
  const f = judgeAC1(
    {
      agent: agentCond(synthetic.map((x) => profitRecord(x, 2000)), { purpose: 'evaluation' }),
      movingAverage: maCond(synthetic.map((x) => profitRecord(x, 1000)), { purpose: 'evaluation' }),
    },
    forged,
  );
  assert.equal(f.status, NOT_EVALUABLE);
  assert.match(f.problems.join(' '), /공식 최종 평가 시드 목록이 아닙니다/);
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(2000, 2000)), movingAverage: maCond(twoProfits(1000, 1000)) }, { ...REQ, seeds: null }).status, PASS, 'test 용도는 목록 검사 생략 가능');
  // 목록 검사를 생략해도 두 조건의 시드 짝은 맞아야 한다(같은 시드끼리 비교)
  const unpaired = judgeAC1(
    { agent: agentCond(twoProfits(2000, 2000)), movingAverage: maCond([profitRecord('c-1', 1000), profitRecord('c-3', 1000)]) },
    { ...REQ, seeds: null },
  );
  assert.equal(unpaired.status, NOT_EVALUABLE);
  assert.match(unpaired.problems.join(' '), /시드 목록이 다릅니다/);
});

test('판정에 필요한 데이터가 없거나 부적절하면 예외 없이 판단 불가 (0으로 바꾸지 않음)', () => {
  const base = (seed, closingDiscount = false) =>
    makeRunRecord(seed, {
      closingDiscount,
      products: { sandwich: { operatingProfit: 2000, receivedQuantity: 100, disposedQuantity: 5, fullPriceSoldQuantity: 95, totalDemand: 100 } },
      forecast: { early: { sandwich: { absErrorSum: 40, count: 10 }, cake: { absErrorSum: 0, count: 0, missing: 7 } }, late: { sandwich: { absErrorSum: 30, count: 10 } } },
    });
  const maRecs = () => ['c-1', 'c-2'].map((x) => makeRunRecord(x, { products: { sandwich: { operatingProfit: 1000, receivedQuantity: 100, disposedQuantity: 10 } } }));
  const run = (mutate) => {
    const agentRecs = ['c-1', 'c-2'].map((x) => base(x));
    const onRecs = ['c-1', 'c-2'].map((x) => ({ ...base(x, true), totals: { ...base(x, true).totals, disposedQuantity: 2 } }));
    const ma = maRecs();
    mutate({ agent: agentRecs[0], ma: ma[0], on: onRecs[0] });
    const agent = agentCond(agentRecs);
    const movingAverage = maCond(ma);
    const on = agentCond(onRecs, { closingDiscount: true });
    const out = {};
    for (const [id, fn] of [
      ['AC1', () => judgeAC1({ agent, movingAverage }, REQ)],
      ['AC2', () => judgeAC2({ agent, movingAverage }, REQ)],
      ['AC3', () => judgeAC3({ agent }, REQ)],
      ['AC4', () => judgeAC4({ agentDiscountOff: agent, agentDiscountOn: on }, REQ)],
    ]) {
      out[id] = fn().status; // 예외가 나면 테스트가 실패한다
    }
    return out;
  };
  assert.deepEqual(run(() => {}), { AC1: PASS, AC2: PASS, AC3: PASS, AC4: PASS }, '정상 데이터 (상품별 누락 예측 7건은 정상 기록)');
  const cases = [
    // [설명, 변경, 판단 불가가 되어야 하는 기준]
    ['운영이익 제거', ({ agent }) => delete agent.totals.operatingProfit, ['AC1', 'AC4']],
    ['운영이익 undefined', ({ agent }) => (agent.totals.operatingProfit = undefined), ['AC1', 'AC4']],
    ['운영이익 null', ({ agent }) => (agent.totals.operatingProfit = null), ['AC1', 'AC4']],
    ['운영이익 NaN', ({ agent }) => (agent.totals.operatingProfit = Number.NaN), ['AC1', 'AC4']],
    ['운영이익 Infinity', ({ ma }) => (ma.totals.operatingProfit = Number.POSITIVE_INFINITY), ['AC1']],
    ['운영이익 소수', ({ agent }) => (agent.totals.operatingProfit = 2000.5), ['AC1', 'AC4']],
    ['운영이익 문자열', ({ ma }) => (ma.totals.operatingProfit = '1000'), ['AC1']],
    ['운영이익 안전한 정수 초과', ({ agent }) => (agent.totals.operatingProfit = 2 ** 53), ['AC1', 'AC4']],
    ['폐기 수량 음수', ({ agent }) => (agent.totals.disposedQuantity = -500), ['AC2', 'AC4']],
    ['입고 수량 제거', ({ ma }) => delete ma.totals.receivedQuantity, ['AC2']],
    ['폐기 > 입고', ({ on }) => (on.totals.disposedQuantity = 101), ['AC4']],
    ['정가 판매 소수', ({ agent }) => (agent.totals.fullPriceSoldQuantity = 94.5), ['AC2']],
    ['정가 판매 > 정가 총수요', ({ agent }) => (agent.totals.fullPriceSoldQuantity = 101), ['AC2']],
    ['정가 총수요 null', ({ agent }) => (agent.totals.totalDemand = null), ['AC2']],
    ['totals 없음', ({ agent }) => delete agent.totals, null],
    ['상품별 예측 자료 제거', ({ agent }) => delete agent.forecast.early.byProduct.sandwich, ['AC3']],
    ['byProduct 제거', ({ agent }) => delete agent.forecast.late.byProduct, ['AC3']],
    ['예측 구간 제거', ({ agent }) => delete agent.forecast.late, ['AC3']],
    ['예측 오차 합 음수', ({ agent }) => (agent.forecast.early.absErrorSum = -1), ['AC3']],
    ['예측 오차 합 NaN', ({ agent }) => (agent.forecast.late.byProduct.sandwich.absErrorSum = Number.NaN), ['AC3']],
    ['예측 건수 음수', ({ agent }) => (agent.forecast.early.byProduct.cake.count = -1), ['AC3']],
    ['누락 건수 소수', ({ agent }) => (agent.forecast.early.missing = 0.5), ['AC3']],
    ['상품별 건수 합 ≠ 전체', ({ agent }) => (agent.forecast.early.count = 11), ['AC3']],
  ];
  for (const [label, mutate, expectedNe] of cases) {
    const out = run(mutate);
    const ne = expectedNe ?? ['AC1', 'AC2', 'AC3', 'AC4'];
    for (const id of ['AC1', 'AC2', 'AC3', 'AC4']) {
      if (ne.includes(id)) assert.equal(out[id], NOT_EVALUABLE, `${label}: ${id}`);
      else assert.notEqual(out[id], NOT_EVALUABLE, `${label}: ${id}는 그 항목을 쓰지 않으므로 판정한다`);
    }
  }
  const msg = judgeAC1({ agent: agentCond([{ ...profitRecord('c-1', 1), totals: { ...profitRecord('c-1', 1).totals, operatingProfit: Number.NaN } }, profitRecord('c-2', 1)]), movingAverage: maCond(twoProfits(1, 1)) }, REQ);
  assert.match(msg.problems.join(' '), /totals\.operatingProfit 값이 부적절합니다.*NaN/);
  // 요구 조건 자체가 잘못되면 판단 불가
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(2000, 2000)), movingAverage: maCond(twoProfits(1000, 1000)) }, { ...REQ, profitImprovementNumerator: 0.5 }).status, NOT_EVALUABLE);
});

test('AC1·AC2 경계: 2^53에 가까운 큰 정수 합계도 BigInt로 정확히 비교한다', () => {
  // 정확히 3%: 이동평균 합 8,000,000,000,000,000, 에이전트 합 8,240,000,000,000,000
  const ma = maCond(twoProfits(4_000_000_000_000_000, 4_000_000_000_000_000));
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(4_120_000_000_000_000, 4_120_000_000_000_000)), movingAverage: ma }, REQ).status, PASS, '정확히 3%');
  assert.equal(judgeAC1({ agent: agentCond(twoProfits(4_120_000_000_000_000, 4_119_999_999_999_999)), movingAverage: ma }, REQ).status, FAIL, '3%에서 1원 모자람');
  // 부동소수점이 틀리는 실제 입력: a = 8,301,800,000,000,043, b = 8,060,000,000,000,042 (각 시드 값과 합 모두 안전한 정수)
  // 정확한 값: 100a = 830,180,000,000,004,300 < 103b = 830,180,000,000,004,326 → 미달.
  // 부동소수점 a × 100 ≥ b × 103과 a / b − 1 ≥ 0.03은 둘 다 통과로 본다. 그래서 BigInt로 비교한다.
  const a = 8_301_800_000_000_043;
  const b = 8_060_000_000_000_042;
  assert.ok(Number.isSafeInteger(a) && Number.isSafeInteger(b));
  assert.equal(BigInt(a) * 100n < BigInt(b) * 103n, true);
  assert.equal(a * 100 >= b * 103, true, '부동소수점 곱셈 비교는 통과로 잘못 판단');
  assert.equal(a / b - 1 >= 0.03, true, '부동소수점 비율 비교도 통과로 잘못 판단');
  const big = judgeAC1(
    { agent: agentCond(twoProfits(4_150_900_000_000_021, 4_150_900_000_000_022)), movingAverage: maCond(twoProfits(4_030_000_000_000_021, 4_030_000_000_000_021)) },
    REQ,
  );
  assert.equal(big.status, FAIL);
  assert.equal(big.measured.agentProfitSum, '8301800000000043');
  assert.equal(big.measured.movingAverageProfitSum, '8060000000000042');
  // AC2 충족률 경계: 판매 9e15 / 수요 1e16 → 정확히 90% (상품별 합으로 큰 값 구성)
  const fillRec = (seed, sold, demand) =>
    makeRunRecord(seed, { products: { sandwich: { operatingProfit: 1, receivedQuantity: 100, disposedQuantity: 1, fullPriceSoldQuantity: sold, totalDemand: demand } } });
  const maW = maCond(['c-1', 'c-2'].map((x) => makeRunRecord(x, { products: { sandwich: { operatingProfit: 1, receivedQuantity: 100, disposedQuantity: 10 } } })));
  const fill = (s2) => judgeAC2({ agent: agentCond([fillRec('c-1', 4_500_000_000_000_000, 5_000_000_000_000_000), fillRec('c-2', s2, 5_000_000_000_000_000)]), movingAverage: maW }, REQ);
  assert.equal(fill(4_500_000_000_000_000).subChecks.fillRate.status, PASS, '정확히 90%');
  assert.equal(fill(4_499_999_999_999_999).subChecks.fillRate.status, FAIL, '90%에서 1개 모자람');
  // 부동소수점이 틀리는 실제 입력: 판매 9,000,000,000,000,000 / 수요 10,000,000,000,000,001 → 90%에 아주 조금 못 미침(미달).
  // 9 × 수요가 부동소수점에서 9e16으로 반올림되어 10 × 판매 ≥ 9 × 수요가 통과로 잘못 계산된다.
  // 각 시드 값(4.5e15, 5e15, 5e15 + 1)은 안전한 정수이고, 수요 합계만 2^53을 넘는다.
  const soldBig = 4_500_000_000_000_000n + 4_500_000_000_000_000n;
  const demandBig = 5_000_000_000_000_000n + 5_000_000_000_000_001n;
  assert.equal(demandBig, 10_000_000_000_000_001n);
  assert.equal(10n * soldBig < 9n * demandBig, true);
  assert.equal(10 * (4_500_000_000_000_000 + 4_500_000_000_000_000) >= 9 * (5_000_000_000_000_000 + 5_000_000_000_000_001), true, '부동소수점 비교는 통과로 잘못 판단');
  const fillBig = judgeAC2(
    { agent: agentCond([fillRec('c-1', 4_500_000_000_000_000, 5_000_000_000_000_000), fillRec('c-2', 4_500_000_000_000_000, 5_000_000_000_000_001)]), movingAverage: maW },
    REQ,
  );
  assert.equal(fillBig.subChecks.fillRate.status, FAIL);
});
