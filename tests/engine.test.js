import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS, getProduct } from '../src/config/products.js';
import { DURATION_OPTIONS } from '../src/config/simulation.js';
import { OPENING_PLAN, OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runComparison, runSimulation } from '../src/sim/engine.js';
import { QUANTITY_KEYS, computeMetrics, ratio } from '../src/sim/metrics.js';
import { constantStrategy, each, makeScenario, reactiveStrategy, scriptedStrategy } from './support/engineFixtures.js';

const ALL_STOCKOUT_FREE = ['cake', 'pudding', 'cookie'];

// ── 손으로 계산한 3일 시나리오 ────────────────────────────
//
// 샌드위치(매입 3,000 / 판매 6,000 / 1일), 베이글(1,800 / 4,000 / 2일)만 수요가 있다.
// 매장 수요: 샌드위치 [3, 5, 2], 베이글 [2, 1, 4]. 단체 주문: 베이글 4개, 1일차 납품, -2일차 접수.
// 발주: 개업 전 샌드위치 4·베이글 3, 0일차 샌드위치 4·베이글 5, 1일차 샌드위치 2·베이글 0, 2일차(마지막 날) 없음.
//
// 0일차: 입고 샌4 베3 → 매장 판매 샌3 베2 → 마감: 샌드위치 1개 폐기(만료), 베이글 1개 남음(만료 1일차)
//        매출 3×6,000 + 2×4,000 = 26,000 / 매입(0일차 발주) 4×3,000 + 5×1,800 = 21,000
// 1일차: 입고 샌4 베5 → 단체 주문 베이글 4개(0일차분 1 + 1일차분 3, FIFO) → 매장: 베이글 1, 샌드위치 4(수요 5, 미충족 1)
//        → 마감: 폐기 없음, 베이글 1개 남음(만료 2일차). 매출 4×6,000 + 5×4,000 = 44,000 / 매입 2×3,000 = 6,000
// 2일차: 입고 샌2 → 매장: 샌드위치 2(수요 2와 같음, 재고 0 → 고갈 관측), 베이글 1(수요 4, 미충족 3)
//        매출 2×6,000 + 1×4,000 = 16,000 / 발주 없음
// 개업 전 매입 4×3,000 + 3×1,800 = 17,400. 총매입 17,400 + 21,000 + 6,000 = 44,400. 총매출 86,000. 운영이익 41,600.
const HAND = makeScenario({
  walkIn: [
    { sandwich: 3, bagel: 2 },
    { sandwich: 5, bagel: 1 },
    { sandwich: 2, bagel: 4 },
  ],
  groupOrders: [{ productId: 'bagel', quantity: 4, dueDay: 1, announcedDay: -2 }],
});
const HAND_PLAN = {
  [-1]: { sandwich: 4, bagel: 3 },
  0: { sandwich: 4, bagel: 5 },
  1: { sandwich: 2, bagel: 0 },
};
const runHand = (options) => runSimulation({ scenario: HAND, strategy: scriptedStrategy('hand', (d) => HAND_PLAN[d], options) });

test('손 계산 시나리오: 일별 재고 변화와 판매·폐기 수량이 기대값과 같다', () => {
  const { dailyLog } = runHand();
  const pick = (rec, key) => [rec.stock[key].sandwich, rec.stock[key].bagel];
  const expected = [
    { opening: [0, 0], received: [4, 3], groupDelivered: [0, 0], walkInSold: [3, 2], disposed: [1, 0], closing: [0, 1] },
    { opening: [0, 1], received: [4, 5], groupDelivered: [0, 4], walkInSold: [4, 1], disposed: [0, 0], closing: [0, 1] },
    { opening: [0, 1], received: [2, 0], groupDelivered: [0, 0], walkInSold: [2, 1], disposed: [0, 0], closing: [0, 0] },
  ];
  expected.forEach((exp, day) => {
    for (const [key, value] of Object.entries(exp)) assert.deepEqual(pick(dailyLog[day], key), value, `${day}일차 ${key}`);
    for (const id of ALL_STOCKOUT_FREE) assert.equal(dailyLog[day].stock.closing[id], 0);
  });
  assert.deepEqual(dailyLog.map((r) => [r.walkIn.unmet.sandwich, r.walkIn.unmet.bagel]), [[0, 0], [1, 0], [0, 3]]);
  assert.deepEqual(
    dailyLog.map((r) => [r.stockoutObserved.sandwich, r.stockoutObserved.bagel]),
    [[false, false], [true, false], [true, true]],
  );
  // 1일차 단체 주문: FIFO로 0일차 묶음 1개 + 1일차 묶음 3개
  assert.deepEqual(
    dailyLog[1].groupOrders.map((g) => ({ ...g })),
    [{ id: 'G-T000', productId: 'bagel', announcedDay: -2, quantity: 4, delivered: 4, unmet: 0 }],
  );
  assert.deepEqual(dailyLog[0].disposedLots.map((l) => [l.productId, l.receivedDay, l.quantity]), [['sandwich', 0, 1]]);
});

test('손 계산 시나리오: 매출·매입 비용·운영이익(일별, 누적, 상품별, 전체)', () => {
  const { dailyLog, metrics, preOpening } = runHand();
  assert.equal(preOpening.decision.totalPurchaseCost, 17_400);
  assert.deepEqual(dailyLog.map((r) => ({ ...r.finance.day })), [
    { revenue: 26_000, purchaseCost: 21_000, operatingProfit: 5_000 },
    { revenue: 44_000, purchaseCost: 6_000, operatingProfit: 38_000 },
    { revenue: 16_000, purchaseCost: 0, operatingProfit: 16_000 },
  ]);
  assert.deepEqual(dailyLog.map((r) => ({ ...r.finance.cumulative })), [
    { revenue: 26_000, purchaseCost: 38_400, operatingProfit: -12_400 },
    { revenue: 70_000, purchaseCost: 44_400, operatingProfit: 25_600 },
    { revenue: 86_000, purchaseCost: 44_400, operatingProfit: 41_600 },
  ]);
  const t = metrics.total;
  assert.equal(t.revenue, 86_000);
  assert.equal(t.purchaseCost, 44_400);
  assert.equal(t.operatingProfit, 41_600);
  const s = metrics.byProduct.sandwich;
  const b = metrics.byProduct.bagel;
  assert.deepEqual([s.revenue, s.purchaseCost, s.operatingProfit], [54_000, 30_000, 24_000]);
  assert.deepEqual([b.revenue, b.purchaseCost, b.operatingProfit], [32_000, 14_400, 17_600]);
  assert.deepEqual([metrics.preOpening.total.purchaseCost, metrics.preOpening.total.orderedQuantity], [17_400, 7]);
});

test('손 계산 시나리오: 수량 지표와 비율 지표(수량 합계 기준)', () => {
  const { metrics } = runHand();
  const s = metrics.byProduct.sandwich;
  const b = metrics.byProduct.bagel;
  const pickQ = (m) => [m.orderedQuantity, m.receivedQuantity, m.soldQuantity, m.disposedQuantity, m.endingStock, m.totalDemand, m.unmetDemand];
  assert.deepEqual(pickQ(s), [10, 10, 9, 1, 0, 10, 1]);
  assert.deepEqual(pickQ(b), [8, 8, 8, 0, 0, 11, 3]);
  assert.deepEqual([b.groupOrderedQuantity, b.groupDeliveredQuantity, b.walkInSoldQuantity], [4, 4, 4]);
  assert.equal(s.wasteRate, 1 / 10);
  assert.equal(b.wasteRate, 0);
  assert.equal(s.fillRate, 9 / 10);
  assert.equal(b.fillRate, 8 / 11);
  assert.equal(b.groupFillRate, 1);
  assert.equal(s.groupFillRate, null, '단체 주문이 없으면 null');
  assert.deepEqual([s.stockoutDays, b.stockoutDays, metrics.byProduct.cookie.stockoutDays], [2, 1, 3]);
  const t = metrics.total;
  assert.equal(t.wasteRate, 1 / 18);
  assert.equal(t.fillRate, 17 / 21);
  assert.equal(t.groupFillRate, 1);
  assert.equal(t.stockoutDays, 2 + 1 + 3 * 3);
  // 일별 비율의 단순 평균과 다르다 (0일차 폐기율 1/7, 1일차 0/9, 2일차 0/2 → 평균 1/21)
  const daily = metrics.byDay.map((d) => d.total.wasteRate);
  assert.deepEqual(daily, [1 / 7, 0, 0]);
  assert.notEqual(t.wasteRate, daily.reduce((a, x) => a + x, 0) / daily.length);
  // 일별 수요 충족률
  assert.deepEqual(metrics.byDay.map((d) => d.total.fillRate), [5 / 5, 9 / 10, 3 / 6]);
});

test('운영이익 = 판매 매출 − 매입 비용 (폐기 비용·기회손실을 다시 빼지 않고, 입고 때 중복 차감하지 않음)', () => {
  const { metrics, dailyLog } = runHand();
  const t = metrics.total;
  const orderedCost = PRODUCT_IDS.reduce((s, id) => s + metrics.byProduct[id].orderedQuantity * getProduct(id).unitCost, 0);
  const receivedCost = PRODUCT_IDS.reduce((s, id) => s + metrics.byProduct[id].receivedQuantity * getProduct(id).unitCost, 0);
  const soldRevenue = PRODUCT_IDS.reduce((s, id) => s + metrics.byProduct[id].soldQuantity * getProduct(id).unitPrice, 0);
  const disposedCost = PRODUCT_IDS.reduce((s, id) => s + metrics.byProduct[id].disposedQuantity * getProduct(id).unitCost, 0);
  assert.equal(t.purchaseCost, orderedCost, '매입 비용은 발주 수량 기준');
  assert.equal(orderedCost, receivedCost, '이 시나리오에서는 발주분이 모두 입고된다');
  assert.equal(t.revenue, soldRevenue);
  assert.equal(t.operatingProfit, soldRevenue - orderedCost);
  assert.ok(disposedCost > 0);
  assert.notEqual(t.operatingProfit, soldRevenue - orderedCost - disposedCost, '폐기 비용을 두 번 빼지 않는다');
  assert.notEqual(t.purchaseCost, orderedCost + receivedCost, '입고 때 다시 차감하지 않는다');
  // 입고일(다음 날)이 아니라 발주한 날에 매입 비용이 기록된다
  assert.equal(dailyLog[0].finance.day.purchaseCost, 21_000);
  assert.equal(dailyLog[2].finance.day.purchaseCost, 0, '마지막 날에는 입고만 있고 발주가 없다');
});

// ── 개업 전 발주 ──────────────────────────────────────────

test('개업 전 발주: 초기 재고 0에서 -1일차에 발주하고 0일차 아침에 입고되어 0일차에 판매한다', () => {
  const calls = [];
  const result = runSimulation({
    scenario: makeScenario({ walkIn: [{ cookie: 5 }, { cookie: 1 }] }),
    strategy: scriptedStrategy('pre', (d) => (d === -1 ? { cookie: 7 } : {}), { calls }),
  });
  const pre = calls[0];
  assert.equal(pre.phase, 'pre-opening');
  assert.equal(pre.day, -1);
  assert.equal(pre.arrivalDay, 0);
  assert.deepEqual({ ...pre.inventory.stock }, each(0), '초기 재고 0');
  assert.deepEqual([...pre.inventory.lots], []);
  assert.deepEqual([...pre.history], [], '개업 전 판매 기록 없음');
  assert.deepEqual([...pre.orderHistory], []);
  assert.equal(result.preOpening.decision.orders.cookie.quantity, 7);
  assert.equal(result.preOpening.decision.purchaseCost.cookie, 7 * 1000);
  const day0 = result.dailyLog[0];
  assert.deepEqual({ ...day0.stock.opening }, each(0));
  assert.equal(day0.stock.received.cookie, 7);
  assert.equal(day0.receivedLots[0].receivedDay, 0);
  assert.equal(day0.stock.walkInSold.cookie, 5);
  assert.equal(result.metrics.total.purchaseCost, 7000, '개업 전 발주 비용이 전체 매입 비용에 포함된다');
  assert.equal(result.metrics.total.operatingProfit, 6 * 2800 - 7000);
});

test('초기 참고 판매량: 공개 운영 계획에서 만든 값이며 모든 전략이 같은 값을 받는다', () => {
  assert.deepEqual({ ...OPENING_REFERENCE_SALES }, { sandwich: 18, bagel: 12, cake: 6, pudding: 8, cookie: 22 });
  for (const id of PRODUCT_IDS) {
    assert.equal(OPENING_REFERENCE_SALES[id], Math.round(OPENING_PLAN.expectedDailyVisitors * OPENING_PLAN.purchaseRates[id]));
  }
  assert.ok(Object.isFrozen(OPENING_REFERENCE_SALES) && Object.isFrozen(OPENING_PLAN.purchaseRates));
  const callsA = [];
  const callsB = [];
  runComparison({
    scenario: generateScenario({ seed: 'ref', durationDays: 30 }),
    strategies: [constantStrategy('a', each(1), { calls: callsA }), constantStrategy('b', each(9), { calls: callsB })],
  });
  assert.equal(callsA[0].openingReferenceSales, OPENING_REFERENCE_SALES);
  assert.deepEqual(callsA[0].openingReferenceSales, callsB[0].openingReferenceSales);
});

// ── 처리 순서 ─────────────────────────────────────────────

test('단체 주문은 매장 고객보다 먼저 처리되고, 부족하면 부분 이행하며 미이행분은 이월하지 않는다', () => {
  const scenario = makeScenario({
    walkIn: [{ cookie: 5 }, { cookie: 5 }, { cookie: 0 }],
    groupOrders: [
      { productId: 'cookie', quantity: 8, dueDay: 0, announcedDay: -3 },
      { productId: 'cookie', quantity: 12, dueDay: 1, announcedDay: -1 },
    ],
  });
  const { dailyLog, metrics } = runSimulation({
    scenario,
    strategy: scriptedStrategy('g', (d) => ({ cookie: d === -1 ? 10 : d === 0 ? 8 : 0 })),
  });
  // 0일차: 재고 10 → 단체 8 전량, 매장 2 (수요 5, 미충족 3)
  assert.deepEqual([dailyLog[0].groupOrders[0].delivered, dailyLog[0].groupOrders[0].unmet], [8, 0]);
  assert.deepEqual([dailyLog[0].walkIn.sold.cookie, dailyLog[0].walkIn.unmet.cookie], [2, 3]);
  // 1일차: 재고 8 → 단체 12 중 8 부분 이행(미이행 4), 매장 0 (수요 5 전부 미충족)
  assert.deepEqual([dailyLog[1].groupOrders[0].delivered, dailyLog[1].groupOrders[0].unmet], [8, 4]);
  assert.deepEqual([dailyLog[1].walkIn.sold.cookie, dailyLog[1].walkIn.unmet.cookie], [0, 5]);
  // 2일차: 단체 주문 미이행분은 다시 처리하지 않는다
  assert.deepEqual([...dailyLog[2].groupOrders], []);
  assert.equal(dailyLog[2].stock.groupDelivered.cookie, 0);
  const c = metrics.byProduct.cookie;
  assert.deepEqual([c.groupOrderedQuantity, c.groupDeliveredQuantity, c.groupFillRate], [20, 16, 16 / 20]);
  assert.equal(c.unmetDemand, 3 + 4 + 5);
  assert.equal(c.totalDemand, 5 + 5 + 20);
});

test('일별 처리 순서: 입고 → 단체 주문 → 매장 판매 → (할인 자리) → 폐기 → 기록 → 발주', () => {
  const calls = [];
  // 샌드위치는 보관기한 1일: 입고 당일 판매되고 남으면 그날 마감에 폐기된다.
  const scenario = makeScenario({
    walkIn: [{ sandwich: 2 }, { sandwich: 2 }, { sandwich: 1 }],
    groupOrders: [{ productId: 'sandwich', quantity: 3, dueDay: 1, announcedDay: -1 }],
  });
  const { dailyLog } = runSimulation({ scenario, strategy: constantStrategy('order', { sandwich: 4 }, { calls }) });
  // 입고 후 판매: 0일차 판매가 개업 전 발주분으로 이루어진다
  assert.equal(dailyLog[0].stock.walkInSold.sandwich, 2);
  // 단체 주문이 먼저: 1일차 재고 4 → 단체 3, 매장 1 (매장 수요 2 중 1 미충족)
  assert.deepEqual([dailyLog[1].stock.groupDelivered.sandwich, dailyLog[1].stock.walkInSold.sandwich], [3, 1]);
  // 판매 뒤 폐기: 당일 만료 재고도 먼저 팔고 남은 것만 폐기
  assert.deepEqual(dailyLog.map((r) => r.stock.disposed.sandwich), [2, 0, 3]);
  // 할인 자리: 비활성화
  for (const r of dailyLog) {
    assert.equal(r.discount.enabled, false);
    assert.deepEqual({ ...r.discount.sold }, each(0));
  }
  // 기록 후 발주: d일차 결정 시점에 d일차 기록이 이미 있고, 재고는 마감 후 재고(만료분 폐기 후)다
  for (const ctx of calls.slice(1)) {
    assert.equal(ctx.history.length, ctx.day + 1);
    assert.equal(ctx.history[ctx.day].day, ctx.day);
    assert.deepEqual({ ...ctx.inventory.stock }, { ...dailyLog[ctx.day].stock.closing });
    assert.ok(ctx.inventory.lots.every((l) => l.expiryDay > ctx.day), '결정 시점 재고에 만료 묶음 없음');
  }
  // 묶음별 수량은 남은 수량이고, 상품별 합이 현재 재고와 같다
  const bagelCalls = [];
  const bagelRun = runSimulation({
    scenario: makeScenario({ walkIn: [{ bagel: 3 }, { bagel: 1 }, {}] }),
    strategy: constantStrategy('b', { bagel: 5 }, { calls: bagelCalls }),
  });
  assert.deepEqual(bagelCalls[1].inventory.lots.map((l) => ({ ...l })), [{ productId: 'bagel', receivedDay: 0, expiryDay: 1, quantity: 2 }]);
  for (const ctx of bagelCalls) {
    for (const id of PRODUCT_IDS) {
      const sum = ctx.inventory.lots.filter((l) => l.productId === id).reduce((s2, l) => s2 + l.quantity, 0);
      assert.equal(sum, ctx.inventory.stock[id]);
    }
  }
  // 1일차: 0일차 묶음 2개 중 1개 판매, 남은 1개는 만료 폐기 → 1일차 입고분 5개만 남는다
  assert.deepEqual([bagelRun.dailyLog[1].stock.disposed.bagel, bagelRun.dailyLog[1].stock.closing.bagel], [1, 5]);
  // 발주분은 다음 날 입고
  assert.deepEqual(dailyLog.map((r) => r.stock.received.sandwich), [4, 4, 4]);
});

test('마지막 날에는 발주하지 않고, 결정 횟수는 개업 전 1회 + (운영 기간 - 1)회다', () => {
  for (const durationDays of DURATION_OPTIONS) {
    const calls = [];
    const result = runSimulation({
      scenario: generateScenario({ seed: `last-${durationDays}`, durationDays }),
      strategy: constantStrategy('c', each(5), { calls }),
    });
    assert.equal(calls.length, durationDays);
    assert.deepEqual(calls.map((c) => c.day), Array.from({ length: durationDays }, (_, i) => i - 1));
    assert.equal(result.dailyLog[durationDays - 1].decision, null);
    assert.equal(result.dailyLog[durationDays - 1].finance.day.purchaseCost, 0);
    assert.equal(result.publicLog.orderHistory.length, durationDays);
    // 발주분이 모두 입고되어 입고 대기 발주가 남지 않는다
    for (const id of PRODUCT_IDS) {
      assert.equal(result.metrics.byProduct[id].orderedQuantity, result.metrics.byProduct[id].receivedQuantity);
    }
  }
});

test('운영 종료 시 남은 정상 재고는 폐기하지 않고 잔존가치도 더하지 않는다', () => {
  // 쿠키(보관기한 7일)를 매일 10개 발주, 수요 3개 → 끝에 정상 재고가 남는다
  const scenario = makeScenario({ walkIn: Array.from({ length: 4 }, () => ({ cookie: 3 })) });
  const { metrics, dailyLog } = runSimulation({ scenario, strategy: constantStrategy('k', { cookie: 10 }) });
  const c = metrics.byProduct.cookie;
  assert.equal(c.receivedQuantity, 40);
  assert.equal(c.soldQuantity, 12);
  assert.equal(c.disposedQuantity, 0, '만료되지 않은 재고는 폐기하지 않는다');
  assert.equal(c.endingStock, 28);
  assert.equal(dailyLog[3].stock.closing.cookie, 28);
  assert.equal(c.revenue, 12 * 2800);
  assert.equal(c.purchaseCost, 40 * 1000);
  assert.equal(c.operatingProfit, 12 * 2800 - 40 * 1000, '남은 재고의 가치를 더하지 않는다');
  assert.equal(c.wasteRate, 0);
});

// ── 30·60·90일 운영과 재현성 ──────────────────────────────

/** 매일·상품별 재고 흐름과 수량 보존을 검사한다. */
function assertDailyConsistency(result, scenario) {
  const { dailyLog, metrics, preOpening } = result;
  let prevClosing = PRODUCT_IDS.reduce((o, id) => ({ ...o, [id]: 0 }), {});
  let prevDecision = preOpening.decision;
  for (const r of dailyLog) {
    for (const id of PRODUCT_IDS) {
      const s = r.stock;
      assert.equal(s.opening[id], prevClosing[id], `${r.day}일차 ${id}: 시작 재고 = 전날 마감 재고`);
      assert.equal(s.received[id], prevDecision.orders[id].quantity, `${r.day}일차 ${id}: 입고 = 전날 발주`);
      assert.equal(
        s.closing[id],
        s.opening[id] + s.received[id] - s.groupDelivered[id] - s.walkInSold[id] - s.discountSold[id] - s.disposed[id],
        `${r.day}일차 ${id}: 재고 흐름`,
      );
      assert.ok(s.closing[id] >= 0);
      assert.equal(r.walkIn.demand[id], scenario.days[r.day].walkInDemand[id]);
      assert.equal(r.walkIn.sold[id] + r.walkIn.unmet[id], r.walkIn.demand[id]);
      // 재고가 남았으면 매장 수요를 모두 채웠다 / 미충족이 있으면 재고 고갈이 관측되었다
      if (!r.stockoutObserved[id]) assert.equal(r.walkIn.unmet[id], 0);
      if (r.walkIn.unmet[id] > 0) assert.equal(r.stockoutObserved[id], true);
    }
    for (const g of r.groupOrders) assert.equal(g.delivered + g.unmet, g.quantity);
    prevClosing = r.stock.closing;
    if (r.decision) prevDecision = r.decision;
  }
  // 수량 보존: 입고 = 판매 + 폐기 + 종료 재고
  for (const id of PRODUCT_IDS) {
    const m = metrics.byProduct[id];
    assert.equal(m.receivedQuantity, m.soldQuantity + m.disposedQuantity + m.endingStock, id);
  }
  // 전체 = 상품별 합, 기간 = 개업 전 + 일별 합
  for (const k of QUANTITY_KEYS) {
    assert.equal(metrics.total[k], PRODUCT_IDS.reduce((s, id) => s + metrics.byProduct[id][k], 0), `total ${k}`);
    assert.equal(metrics.total[k], metrics.preOpening.total[k] + metrics.byDay.reduce((s, d) => s + d.total[k], 0), `days ${k}`);
  }
  const last = dailyLog[dailyLog.length - 1].finance.cumulative;
  assert.deepEqual(
    [last.revenue, last.purchaseCost, last.operatingProfit],
    [metrics.total.revenue, metrics.total.purchaseCost, metrics.total.operatingProfit],
  );
}

test('30·60·90일 운영: 일별 재고 흐름, 수량 보존, 지표 합계가 맞는다', () => {
  for (const durationDays of DURATION_OPTIONS) {
    for (const seed of ['ops-a', 'ops-b', 'ops-c']) {
      const scenario = generateScenario({ seed, durationDays });
      const { results } = runComparison({
        scenario,
        strategies: [constantStrategy('const', each(12)), reactiveStrategy('reactive'), constantStrategy('zero', each(0))],
      });
      for (const result of results) {
        assert.equal(result.dailyLog.length, durationDays);
        assert.equal(result.durationDays, durationDays);
        assertDailyConsistency(result, scenario);
      }
    }
  }
});

test('같은 시드와 같은 전략이면 결과가 완전히 같고, 시드가 다르면 달라진다', () => {
  const run = (seed) =>
    JSON.stringify(runSimulation({ scenario: generateScenario({ seed, durationDays: 90 }), strategy: reactiveStrategy('r') }));
  assert.equal(run('same'), run('same'));
  assert.notEqual(run('same'), run('other'));
});

test('기간이 달라도 같은 시드의 앞부분 운영 결과(재고·판매)는 같다', () => {
  const r30 = runSimulation({ scenario: generateScenario({ seed: 'prefix', durationDays: 30 }), strategy: reactiveStrategy('r') });
  const r90 = runSimulation({ scenario: generateScenario({ seed: 'prefix', durationDays: 90 }), strategy: reactiveStrategy('r') });
  for (let d = 0; d < 29; d++) {
    assert.deepEqual(r30.dailyLog[d].stock, r90.dailyLog[d].stock, `${d}일차`);
    assert.deepEqual(r30.dailyLog[d].finance.cumulative, r90.dailyLog[d].finance.cumulative);
  }
});

// ── 분모가 0인 지표 ───────────────────────────────────────

test('분모가 0이면 비율은 null이다', () => {
  assert.equal(ratio(0, 0), null);
  assert.equal(ratio(5, 0), null);
  assert.equal(ratio(0, 4), 0);
  assert.equal(ratio(3, 4), 0.75);
  // 발주·수요·단체 주문이 모두 없는 운영
  const { metrics } = runSimulation({ scenario: makeScenario({ walkIn: [{}, {}] }), strategy: constantStrategy('z', each(0)) });
  for (const block of [metrics.total, metrics.byProduct.cake, metrics.byDay[0].total, metrics.preOpening.total]) {
    assert.equal(block.wasteRate, null);
    assert.equal(block.fillRate, null);
    assert.equal(block.groupFillRate, null);
    assert.equal(block.operatingProfit, 0);
  }
  // 수요는 있지만 입고가 없으면: 폐기율 null, 수요 충족률 0
  const noStock = runSimulation({ scenario: makeScenario({ walkIn: [{ cake: 3 }] }), strategy: constantStrategy('z', each(0)) });
  assert.equal(noStock.metrics.byProduct.cake.wasteRate, null);
  assert.equal(noStock.metrics.byProduct.cake.fillRate, 0);
  // 입고는 있지만 수요가 없으면: 수요 충족률 null, 폐기율 계산
  const noDemand = runSimulation({
    scenario: makeScenario({ walkIn: [{}, {}] }),
    strategy: scriptedStrategy('s', (d) => (d === -1 ? { sandwich: 2 } : {})),
  });
  assert.equal(noDemand.metrics.byProduct.sandwich.fillRate, null);
  assert.equal(noDemand.metrics.byProduct.sandwich.wasteRate, 1);
  // 일별 폐기율: 입고 없는 날의 폐기(이전 입고분)는 분모 0 → null
  const late = runSimulation({
    scenario: makeScenario({ walkIn: [{}, {}] }),
    strategy: scriptedStrategy('b', (d) => (d === -1 ? { bagel: 2 } : {})),
  });
  assert.deepEqual(late.metrics.byDay.map((d) => d.byProduct.bagel.wasteRate), [0, null]);
  assert.equal(late.metrics.byDay[1].byProduct.bagel.disposedQuantity, 2);
  assert.equal(late.metrics.byProduct.bagel.wasteRate, 1);
});

test('computeMetrics는 내부 운영 기록에서 다시 계산해도 같은 지표를 낸다', () => {
  const result = runHand();
  assert.deepEqual(computeMetrics({ preOpening: result.preOpening, dailyLog: result.dailyLog }), result.metrics);
});

// ── 운영 기록 ─────────────────────────────────────────────

test('운영 기록: 날짜별 환경, 재고 변화, 판매·폐기 결과, 발주 수량과 이유, 매출·비용·이익을 담는다', () => {
  const scenario = generateScenario({ seed: 'log', durationDays: 30 });
  const result = runSimulation({ scenario, strategy: reactiveStrategy('r') });
  for (const r of result.dailyLog) {
    assert.deepEqual(Object.keys(r).sort(), [
      'day', 'decision', 'discount', 'disposedLots', 'environment', 'finance', 'groupOrders',
      'receivedLots', 'stock', 'stockoutObserved', 'walkIn',
    ]);
    assert.equal(r.environment.weather, scenario.days[r.day].weather);
    assert.equal(r.environment.isExamPeriod, scenario.days[r.day].isExamPeriod);
    assert.deepEqual(Object.keys(r.stock).sort(), ['closing', 'discountSold', 'disposed', 'groupDelivered', 'opening', 'received', 'walkInSold']);
    assert.deepEqual(Object.keys(r.finance).sort(), ['cumulative', 'day', 'operatingProfit', 'purchaseCost', 'revenue']);
    for (const lot of r.disposedLots) assert.ok(PRODUCT_IDS.includes(lot.productId));
  }
  // 모든 발주 결정에 상품별 수량과 이유가 기록된다 (개업 전 포함)
  const decisions = [result.preOpening.decision, ...result.dailyLog.map((r) => r.decision).filter(Boolean)];
  assert.equal(decisions.length, 30);
  for (const d of decisions) {
    assert.deepEqual(Object.keys(d.orders), [...PRODUCT_IDS]);
    for (const id of PRODUCT_IDS) {
      assert.ok(Number.isInteger(d.orders[id].quantity));
      assert.ok(d.orders[id].reason.trim().length > 0, `${d.day}일차 ${id} 이유`);
      assert.equal(d.purchaseCost[id], d.orders[id].quantity * getProduct(id).unitCost);
    }
    assert.ok(d.basis.observation.day === d.day);
  }
});
