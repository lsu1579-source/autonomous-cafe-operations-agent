import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS } from '../src/config/products.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runSimulation } from '../src/sim/engine.js';
import { actualTotalDemand, compareForecastPeriods, computeForecastErrors, forecastsByArrivalDay } from '../src/sim/forecastAccuracy.js';
import { createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';
import { makeScenario } from './support/engineFixtures.js';

/** arrivalDay와 상품으로 forecast를 정하는 테스트용 전략 (발주는 하지 않는다) */
const forecastStrategy = (forecast) => ({
  id: 'forecast-only',
  name: '예측 테스트',
  create: () => ({
    decideOrders: (ctx) => ({
      orders: Object.fromEntries(PRODUCT_IDS.map((id) => [id, { quantity: 0, reason: '예측만', forecast: forecast(ctx.arrivalDay, id) }])),
    }),
  }),
});

// 4일 시나리오: 쿠키 매장 수요 [10, 12, 8, 5] + 2일차 단체 6개, 푸딩 1일차 3개, 샌드위치 매일 5개
const SCENARIO = makeScenario({
  walkIn: [
    { cookie: 10, sandwich: 5 },
    { cookie: 12, sandwich: 5, pudding: 3 },
    { cookie: 8, sandwich: 5 },
    { cookie: 5, sandwich: 5 },
  ],
  groupOrders: [{ productId: 'cookie', quantity: 6, dueDay: 2, announcedDay: 0 }],
});
// 예측: 쿠키 2a + 9, 케이크 null(예측 없음), 푸딩 0, 샌드위치 5, 베이글 a  (a = arrivalDay)
const FORECAST = (a, id) => ({ cookie: 2 * a + 9, cake: null, pudding: 0, sandwich: 5, bagel: a })[id];

test('예측 오차: 예측은 결정 날짜가 아니라 arrivalDay에 연결하고, 개업 전 예측은 0일차다', () => {
  const r = runSimulation({ scenario: SCENARIO, strategy: forecastStrategy(FORECAST) });
  const map = forecastsByArrivalDay(r);
  assert.deepEqual([...map.keys()], [0, 1, 2, 3]);
  for (const [day, entry] of map) {
    assert.equal(entry.decisionDay, day - 1);
    assert.equal(entry.forecasts.cookie, 2 * day + 9);
    assert.equal(entry.forecasts.cake, null);
  }
  // 실제 총수요 = 매장 수요 + 그날 납품 단체 주문
  assert.deepEqual(r.dailyLog.map((d) => actualTotalDemand(d, 'cookie')), [10, 12, 14, 5]);
});

test('예측 오차: 상품별·전체 MAE (손 계산), 예측 0은 유효하고 누락은 0으로 바꾸지 않는다', () => {
  const r = runSimulation({ scenario: SCENARIO, strategy: forecastStrategy(FORECAST) });
  const all = computeForecastErrors(r, { fromDay: 0, toDay: 3 });
  // 쿠키: |9−10| + |11−12| + |13−14| + |15−5| = 13 → 3.25
  assert.deepEqual(all.byProduct.cookie, { mae: 3.25, count: 4, missing: 0 });
  // 베이글: 예측 0,1,2,3 / 수요 0 → 6/4
  assert.deepEqual(all.byProduct.bagel, { mae: 1.5, count: 4, missing: 0 });
  // 푸딩: 예측 0(유효) / 수요 0,3,0,0 → 3/4
  assert.deepEqual(all.byProduct.pudding, { mae: 0.75, count: 4, missing: 0 });
  assert.deepEqual(all.byProduct.sandwich, { mae: 0, count: 4, missing: 0 });
  // 케이크: 예측 없음 → MAE 없음(0이 아님), 누락 4
  assert.deepEqual(all.byProduct.cake, { mae: null, count: 0, missing: 4 });
  // 전체: (13 + 6 + 3 + 0) / 16 = 1.375. 누락된 케이크는 개수에 넣지 않는다
  assert.deepEqual(all.overall, { mae: 22 / 16, count: 16, missing: 4 });
  // 1~2일차: 쿠키 (1+1)/2, 베이글 (1+2)/2, 푸딩 (3+0)/2, 샌드위치 0 → 전체 8/8 = 1
  const part = computeForecastErrors(r, { fromDay: 1, toDay: 2 });
  assert.equal(part.byProduct.cookie.mae, 1);
  assert.equal(part.byProduct.bagel.mae, 1.5);
  assert.equal(part.overall.mae, 1);
  // 예측을 모두 0으로 낸 경우는 누락이 아니다
  const zero = computeForecastErrors(runSimulation({ scenario: SCENARIO, strategy: forecastStrategy(() => 0) }), { fromDay: 0, toDay: 3 });
  assert.equal(zero.overall.missing, 0);
  assert.equal(zero.byProduct.cookie.mae, (10 + 12 + 14 + 5) / 4);
});

test('예측 오차: 잘못된 기간은 거부한다', () => {
  const r = runSimulation({ scenario: SCENARIO, strategy: forecastStrategy(FORECAST) });
  for (const range of [{ fromDay: -1, toDay: 2 }, { fromDay: 0, toDay: 4 }, { fromDay: 3, toDay: 1 }, { fromDay: 0.5, toDay: 2 }]) {
    assert.throws(() => computeForecastErrors(r, range), RangeError, JSON.stringify(range));
  }
  assert.throws(() => compareForecastPeriods(r, { earlyDays: 7 }), RangeError, '4일 운영에 7일 비교 불가');
});

test('예측 오차: 60일 운영의 최초 7일(0~6일차)과 마지막 30일(30~59일차)을 시나리오 실제 수요로 직접 계산한 값과 같다', () => {
  const scenario = generateScenario({ seed: 'dev-mae', durationDays: 60 });
  const r = runSimulation({ scenario, strategy: createAdaptiveAgent() });
  const cmp = compareForecastPeriods(r);
  assert.equal(cmp.early.fromDay, 0);
  assert.equal(cmp.early.toDay, 6);
  assert.equal(cmp.late.fromDay, 30);
  assert.equal(cmp.late.toDay, 59);
  assert.equal(cmp.overlapping, false);
  // 독립 계산: 결정 기록의 forecast(arrivalDay 기준)와 시나리오의 totalDemand
  const decisions = [r.preOpening.decision, ...r.dailyLog.map((d) => d.decision).filter(Boolean)];
  const mae = (from, to, ids) => {
    let sum = 0;
    let n = 0;
    for (const d of decisions) {
      if (d.arrivalDay < from || d.arrivalDay > to) continue;
      for (const id of ids) {
        sum += Math.abs(d.orders[id].forecast - scenario.days[d.arrivalDay].totalDemand[id]);
        n += 1;
      }
    }
    return sum / n;
  };
  assert.ok(Math.abs(cmp.early.overall.mae - mae(0, 6, PRODUCT_IDS)) < 1e-9);
  assert.ok(Math.abs(cmp.late.overall.mae - mae(30, 59, PRODUCT_IDS)) < 1e-9);
  for (const id of PRODUCT_IDS) {
    assert.ok(Math.abs(cmp.early.byProduct[id].mae - mae(0, 6, [id])) < 1e-9, id);
    assert.equal(cmp.late.byProduct[id].count, 30);
  }
  assert.equal(cmp.early.overall.count, 35);
  assert.equal(cmp.late.overall.count, 150);
  const expected = (cmp.early.overall.mae - cmp.late.overall.mae) / cmp.early.overall.mae;
  assert.ok(Math.abs(cmp.improvement.overall - expected) < 1e-12);
  // 30일 운영에서는 두 기간이 겹친다는 사실을 함께 돌려준다
  const short = compareForecastPeriods(runSimulation({ scenario: generateScenario({ seed: 'dev-mae', durationDays: 30 }), strategy: createAdaptiveAgent() }));
  assert.equal(short.overlapping, true);
});
