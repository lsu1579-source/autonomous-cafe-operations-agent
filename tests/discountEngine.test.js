import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS, getProduct } from '../src/config/products.js';
import { DISCOUNT_RATE_OPTIONS } from '../src/config/discount.js';
import { generateScenario } from '../src/sim/scenario.js';
import { DISCOUNT_CONTEXT_KEYS, runComparison, runSimulation } from '../src/sim/engine.js';
import { StrategyDecisionError } from '../src/sim/decision.js';
import { computeMetrics } from '../src/sim/metrics.js';
import { compareForecastPeriods } from '../src/sim/forecastAccuracy.js';
import { createBaselineStrategies } from '../src/strategies/index.js';
import { createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';
import { makeScenario, ordersOf } from './support/engineFixtures.js';

const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
const noDiscount = (reason = '할인 안 함') => Object.fromEntries(PRODUCT_IDS.map((id) => [id, { rate: 0, reason }]));

/**
 * 발주 계획과 할인 계획을 따르는 테스트용 전략. events에 호출 순서와 받은 context를 기록한다.
 * discountPlan(day, ctx) → { 상품: 할인율 } (없는 상품은 0)
 */
function discountingStrategy(id, orderPlan, discountPlan, events = []) {
  return {
    id,
    name: `할인 테스트 ${id}`,
    create() {
      return {
        decideOrders(ctx) {
          events.push({ type: 'orders', day: ctx.day, ctx });
          return ordersOf(orderPlan(ctx.day, ctx));
        },
        decideDiscounts(ctx) {
          events.push({ type: 'discounts', day: ctx.day, ctx });
          const plan = discountPlan(ctx.day, ctx);
          const discounts = noDiscount();
          for (const [pid, rate] of Object.entries(plan)) discounts[pid] = { rate, reason: `테스트 ${rate}%` };
          return { discounts };
        },
      };
    },
  };
}

// ── 손 계산 운영 ─────────────────────────────────────────

test('마감 할인 운영(손 계산): 정가 판매 뒤 만료 재고를 할인 수요만큼 팔고, 남은 만료 재고만 폐기한다', () => {
  // 개업 전 샌드위치 5개 → 0일차(마지막 날) 정가 2개 판매 → 만료 예정 3개
  // 할인 잠재 고객의 필요 할인율 [5, 15, 25, 60] → 20%에서 2명 구매 → 2개 × 4,800원 = 9,600원, 1개 폐기
  const scenario = makeScenario({ walkIn: [{ sandwich: 2 }], discountCustomers: [{ sandwich: [5, 15, 25, 60] }] });
  const events = [];
  const r = runSimulation({
    scenario,
    strategy: discountingStrategy('hand', () => ({ sandwich: 5 }), () => ({ sandwich: 20 }), events),
    closingDiscount: true,
  });
  const d = r.dailyLog[0];
  assert.deepEqual(events.map((e) => `${e.type}:${e.day}`), ['orders:-1', 'discounts:0'], '마지막 날에도 할인 결정, 발주는 없음');
  assert.equal(d.walkIn.sold.sandwich, 2);
  assert.equal(d.discount.expiring.sandwich, 3);
  assert.deepEqual({ ...d.discount.decision.sandwich }, { rate: 20, price: 4800, reason: '테스트 20%' });
  assert.equal(d.discount.sold.sandwich, 2);
  assert.equal(d.discount.revenue.sandwich, 9600);
  assert.deepEqual({ ...d.discount.evaluation.demand }, { ...zeros(), sandwich: 2 });
  assert.equal(d.discount.evaluation.unmet.sandwich, 0);
  assert.equal(d.stock.discountSold.sandwich, 2);
  assert.equal(d.stock.disposed.sandwich, 1);
  assert.equal(d.stock.closing.sandwich, 0);
  assert.equal(d.stockoutObserved.sandwich, false, '정가 판매를 마친 시점에는 재고 3개');
  assert.equal(d.finance.revenue.sandwich, 2 * 6000 + 9600);
  assert.equal(r.metrics.total.operatingProfit, 2 * 6000 + 9600 - 5 * 3000);
  assert.equal(r.publicLog.history[0].discountSold.sandwich, 2);
  assert.equal(r.publicLog.history[0].sold.sandwich, 2, '정가 판매량에 할인 판매를 넣지 않는다');
  // 할인 지표
  const m = r.metrics.discount.byProduct.sandwich;
  assert.equal(m.discountSoldQuantity, 2);
  assert.equal(m.discountRevenue, 9600);
  assert.equal(m.fullPriceRevenue, 12000);
  assert.equal(m.expiringQuantity, 3);
  assert.equal(m.discountSellThroughRate, 2 / 3);
  assert.equal(m.discountDays, 1);
  assert.equal(m.rateCounts[20], 1);
  // 만료 예정 재고가 없던 상품은 할인 판단 일수·할인율 횟수에 넣지 않는다
  const cake = r.metrics.discount.byProduct.cake;
  assert.equal(m.discountDecisionDays, 1);
  assert.equal(cake.discountDecisionDays, 0);
  assert.deepEqual({ ...cake.rateCounts }, Object.fromEntries(DISCOUNT_RATE_OPTIONS.map((x) => [x, 0])));
  assert.equal(cake.discountSellThroughRate, null);
  assert.equal(r.metrics.discount.total.discountDecisionDays, 1);
  assert.equal(r.metrics.byProduct.sandwich.fillRate, 1, '정가 수요 충족률: 정가 판매 2 / 정가 수요 2');
  assert.equal(r.metrics.byProduct.sandwich.wasteRate, 1 / 5);
});

test('마감 할인 운영: 할인 수요가 재고보다 많으면 만료 재고까지만 판다(부분 판매), 미충족 할인 수요는 평가 기록에만', () => {
  const scenario = makeScenario({ walkIn: [{ cake: 1 }], discountCustomers: [{ cake: [1, 2, 3, 4, 5, 6, 7, 8] }] });
  // 케이크는 보관기한 3일: 개업 전 3개는 2일차 만료라 0일차(마지막 날)에도 만료 예정이 아니다 → 운영 기간을 3일로 둔다
  const s3 = makeScenario({ walkIn: [{}, {}, { cake: 1 }], discountCustomers: [{}, {}, { cake: [1, 2, 3, 4, 5, 6, 7, 8] }] });
  const r = runSimulation({ scenario: s3, strategy: discountingStrategy('partial', (day) => (day === -1 ? { cake: 3 } : {}), (day) => (day === 2 ? { cake: 10 } : {})), closingDiscount: true });
  const d = r.dailyLog[2];
  assert.equal(d.discount.expiring.cake, 2);
  assert.equal(d.discount.evaluation.demand.cake, 8);
  assert.equal(d.discount.sold.cake, 2, 'min(만료 재고 2, 할인 수요 8)');
  assert.equal(d.discount.evaluation.unmet.cake, 6);
  assert.equal(d.discount.revenue.cake, 2 * 6300);
  assert.equal(d.stock.disposed.cake, 0);
  assert.equal(scenario.days.length, 1);
});

test('마감 할인 운영: 다음 날 이후 만료되는 재고는 할인하지 않고, 운영 마지막 날에도 만료되지 않는 재고는 종료 재고로 남는다', () => {
  // 개업 전: 베이글 3개(0일차 입고, 1일차 만료), 쿠키 4개(6일차 만료). 0일차 발주: 베이글 4개(1일차 입고, 2일차 만료)
  // 1일차: 정가 1개(오래된 묶음, FIFO) → 만료 예정 2개만 10% 할인 → 2개 판매, 새 묶음 4개는 그대로
  // 2일차(마지막 날): 베이글 4개 만료 예정 → 50% 할인 → 4개 판매. 쿠키는 만료 예정이 아니라 할인 불가, 종료 재고 4개
  const everyone = Array.from({ length: 10 }, () => 1);
  const scenario = makeScenario({
    walkIn: [{}, { bagel: 1 }, {}],
    discountCustomers: [{ bagel: everyone, cookie: everyone }, { bagel: everyone, cookie: everyone }, { bagel: everyone, cookie: everyone }],
  });
  const events = [];
  const strategy = discountingStrategy(
    'expiring-only',
    (day) => (day === -1 ? { bagel: 3, cookie: 4 } : day === 0 ? { bagel: 4 } : {}),
    (day, ctx) => (ctx.expiringStock.bagel > 0 ? { bagel: day === 1 ? 10 : 50 } : {}),
    events,
  );
  const r = runSimulation({ scenario, strategy, closingDiscount: true });
  const [d0, d1, d2] = r.dailyLog;
  assert.equal(d0.discount.expiring.bagel, 0);
  assert.equal(d0.discount.decision.bagel.rate, 0);
  assert.equal(d1.discount.expiring.bagel, 2);
  assert.equal(d1.discount.sold.bagel, 2);
  assert.equal(d1.discount.revenue.bagel, 2 * 3600);
  assert.equal(d1.stock.closing.bagel, 4, '1일차 입고분은 할인하지 않는다');
  assert.equal(d2.discount.expiring.bagel, 4);
  assert.equal(d2.discount.sold.bagel, 4);
  assert.equal(d2.discount.revenue.bagel, 4 * 2000);
  assert.equal(d2.discount.expiring.cookie, 0);
  assert.equal(d2.stock.closing.cookie, 4, '마지막 날이어도 만료되지 않은 쿠키는 할인·폐기하지 않는다');
  assert.equal(r.metrics.total.endingStock, 4);
  assert.equal(r.metrics.total.disposedQuantity, 0);
  // 할인 context: 정가 판매 뒤, 폐기 전 재고
  const c1 = events.find((e) => e.type === 'discounts' && e.day === 1).ctx;
  assert.deepEqual({ ...c1.today.sold }, { ...zeros(), bagel: 1 });
  assert.deepEqual(c1.inventory.lots.filter((l) => l.productId === 'bagel').map((l) => [l.expiryDay, l.quantity]), [[1, 2], [2, 4]]);
  assert.equal(c1.history.length, 1, '오늘(1일차) 기록은 마감 뒤에 추가된다');
  assert.deepEqual(c1.discountHistory.map((h) => h.day), [0]);
  // 발주 context의 공개 기록에는 실제 할인 판매량만 남는다
  const o1 = events.find((e) => e.type === 'orders' && e.day === 1).ctx;
  assert.equal(o1.history[1].discountSold.bagel, 2);
  assert.equal(o1.history[1].disposed.bagel, 0);
  // 만료되지 않는 상품에 할인율을 주면 거부한다
  const bad = discountingStrategy('bad', (day) => (day === -1 ? { cookie: 4 } : {}), () => ({ cookie: 10 }));
  assert.throws(() => runSimulation({ scenario, strategy: bad, closingDiscount: true }), (e) => e instanceof StrategyDecisionError && /cookie: 당일 만료 예정 재고가 없어/.test(e.message));
});

test('마감 할인 운영: 하루의 순서는 입고 → 단체 → 정가 → 할인 결정·판매 → 폐기 → 기록 → 발주이다', () => {
  const events = [];
  const scenario = makeScenario({ walkIn: [{ sandwich: 1 }, { sandwich: 1 }], discountCustomers: [{ sandwich: [1] }, { sandwich: [1] }] });
  runSimulation({ scenario, strategy: discountingStrategy('order', () => ({ sandwich: 3 }), () => ({ sandwich: 10 }), events), closingDiscount: true });
  assert.deepEqual(events.map((e) => `${e.type}:${e.day}`), ['orders:-1', 'discounts:0', 'orders:0', 'discounts:1']);
  const disc0 = events[1].ctx;
  assert.equal(disc0.expiringStock.sandwich, 2, '정가 1개 판매 뒤 만료 예정 2개');
  assert.equal(disc0.inventory.stock.sandwich, 2, '폐기 전');
  const order0 = events[2].ctx;
  assert.equal(order0.history[0].discountSold.sandwich, 1);
  assert.equal(order0.history[0].disposed.sandwich, 1, '할인 뒤 남은 1개 폐기');
  assert.equal(order0.inventory.stock.sandwich, 0);
});

// ── 설정, 기존 전략, 검증 ─────────────────────────────────

test('마감 할인 설정: 끄면(기본값) decideDiscounts를 부르지 않고 이전 단계와 같은 기록을 남긴다', () => {
  const scenario = makeScenario({ walkIn: [{ sandwich: 1 }, {}], discountCustomers: [{ sandwich: [1, 1, 1] }, {}] });
  const events = [];
  const r = runSimulation({ scenario, strategy: discountingStrategy('off', () => ({ sandwich: 3 }), () => ({ sandwich: 50 }), events) });
  assert.ok(events.every((e) => e.type === 'orders'));
  for (const d of r.dailyLog) {
    assert.deepEqual(JSON.parse(JSON.stringify(d.discount)), { enabled: false, sold: zeros(), revenue: zeros() });
  }
  assert.deepEqual(Object.keys(r.publicLog), ['history', 'orderHistory']);
  assert.equal(r.closingDiscount, undefined);
  for (const bad of ['yes', 1, null]) {
    assert.throws(() => runSimulation({ scenario, strategy: discountingStrategy('x', () => ({}), () => ({})), closingDiscount: bad }), TypeError);
    assert.throws(() => runComparison({ scenario, strategies: [discountingStrategy('x', () => ({}), () => ({}))], closingDiscount: bad }), TypeError);
  }
});

test('마감 할인 설정: 켰는데 시나리오에 할인 잠재 고객이 없거나 형식이 틀리면 거부하고, 끄면 없어도 된다(기존 fixture 호환)', () => {
  const scenario = makeScenario({ walkIn: [{}, {}] });
  const { discountDemand, ...legacy } = scenario;
  const s = discountingStrategy('x', () => ({}), () => ({}));
  assert.doesNotThrow(() => runSimulation({ scenario: legacy, strategy: s }));
  assert.throws(() => runSimulation({ scenario: legacy, strategy: s, closingDiscount: true }), /discountDemand/);
  const broken = { ...scenario, discountDemand: { days: [discountDemand.days[0], { day: 1, requiredDiscounts: { ...discountDemand.days[1].requiredDiscounts, cake: [0] } }] } };
  assert.throws(() => runSimulation({ scenario: broken, strategy: s, closingDiscount: true }), /cake 할인 잠재 고객/);
  const short = { ...scenario, discountDemand: { days: [discountDemand.days[0]] } };
  assert.throws(() => runSimulation({ scenario: short, strategy: s, closingDiscount: true }), /discountDemand/);
});

test('기존 전략 3종: 할인 결정 기능이 없어 할인을 켜도 할인하지 않고, 기존 운영 성과 지표는 끈 경우와 같으며 할인 판단 지표는 0이다', () => {
  for (const durationDays of [30, 60, 90]) {
    const scenario = generateScenario({ seed: `base-${durationDays}`, durationDays });
    const off = runComparison({ scenario, strategies: createBaselineStrategies() });
    const on = runComparison({ scenario, strategies: createBaselineStrategies(), closingDiscount: true });
    on.results.forEach((x, i) => {
      const y = off.results[i];
      assert.deepEqual(x.metrics.total, y.metrics.total, x.strategy.id);
      assert.deepEqual(x.metrics.byProduct, y.metrics.byProduct);
      assert.deepEqual(x.metrics.byDay, y.metrics.byDay);
      assert.deepEqual(x.metrics.preOpening, y.metrics.preOpening);
      assert.deepEqual(x.publicLog.history, y.publicLog.history);
      assert.deepEqual(x.publicLog.orderHistory, y.publicLog.orderHistory);
      for (const d of x.dailyLog) {
        assert.equal(d.discount.supported, false);
        assert.ok(PRODUCT_IDS.every((id) => d.discount.decision[id].rate === 0 && d.discount.sold[id] === 0));
        assert.match(d.discount.decision.sandwich.reason, /할인 결정을 하지 않아/);
      }
      assert.equal(x.metrics.discount.total.discountDays, 0);
      // 할인 결정 미지원: 만료 예정 재고가 있어도 할인 판단·할인율 선택으로 세지 않는다. 수량 지표는 끈 경우와 같다.
      const dOn = x.metrics.discount.total;
      const dOff = y.metrics.discount.total;
      assert.ok(dOn.expiringQuantity > 0, '만료 예정 재고가 있던 날이 있어야 의미 있는 검사');
      assert.equal(dOn.discountDecisionDays, 0);
      assert.deepEqual({ ...dOn.rateCounts }, Object.fromEntries(DISCOUNT_RATE_OPTIONS.map((r) => [r, 0])));
      for (const k of ['discountSoldQuantity', 'discountRevenue', 'fullPriceRevenue', 'expiringQuantity', 'discountSellThroughRate']) {
        assert.equal(dOn[k], dOff[k], k);
      }
    });
  }
});

test('회귀: 할인 결정 미지원 전략의 0%는 할인 판단으로 세지 않고, 지원 전략이 고른 0%는 판단으로 센다(손 계산)', () => {
  // 개업 전 샌드위치 5개, 케이크 0개 → 0일차 정가 수요 0 → 만료 예정 샌드위치 5개, 케이크 0개
  // 할인 고객 필요 할인율 [10, 60] (0%면 판매 없음)
  const scenario = makeScenario({ walkIn: [{}], discountCustomers: [{ sandwich: [10, 60] }] });
  const zeroRates = Object.fromEntries(DISCOUNT_RATE_OPTIONS.map((r) => [r, 0]));
  // (가) 할인 결정 함수가 없는 전략
  const unsupported = {
    id: 'no-discount',
    name: '할인 미지원',
    create: () => ({ decideOrders: () => ordersOf({ sandwich: 5 }) }),
  };
  const a = runSimulation({ scenario, strategy: unsupported, closingDiscount: true });
  const da = a.dailyLog[0].discount;
  assert.equal(da.supported, false);
  assert.equal(da.expiring.sandwich, 5);
  const ma = a.metrics.discount;
  assert.equal(ma.byProduct.sandwich.discountDecisionDays, 0);
  assert.deepEqual({ ...ma.byProduct.sandwich.rateCounts }, zeroRates);
  assert.equal(ma.total.discountDecisionDays, 0);
  assert.equal(ma.byDay[0].total.discountDecisionDays, 0);
  assert.equal(ma.byProduct.sandwich.expiringQuantity, 5, '만료 예정 재고 정의는 그대로');
  assert.equal(ma.byProduct.sandwich.discountSoldQuantity, 0);
  assert.equal(ma.byProduct.sandwich.discountSellThroughRate, 0);
  assert.equal(a.dailyLog[0].stock.disposed.sandwich, 5);
  // (나) 할인 결정을 지원하고 스스로 0%를 고른 전략: 만료 예정 재고가 있는 상품만 0% 판단 1회
  const events = [];
  const b = runSimulation({ scenario, strategy: discountingStrategy('zero', () => ({ sandwich: 5 }), () => ({}), events), closingDiscount: true });
  assert.equal(events.filter((e) => e.type === 'discounts').length, 1);
  const mb = b.metrics.discount;
  assert.equal(b.dailyLog[0].discount.supported, true);
  assert.equal(mb.byProduct.sandwich.discountDecisionDays, 1);
  assert.deepEqual({ ...mb.byProduct.sandwich.rateCounts }, { ...zeroRates, 0: 1 });
  assert.equal(mb.byProduct.sandwich.discountDays, 0);
  assert.equal(mb.byProduct.cake.discountDecisionDays, 0, '지원 전략이라도 만료 예정 재고 0이면 판단으로 세지 않는다');
  assert.deepEqual({ ...mb.byProduct.cake.rateCounts }, zeroRates);
  assert.equal(mb.total.discountDecisionDays, 1);
  assert.equal(Object.values(mb.total.rateCounts).reduce((x, y) => x + y, 0), mb.total.discountDecisionDays);
  // 두 전략의 기존 운영 성과 지표와 할인 수량 지표는 같다(판단 지표만 다르다)
  assert.deepEqual(b.metrics.total, a.metrics.total);
  for (const k of ['discountSoldQuantity', 'discountRevenue', 'expiringQuantity', 'discountSellThroughRate']) {
    assert.equal(mb.total[k], ma.total[k], k);
  }
  // (다) 지원 전략이 20%를 고르면 20% 1회 (10%만 필요한 고객 1명 → 1개 판매)
  const c = runSimulation({ scenario, strategy: discountingStrategy('twenty', () => ({ sandwich: 5 }), () => ({ sandwich: 20 })), closingDiscount: true });
  assert.deepEqual({ ...c.metrics.discount.byProduct.sandwich.rateCounts }, { ...zeroRates, 20: 1 });
  assert.equal(c.metrics.discount.byProduct.sandwich.discountSoldQuantity, 1);
});

test('회귀: 할인 잠재 고객 목록의 빈 항목(희소 배열)·undefined·null·범위 밖 값은 전략 인스턴스를 만들기 전에 거부한다', () => {
  const base = makeScenario({ walkIn: [{}, {}] });
  let creates = 0;
  const strategy = {
    id: 'count',
    name: '생성 횟수',
    create() {
      creates += 1;
      return { decideOrders: () => ordersOf({ sandwich: 5 }), decideDiscounts: () => ({ discounts: noDiscount() }) };
    },
  };
  const withList = (list, day = 1, id = 'sandwich') => ({
    ...base,
    discountDemand: {
      days: base.discountDemand.days.map((d) =>
        d.day === day ? { day: d.day, requiredDiscounts: { ...d.requiredDiscounts, [id]: list } } : d,
      ),
    },
  });
  const holeAt = (length, hole) => {
    const list = new Array(length);
    for (let k = 0; k < length; k++) if (k !== hole) list[k] = 30;
    return list;
  };
  const bad = [
    ['길이만 있는 빈 배열 new Array(3)', new Array(3)],
    ['첫 항목이 빈 항목', holeAt(3, 0)],
    ['중간 항목이 빈 항목', holeAt(3, 1)],
    ['마지막 항목이 빈 항목', holeAt(3, 2)],
    ['undefined', [30, undefined]],
    ['null', [null]],
    ['0', [0]],
    ['101', [101]],
    ['소수', [30.5]],
    ['문자열', ['30']],
    ['NaN', [Number.NaN]],
    ['Infinity', [Number.POSITIVE_INFINITY]],
  ];
  for (const [label, list] of bad) {
    for (const product of ['sandwich', 'cookie']) {
      const scenario = withList(list, 1, product);
      assert.throws(() => runSimulation({ scenario, strategy, closingDiscount: true }), (e) => e instanceof TypeError && /할인 잠재 고객/.test(e.message), `${label} ${product}`);
      assert.throws(() => runComparison({ scenario, strategies: [strategy], closingDiscount: true }), TypeError, `${label} ${product} 비교`);
    }
  }
  assert.equal(creates, 0, '잘못된 할인 고객 데이터는 전략을 만들기 전에 거부된다');
  // 첫 항목이 빈 항목이면 오류 메시지가 빈 항목임을 알려 준다
  assert.throws(() => runSimulation({ scenario: withList(holeAt(3, 0)), strategy, closingDiscount: true }), /0번째 항목: 빈 항목/);
  // 허용: 빈 고객 목록, 계약 범위(1~100) 정수 목록. 실제 생성기의 1~80 가정은 별도(discountDemand.test.js)
  for (const ok of [[], [1], [80, 81, 100], [1, 50, 100]]) {
    assert.doesNotThrow(() => runSimulation({ scenario: withList(ok), strategy, closingDiscount: true }), JSON.stringify(ok));
  }
  // 할인을 끄면 할인 고객 데이터를 검사하지 않는다(기존 시나리오·fixture 호환)
  const before = creates;
  assert.doesNotThrow(() => runSimulation({ scenario: withList(new Array(3)), strategy }));
  assert.doesNotThrow(() => runComparison({ scenario: withList([null]), strategies: [strategy] }));
  assert.equal(creates, before + 2);
});

test('할인 결정 오류: 예외, 비동기 결과, 거부된 Promise, 함수가 아닌 decideDiscounts를 발주와 같은 방식으로 거부한다', async () => {
  const scenario = makeScenario({ walkIn: [{ sandwich: 1 }], discountCustomers: [{ sandwich: [1] }] });
  const make = (decideDiscounts) => ({
    id: 'err',
    name: '오류',
    create: () => ({ decideOrders: () => ordersOf({ sandwich: 3 }), decideDiscounts }),
  });
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    assert.throws(
      () => runSimulation({ scenario, strategy: make(() => { throw new Error('할인 계산 실패'); }), closingDiscount: true }),
      (e) => e instanceof StrategyDecisionError && /decideDiscounts 실행 중 오류: 할인 계산 실패/.test(e.message) && e.day === 0 && e.cause instanceof Error,
    );
    assert.throws(() => runSimulation({ scenario, strategy: make(async () => ({ discounts: noDiscount() })), closingDiscount: true }), /동기 함수/);
    assert.throws(() => runSimulation({ scenario, strategy: make(() => Promise.reject(new Error('늦은 실패'))), closingDiscount: true }), /동기 함수/);
    assert.throws(() => runSimulation({ scenario, strategy: make('not a function') }), /decideDiscounts는 함수여야/);
    assert.throws(() => runSimulation({ scenario, strategy: make(() => ({ discounts: { ...noDiscount(), sandwich: { rate: 25, reason: 'x' } } })), closingDiscount: true }), /할인율은/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, [], '거부된 Promise가 처리되지 않은 오류로 남지 않는다');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

// ── 정보 접근 ────────────────────────────────────────────

test('할인 context: 정해진 항목만 담은 고정 객체이고, 실제 할인 수요·잠재 고객·평가 정보가 없다', () => {
  const events = [];
  const scenario = generateScenario({ seed: 'ctx-discount', durationDays: 30 });
  runSimulation({ scenario, strategy: discountingStrategy('ctx', () => ({ sandwich: 25, bagel: 15 }), () => ({}), events), closingDiscount: true });
  const discountContexts = events.filter((e) => e.type === 'discounts').map((e) => e.ctx);
  assert.equal(discountContexts.length, 30);
  for (const ctx of discountContexts) {
    assert.deepEqual(Object.keys(ctx), [...DISCOUNT_CONTEXT_KEYS]);
    assert.ok(Object.isFrozen(ctx) && Object.isFrozen(ctx.today) && Object.isFrozen(ctx.history) && Object.isFrozen(ctx.inventory.lots));
    assert.equal(ctx.phase, 'closing');
    const text = JSON.stringify(ctx);
    for (const hidden of ['requiredDiscounts', 'discountDemand', 'evaluation', 'unmet', 'walkInDemand', 'expectedWalkIn', 'seed', 'demand']) {
      assert.ok(!text.includes(`"${hidden}"`), hidden);
    }
    // 만료 예정 재고 = 오늘 만료되는 묶음의 수량 합
    for (const id of PRODUCT_IDS) {
      const fromLots = ctx.inventory.lots.filter((l) => l.productId === id && l.expiryDay === ctx.day).reduce((s, l) => s + l.quantity, 0);
      assert.equal(ctx.expiringStock[id], fromLots);
    }
    assert.throws(() => {
      ctx.expiringStock.sandwich = 999;
    }, TypeError);
  }
});

test('실제 할인 수요만 바뀌고 공개 정보가 같으면(선택하지 않은 할인율의 고객만 다름) 할인·발주 결정과 공개 기록이 같다', () => {
  const base = generateScenario({ seed: 'hidden-discount', durationDays: 60 });
  const agent = createAdaptiveAgent();
  const first = runSimulation({ scenario: base, strategy: agent, closingDiscount: true });
  // 선택한 할인율보다 높은 할인율이 필요한 고객(그날 사지 않은 고객)을 날마다 더 넣는다 → 실현 판매는 같다
  const days = base.discountDemand.days.map((d, i) => {
    const chosen = first.dailyLog[i].discount.decision;
    const requiredDiscounts = Object.fromEntries(
      PRODUCT_IDS.map((id) => [id, [...d.requiredDiscounts[id], ...Array.from({ length: 5 }, () => Math.min(80, chosen[id].rate + 1))]]),
    );
    return { day: d.day, requiredDiscounts };
  });
  const altered = { ...base, discountDemand: { days } };
  const second = runSimulation({ scenario: altered, strategy: agent, closingDiscount: true });
  assert.deepEqual(second.publicLog, first.publicLog);
  first.dailyLog.forEach((d, i) => {
    assert.deepEqual(second.dailyLog[i].discount.decision, d.discount.decision);
    assert.deepEqual(second.dailyLog[i].decision?.orders, d.decision?.orders);
  });
  // 할인 고객 전체를 바꾸면 판매량은 달라지지만, 이 에이전트는 실제 할인 수요를 모르므로 결정은 같다
  const random = { ...base, discountDemand: generateScenario({ seed: 'other-customers', durationDays: 60 }).discountDemand };
  const third = runSimulation({ scenario: random, strategy: agent, closingDiscount: true });
  assert.notDeepEqual(third.metrics.discount.total, first.metrics.discount.total);
  first.dailyLog.forEach((d, i) => {
    assert.deepEqual(third.dailyLog[i].discount.decision, d.discount.decision);
    assert.deepEqual(third.dailyLog[i].decision?.orders, d.decision?.orders);
  });
});

// ── 적응형 에이전트: 할인 켬/끔 ────────────────────────────

const decisionsOf = (r) => [r.preOpening.decision, ...r.dailyLog.map((d) => d.decision).filter(Boolean)];

test('적응형 에이전트 할인 켬/끔(30·60·90일): 발주·예측·이유·정가 판매·고갈 관측·마감 재고·MAE가 같고, 이익 차이 = 할인 매출', () => {
  for (const durationDays of [30, 60, 90]) {
    for (const seed of ['dev-1', 'dev-5']) {
      const scenario = generateScenario({ seed, durationDays });
      for (const def of [createAdaptiveAgent(), createAdaptiveAgent({ stockoutCorrection: false })]) {
        const snapshots = {};
        const capture = (key) => ({ ...def, create() { const inst = def.create(); snapshots[key] = inst; return inst; } });
        const off = runSimulation({ scenario, strategy: capture('off') });
        const on = runSimulation({ scenario, strategy: capture('on'), closingDiscount: true });
        const label = `${seed} ${durationDays}일 ${def.id}`;
        assert.deepEqual(decisionsOf(on).map((d) => d.orders), decisionsOf(off).map((d) => d.orders), label);
        assert.deepEqual(snapshots.on.getTrace(), snapshots.off.getTrace(), '학습 기록과 예측이 같다');
        assert.deepEqual(snapshots.on.getLearningSnapshot(), snapshots.off.getLearningSnapshot(), '할인 판매량을 학습하지 않는다');
        assert.deepEqual(compareForecastPeriods(on), compareForecastPeriods(off));
        on.dailyLog.forEach((d, i) => {
          const o = off.dailyLog[i];
          assert.deepEqual(d.walkIn, o.walkIn);
          assert.deepEqual(d.stockoutObserved, o.stockoutObserved, '고갈 관측은 정가 판매 기준');
          assert.deepEqual(d.stock.closing, o.stock.closing, '할인은 오늘 폐기될 재고만 판다');
          for (const id of PRODUCT_IDS) assert.equal(d.stock.discountSold[id] + d.stock.disposed[id], o.stock.disposed[id]);
        });
        const mOn = on.metrics;
        const mOff = off.metrics;
        assert.equal(mOn.total.purchaseCost, mOff.total.purchaseCost);
        assert.equal(mOn.total.fullPriceSoldQuantity, mOff.total.fullPriceSoldQuantity);
        assert.equal(mOn.total.fillRate, mOff.total.fillRate, '정가 수요 충족률에 할인 판매를 넣지 않는다');
        assert.equal(mOn.total.totalDemand, mOff.total.totalDemand);
        assert.equal(mOn.total.operatingProfit - mOff.total.operatingProfit, mOn.discount.total.discountRevenue);
        assert.equal(mOff.total.disposedQuantity - mOn.total.disposedQuantity, mOn.discount.total.discountSoldQuantity);
        assert.equal(mOff.discount.total.discountRevenue, 0);
        assert.equal(mOff.discount.total.expiringQuantity, mOff.total.disposedQuantity);
        assert.equal(mOn.discount.total.expiringQuantity, mOff.discount.total.expiringQuantity);
        // 결정 시점 후보 평가 기록과 엔진의 할인 기록이 맞물린다
        const dt = snapshots.on.getDiscountTrace();
        assert.equal(dt.length, durationDays);
        assert.equal(snapshots.off.getDiscountTrace().length, 0, '할인을 끄면 할인 결정을 하지 않는다');
        dt.forEach((t, day) => {
          for (const id of PRODUCT_IDS) {
            assert.equal(t.products[id].rate, on.dailyLog[day].discount.decision[id].rate);
            assert.equal(t.products[id].expiring, on.dailyLog[day].discount.expiring[id]);
            assert.ok(on.dailyLog[day].discount.decision[id].reason.length > 0);
          }
        });
      }
    }
  }
});

test('할인 지표: 일별·상품별·기간 합계가 맞고, 만료 예정 재고는 엔진 기록과 같으며, 분모가 0이면 null', () => {
  const scenario = generateScenario({ seed: 'dev-2', durationDays: 60 });
  const r = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true });
  const m = r.metrics.discount;
  const keys = ['discountSoldQuantity', 'discountRevenue', 'fullPriceRevenue', 'expiringQuantity', 'discountDecisionDays', 'discountDays'];
  for (const k of keys) {
    assert.equal(PRODUCT_IDS.reduce((s, id) => s + m.byProduct[id][k], 0), m.total[k], k);
    assert.equal(m.byDay.reduce((s, d) => s + d.total[k], 0), m.total[k], k);
    for (const id of PRODUCT_IDS) assert.equal(m.byDay.reduce((s, d) => s + d.byProduct[id][k], 0), m.byProduct[id][k]);
  }
  for (const rate of DISCOUNT_RATE_OPTIONS) assert.equal(PRODUCT_IDS.reduce((s, id) => s + m.byProduct[id].rateCounts[rate], 0), m.total.rateCounts[rate]);
  assert.equal(Object.values(m.total.rateCounts).reduce((s, v) => s + v, 0), m.total.discountDecisionDays);
  r.dailyLog.forEach((d, i) => {
    for (const id of PRODUCT_IDS) {
      assert.equal(m.byDay[i].byProduct[id].expiringQuantity, d.discount.expiring[id]);
      assert.equal(d.discount.revenue[id], d.discount.sold[id] * (d.discount.decision[id].price ?? 0));
      assert.ok(d.discount.sold[id] <= d.discount.expiring[id]);
      const s = d.stock;
      assert.equal(s.closing[id], s.opening[id] + s.received[id] - s.groupDelivered[id] - s.walkInSold[id] - s.discountSold[id] - s.disposed[id]);
      assert.equal(d.finance.revenue[id], (s.groupDelivered[id] + s.walkInSold[id]) * getProduct(id).unitPrice + d.discount.revenue[id]);
    }
  });
  assert.equal(m.total.fullPriceRevenue + m.total.discountRevenue, r.metrics.total.revenue);
  assert.equal(m.total.discountSellThroughRate, m.total.discountSoldQuantity / m.total.expiringQuantity);
  assert.deepEqual(computeMetrics({ preOpening: r.preOpening, dailyLog: r.dailyLog }), r.metrics);
  const idle = m.byDay.find((d) => d.byProduct.cookie.expiringQuantity === 0);
  assert.equal(idle.byProduct.cookie.discountSellThroughRate, null);
});

test('재현성과 독립성: 같은 시드·설정이면 할인 결과가 같고, 다른 시뮬레이션을 먼저 돌려도 결과가 같다', () => {
  const scenario = generateScenario({ seed: 'repro-discount', durationDays: 60 });
  const a = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true });
  runSimulation({ scenario: generateScenario({ seed: 'other', durationDays: 90 }), strategy: createAdaptiveAgent(), closingDiscount: true });
  const b = runSimulation({ scenario, strategy: createAdaptiveAgent(), closingDiscount: true });
  assert.deepEqual(a, b);
  const viaComparison = runComparison({ scenario, strategies: [createAdaptiveAgent()], closingDiscount: true }).results[0];
  assert.deepEqual(viaComparison, a);
  // 할인 결정과 무관하게 시나리오(할인 잠재 고객 포함)는 그대로다
  assert.deepEqual(scenario.discountDemand, generateScenario({ seed: 'repro-discount', durationDays: 60 }).discountDemand);
});
