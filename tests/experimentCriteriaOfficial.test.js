import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS } from '../src/config/products.js';
import { ADAPTIVE_AGENT_DEFAULTS, createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';
import { MOVING_AVERAGE_DEFAULTS } from '../src/strategies/movingAverage.js';
import { FINAL_REQUIREMENTS, OFFICIAL_FORECAST_WINDOWS, STATUS, judgeAC1, judgeAC2, judgeAC3 } from '../src/experiment/criteria.js';
import { EARLY_DAYS, LATE_DAYS, runExperiment } from '../src/experiment/runner.js';
import { SEED_SETS } from '../src/experiment/seeds.js';
import { makeRunRecord, officialForecastSpec } from './support/experimentFixtures.js';

// 최종 평가 형식의 합성 자료만 쓴다(공식 평가 시드 이름 100개, 실제 평가 시나리오는 만들지 않음).
const { PASS, FAIL, NOT_EVALUABLE } = STATUS;
const OFFICIAL = SEED_SETS.evaluation;
/** 테스트용 축소 요구 조건(기존 단위 테스트 계약) */
const REQ_TEST = Object.freeze({ ...FINAL_REQUIREMENTS, purpose: 'test', seedCount: 2, seeds: Object.freeze(['c-1', 'c-2']) });

const cond = (strategyKey, records, extra = {}) => ({
  purpose: 'evaluation',
  durationDays: 60,
  closingDiscount: false,
  strategyKey,
  params: strategyKey === 'adaptiveAgent' ? ADAPTIVE_AGENT_DEFAULTS : MOVING_AVERAGE_DEFAULTS,
  records,
  ...extra,
});
const sandwichTotals = (t) => ({ sandwich: { receivedQuantity: 100, disposedQuantity: 5, fullPriceSoldQuantity: 95, totalDemand: 100, ...t } });
/** 최종 평가 형식의 에이전트 기록: 모든 상품 초기 7건·후기 30건 */
const agentRecord = (seed, { earlyMae = 2, lateMae = 2, missing, profit = 1000, mutate } = {}) => {
  const r = makeRunRecord(seed, { products: sandwichTotals({ operatingProfit: profit }), forecast: officialForecastSpec({ earlyMae, lateMae, missing }) });
  mutate?.(r);
  return r;
};
const agentAC3 = (spec, requirements = FINAL_REQUIREMENTS, seeds = OFFICIAL) =>
  judgeAC3({ agent: cond('adaptiveAgent', seeds.map((s) => agentRecord(s, spec)), requirements.purpose === 'test' ? { purpose: 'test' } : {}) }, requirements);

test('공식 예측 구간 상수는 실행기의 초기 7일·후기 30일(60일 운영)과 같다', () => {
  assert.deepEqual({ ...OFFICIAL_FORECAST_WINDOWS.early }, { fromDay: 0, toDay: EARLY_DAYS - 1, days: EARLY_DAYS });
  assert.deepEqual(
    { ...OFFICIAL_FORECAST_WINDOWS.late },
    { fromDay: FINAL_REQUIREMENTS.durationDays - LATE_DAYS, toDay: FINAL_REQUIREMENTS.durationDays - 1, days: LATE_DAYS },
  );
});

test('AC3 정상 최종 평가 형식: 초기·후기 MAE 비교 규칙 유지(같으면 미달, 작으면 통과), 기록된 누락 예측 허용', () => {
  const same = agentAC3({ earlyMae: 2, lateMae: 2 });
  assert.equal(same.status, FAIL, '후기 MAE = 초기 MAE는 미달');
  assert.equal(same.measured.earlyMae, 2);
  assert.equal(same.measured.lateMae, 2);
  assert.equal(same.measured.earlyCount, 3500);
  assert.equal(same.measured.lateCount, 15000);
  assert.equal(agentAC3({ earlyMae: 2, lateMae: 1.5 }).status, PASS);
  assert.equal(agentAC3({ earlyMae: 2, lateMae: 2.5 }).status, FAIL);
  // 정상 누락 기록: 케이크 초기 2건 누락(유효 5 + 누락 2 = 7), 쿠키 후기 30건 모두 누락(유효 0, 오차 합 0)
  const withMissing = agentAC3({ earlyMae: 2, lateMae: 1, missing: { early: { cake: 2 }, late: { cookie: 30 } } });
  assert.equal(withMissing.status, PASS);
  assert.equal(withMissing.measured.earlyMissing, 200);
  assert.equal(withMissing.measured.lateMissing, 3000);
  assert.equal(withMissing.measured.byProduct.cookie.lateMae, null);
  // 한 구간의 예측이 모두 누락: 기존 분모 0 규칙(판단 불가)을 유지
  const allMissing = Object.fromEntries(PRODUCT_IDS.map((id) => [id, 30]));
  const none = agentAC3({ missing: { late: allMissing } });
  assert.equal(none.status, NOT_EVALUABLE);
  assert.match(none.problems.join(' '), /유효한 예측이 없는 구간/);
});

test('AC3 전체 절대오차 합 = 상품별 합: 불일치·유효 0건의 양의 오차·비유한 합은 판단 불가', () => {
  // ChatGPT 재현 사례: 상품별 자료는 그대로 두고 전체 후기 absErrorSum만 300 → 150 (수정 전 PASS)
  const halfTotal = agentAC3({ mutate: (r) => (r.forecast.late.absErrorSum = 150) });
  assert.equal(halfTotal.status, NOT_EVALUABLE);
  assert.match(halfTotal.problems.join(' '), /상품별 절대오차 합의 합\(300\)이 전체 절대오차 합\(150\)과 다릅니다/);
  // ChatGPT 재현 사례: 샌드위치 후기 count 30 → 0, 오차 합 60 유지, 전체 건수·오차 조정 (수정 전 PASS)
  const zeroCount = agentAC3({
    mutate: (r) => {
      r.forecast.late.byProduct.sandwich.count = 0;
      r.forecast.late.count = 120;
      r.forecast.late.absErrorSum = 150;
    },
  });
  assert.equal(zeroCount.status, NOT_EVALUABLE);
  assert.match(zeroCount.problems.join(' '), /sandwich: 유효 예측이 0건인데 절대오차 합이 60입니다/);
  // 전체 수준: 유효 0건인데 전체 오차 합만 양수 (상품별은 모두 누락·오차 0)
  const allMissing = Object.fromEntries(PRODUCT_IDS.map((id) => [id, 30]));
  const totalOnly = agentAC3({ missing: { late: allMissing }, mutate: (r) => (r.forecast.late.absErrorSum = 5) });
  assert.equal(totalOnly.status, NOT_EVALUABLE);
  assert.match(totalOnly.problems.join(' '), /forecast\.late: 유효 예측이 0건인데 절대오차 합이 5입니다/);
  // 상품별 값은 모두 유한하지만 더하면 무한대
  const overflow = agentAC3({
    mutate: (r) => {
      for (const id of PRODUCT_IDS) r.forecast.early.byProduct[id].absErrorSum = 1e308;
      r.forecast.early.absErrorSum = Number.MAX_VALUE;
    },
  });
  assert.equal(overflow.status, NOT_EVALUABLE);
  assert.match(overflow.problems.join(' '), /유한하지 않습니다/);
  // 시드별 값은 유효하지만 100개 시드를 합하면 무한대 (상품당 1e306 × 30건 기준 자료)
  const big = agentAC3({ earlyMae: 1e305, lateMae: 1e305 });
  assert.equal(big.status, NOT_EVALUABLE);
  assert.match(big.problems.join(' '), /합한 값이 유한하지 않거나/);
});

test('AC3 절대오차 합 비교는 실행기와 같은 순서의 부동소수점 덧셈으로 정확히 비교한다(허용 오차 0)', () => {
  // 샌드위치 0.1, 베이글 0.2, 조각 케이크 0.3: 상품 순서대로 더하면 0.6000000000000001, 거꾸로 더하면 0.6
  const ordered = 0.1 + 0.2 + 0.3;
  const reversed = 0.3 + 0.2 + 0.1;
  assert.notEqual(ordered, reversed);
  const setErrors = (r, total) => {
    const e = r.forecast.early;
    for (const [id, v] of [['sandwich', 0.1], ['bagel', 0.2], ['cake', 0.3], ['pudding', 0], ['cookie', 0]]) e.byProduct[id].absErrorSum = v;
    e.absErrorSum = total;
  };
  // 실행기(runner.forecastErrorSums)와 같은 순서로 만든 전체 값은 그대로 판정한다
  assert.notEqual(agentAC3({ lateMae: 0, mutate: (r) => setErrors(r, ordered) }).status, NOT_EVALUABLE);
  // 다른 순서로 합한 전체 값은 상품별 합과 비트 단위로 다르므로 판단 불가
  assert.equal(agentAC3({ lateMae: 0, mutate: (r) => setErrors(r, reversed) }).status, NOT_EVALUABLE);
});

test('AC3 최종 평가 예측 구간과 대상 건수: 구간 오류·대상 건수 부족·초과·전체 대상 누락은 판단 불가', () => {
  const ne = (label, mutate, pattern) => {
    const r = agentAC3({ earlyMae: 2, lateMae: 1, mutate });
    assert.equal(r.status, NOT_EVALUABLE, label);
    assert.match(r.problems.join(' '), pattern, label);
  };
  // ChatGPT 재현 사례: 후기 구간을 20 ~ 49일차로 기록 (수정 전 PASS)
  ne('후기 20 ~ 49일차', (r) => Object.assign(r.forecast.late, { fromDay: 20, toDay: 49 }), /예측 구간이 30 ~ 59일차가 아닙니다\(20 ~ 49\)/);
  ne('초기 1 ~ 7일차', (r) => Object.assign(r.forecast.early, { fromDay: 1, toDay: 7 }), /예측 구간이 0 ~ 6일차가 아닙니다/);
  ne('초기 toDay만 다름', (r) => (r.forecast.early.toDay = 7), /예측 구간이 0 ~ 6일차가 아닙니다/);
  ne('후기 fromDay 없음', (r) => delete r.forecast.late.fromDay, /예측 구간이 30 ~ 59일차가 아닙니다\(undefined ~ 59\)/);
  // 상품의 예측 대상이 사라짐(누락 기록 없이 7 → 5). 전체 값도 맞춰 조정해 합계 검사만으로는 드러나지 않게 함
  const shrink = (r) => {
    const s = r.forecast.early.byProduct.sandwich;
    s.count = 5;
    s.absErrorSum = 10;
    r.forecast.early.count -= 2;
    r.forecast.early.absErrorSum = PRODUCT_IDS.reduce((a, id) => a + r.forecast.early.byProduct[id].absErrorSum, 0);
  };
  ne('상품 대상 5건', shrink, /sandwich: 예측 대상 건수\(유효 5 \+ 누락 0\)가 7건이 아닙니다/);
  ne('상품 대상 5건 → 전체 33건', shrink, /전체 예측 대상 건수\(유효 33 \+ 누락 0\)가 35건이 아닙니다/);
  // 예측 대상이 구간보다 많음(30 → 31)
  ne(
    '상품 대상 31건',
    (r) => {
      const s = r.forecast.late.byProduct.cake;
      s.count = 31;
      s.absErrorSum = 31;
      r.forecast.late.count += 1;
      r.forecast.late.absErrorSum = PRODUCT_IDS.reduce((a, id) => a + r.forecast.late.byProduct[id].absErrorSum, 0);
    },
    /cake: 예측 대상 건수\(유효 31 \+ 누락 0\)가 30건이 아닙니다/,
  );
  // 한 상품의 예측 대상 전체가 빠짐(누락으로도 기록하지 않음)
  ne(
    '쿠키 후기 대상 전체 누락',
    (r) => {
      r.forecast.late.byProduct.cookie = { absErrorSum: 0, count: 0, missing: 0 };
      r.forecast.late.count = 120;
      r.forecast.late.absErrorSum = PRODUCT_IDS.reduce((a, id) => a + r.forecast.late.byProduct[id].absErrorSum, 0);
    },
    /전체 예측 대상 건수\(유효 120 \+ 누락 0\)가 150건이 아닙니다/,
  );
  // 누락으로 기록된 경우는 대상 건수가 맞으므로 판정한다(위의 '대상 자체가 사라진 경우'와 구분)
  const recorded = agentAC3({ earlyMae: 2, lateMae: 1, missing: { late: { cookie: 30 } } });
  assert.equal(recorded.status, PASS);
});

test('AC3 축소 단위 테스트 계약(test 용도)은 구간·대상 건수 검사를 하지 않지만, 오차 합 일관성은 똑같이 검사한다', () => {
  const seeds = ['c-1', 'c-2'];
  const short = (s, mutate) => {
    const r = makeRunRecord(s, { products: sandwichTotals({ operatingProfit: 1 }), forecast: { early: { sandwich: { absErrorSum: 40, count: 10 } }, late: { sandwich: { absErrorSum: 30, count: 10 } } } });
    mutate?.(r);
    return r;
  };
  const run = (mutate) => judgeAC3({ agent: cond('adaptiveAgent', seeds.map((s) => short(s, mutate)), { purpose: 'test' }) }, REQ_TEST);
  assert.equal(run().status, PASS, '샌드위치 10건만 있는 축소 자료');
  assert.equal(run((r) => (r.forecast.late.absErrorSum = 15)).status, NOT_EVALUABLE, '전체 오차 합 불일치');
  // 같은 축소 자료를 최종 평가 용도로 넘기면 대상 건수가 맞지 않아 판단 불가
  const asOfficial = judgeAC3({ agent: cond('adaptiveAgent', OFFICIAL.map((s) => short(s))) });
  assert.equal(asOfficial.status, NOT_EVALUABLE);
  assert.match(asOfficial.problems.join(' '), /예측 대상 건수/);
});

test('AC3 실제 정상 운영 결과(60일): 최종 평가 형식 검사를 통과하고 판정이 축소 조건과 같다', () => {
  // 실제 에이전트 60일 운영 2회(test 시드). 공식 평가 시나리오는 만들지 않고, 실행 요약의 시드 이름만 공식 이름으로 바꿔 100개를 만든다.
  const ex = runExperiment({
    durationDays: 60,
    seeds: ['crit-real-1', 'crit-real-2'],
    purpose: 'test',
    conditions: [{ key: 'agent', strategy: createAdaptiveAgent(), closingDiscount: false }],
  });
  const real = ex.runs.agent;
  for (const r of real) {
    assert.deepEqual([r.forecast.early.fromDay, r.forecast.early.toDay, r.forecast.late.fromDay, r.forecast.late.toDay], [0, 6, 30, 59]);
  }
  const relabeled = OFFICIAL.map((s, i) => ({ ...structuredClone(real[i % 2]), seed: s }));
  const official = judgeAC3({ agent: cond('adaptiveAgent', relabeled) });
  assert.notEqual(official.status, NOT_EVALUABLE, JSON.stringify(official.problems));
  // 같은 실제 자료를 축소 조건(test 용도, 시드 2개)으로 판정한 결과와 MAE·판정이 같다
  const small = judgeAC3({ agent: cond('adaptiveAgent', real.map((r, i) => ({ ...r, seed: `c-${i + 1}` })), { purpose: 'test' }) }, REQ_TEST);
  assert.equal(official.status, small.status);
  assert.ok(Math.abs(official.measured.earlyMae - small.measured.earlyMae) < 1e-12);
  assert.ok(Math.abs(official.measured.lateMae - small.measured.lateMae) < 1e-12);
});

// ── 공식 요구 조건 고정 ──
const profitConds = (agentProfit, maProfit, seeds = OFFICIAL, durationDays = 60) => ({
  agent: cond('adaptiveAgent', seeds.map((s) => ({ ...agentRecord(s, { profit: agentProfit(s) }), durationDays })), { durationDays }),
  movingAverage: cond(
    'movingAverage',
    seeds.map((s) => ({ ...makeRunRecord(s, { products: { sandwich: { operatingProfit: maProfit, receivedQuantity: 100, disposedQuantity: 10 } } }), durationDays })),
    { durationDays },
  ),
});

test('공식 요구 조건 고정: 기간·시드 수·임계값을 바꾸면 판단 불가, 같은 값의 복사 객체는 허용', () => {
  // ChatGPT 재현 사례: 이익 101 vs 100은 공식 기준(3%)에서 미달, 기준을 1%로 바꾸면 수정 전에는 통과
  const c = profitConds(() => 101, 100);
  assert.equal(judgeAC1(c).status, FAIL);
  assert.equal(judgeAC1(c, { ...FINAL_REQUIREMENTS }).status, FAIL, '같은 값의 복사 객체');
  const onePct = judgeAC1(c, { ...FINAL_REQUIREMENTS, profitImprovementNumerator: 1 });
  assert.equal(onePct.status, NOT_EVALUABLE);
  assert.match(onePct.problems.join(' '), /profitImprovementNumerator가 제안서 기준\(3\)과 다릅니다: 1/);
  // 같은 비율이라도 다른 분자·분모(6/200)는 제안서 기준과 다르게 본다
  assert.equal(judgeAC1(c, { ...FINAL_REQUIREMENTS, profitImprovementNumerator: 6, profitImprovementDenominator: 200 }).status, NOT_EVALUABLE);
  // 분모만 바꿈(3/50 = 6%, 9/11 ≈ 81.8%)
  assert.equal(judgeAC1(c, { ...FINAL_REQUIREMENTS, profitImprovementDenominator: 50 }).status, NOT_EVALUABLE);
  // 충족률 기준을 낮춤: 충족률 85%는 공식 기준에서 미달, 8/10으로 바꾸면 수정 전에는 통과
  const fill85 = {
    agent: cond('adaptiveAgent', OFFICIAL.map((s) => agentRecord(s, { mutate: (r) => (r.totals.fullPriceSoldQuantity = 85) }))),
    movingAverage: profitConds(() => 0, 100).movingAverage,
  };
  assert.equal(judgeAC2(fill85).subChecks.fillRate.status, FAIL);
  assert.equal(judgeAC2(fill85, { ...FINAL_REQUIREMENTS, fillRateNumerator: 8 }).status, NOT_EVALUABLE);
  assert.equal(judgeAC2(fill85, { ...FINAL_REQUIREMENTS, fillRateNumerator: 1, fillRateDenominator: 2 }).status, NOT_EVALUABLE);
  const fillDen = judgeAC2(fill85, { ...FINAL_REQUIREMENTS, fillRateDenominator: 11 });
  assert.equal(fillDen.status, NOT_EVALUABLE);
  assert.match(fillDen.problems.join(' '), /fillRateDenominator가 제안서 기준\(10\)과 다릅니다: 11/);
  // 운영 기간 변경(기록도 30일): 수정 전에는 통과
  const d30 = profitConds(() => 200, 100, OFFICIAL, 30);
  const changedDays = judgeAC1(d30, { ...FINAL_REQUIREMENTS, durationDays: 30 });
  assert.equal(changedDays.status, NOT_EVALUABLE);
  assert.match(changedDays.problems.join(' '), /durationDays가 제안서 기준\(60\)과 다릅니다: 30/);
  // 시드 수 변경(시드 목록도 50개)
  const s50 = OFFICIAL.slice(0, 50);
  const changedCount = judgeAC1(profitConds(() => 200, 100, s50), { ...FINAL_REQUIREMENTS, seedCount: 50, seeds: s50 });
  assert.equal(changedCount.status, NOT_EVALUABLE);
  assert.match(changedCount.problems.join(' '), /seedCount가 제안서 기준\(100\)과 다릅니다: 50/);
  // AC3도 같은 요구 조건 검사를 거친다
  assert.equal(agentAC3({ earlyMae: 2, lateMae: 1 }, { ...FINAL_REQUIREMENTS, durationDays: 61 }).status, NOT_EVALUABLE);
});

test('공식 기준의 정확한 경계 판정 유지: 3% 정확히 통과, 1원 모자라면 미달, 충족률 정확히 90% 통과', () => {
  // 이동평균 합 10,000 (100 × 100), 3% → 에이전트 합 10,300
  assert.equal(judgeAC1(profitConds(() => 103, 100)).status, PASS, '정확히 3%');
  assert.equal(judgeAC1(profitConds((s) => (s === OFFICIAL[0] ? 102 : 103), 100)).status, FAIL, '3%에서 1원 모자람');
  const fill = (sold) => ({
    agent: cond('adaptiveAgent', OFFICIAL.map((s, i) => agentRecord(s, { mutate: (r) => (r.totals.fullPriceSoldQuantity = i === 0 ? sold : 90) }))),
    movingAverage: profitConds(() => 0, 100).movingAverage,
  });
  assert.equal(judgeAC2(fill(90)).status, PASS, '정확히 90%');
  assert.equal(judgeAC2(fill(89)).subChecks.fillRate.status, FAIL, '90%에서 1개 모자람');
  // 축소 test 조건은 기존 계약대로 판정한다(공식 고정 검사는 evaluation 용도에만 적용)
  const t = {
    agent: cond('adaptiveAgent', ['c-1', 'c-2'].map((s) => agentRecord(s, { profit: 103 })), { purpose: 'test' }),
    movingAverage: cond('movingAverage', ['c-1', 'c-2'].map((s) => makeRunRecord(s, { products: { sandwich: { operatingProfit: 100 } } })), { purpose: 'test' }),
  };
  assert.equal(judgeAC1(t, REQ_TEST).status, PASS);
});
