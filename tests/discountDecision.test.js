import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, PRODUCT_IDS } from '../src/config/products.js';
import { DISCOUNT_CUSTOMER_MODEL, DISCOUNT_RATE_OPTIONS, discountedPrice } from '../src/config/discount.js';
import { MAX_REASON_LENGTH, StrategyDecisionError, validateDiscountDecision } from '../src/sim/decision.js';
import { DISCOUNT_CONTEXT_KEYS } from '../src/sim/engine.js';
import { DISCOUNT_SCORE_TOLERANCE, evaluateDiscountCandidates, expectedPoissonSales } from '../src/agent/discountEvaluator.js';
import { createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);
const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));

/** 독립 참조: 포아송 pmf를 직접 더해 E[min(S, D)] */
function refExpectedSales(stock, mean) {
  let sum = 0;
  let p = Math.exp(-mean);
  for (let k = 0; k < 400; k++) {
    sum += Math.min(stock, k) * p;
    p = (p * mean) / (k + 1);
  }
  return sum;
}

/** 운영 엔진이 넘기는 할인 context와 같은 형태 */
function discountContext({ day = 5, expiring = {}, products = PRODUCTS, customerModel = DISCOUNT_CUSTOMER_MODEL } = {}) {
  const expiringStock = { ...zeros(), ...expiring };
  return Object.freeze({
    phase: 'closing',
    day,
    observation: { day, durationDays: 30, dayOfWeek: day % 7, dayName: '-', isExamPeriod: false, examPeriodName: null, weatherForecast: [], knownGroupOrders: [] },
    products,
    discountPolicy: { rateOptions: DISCOUNT_RATE_OPTIONS, customerModel },
    inventory: { stock: expiringStock, lots: [] },
    expiringStock,
    today: { day, received: zeros(), groupDelivered: zeros(), sold: zeros(), stockout: zeros() },
    history: [],
    orderHistory: [],
    discountHistory: [],
  });
}

const sandwichInput = (expiring, overrides = {}) => ({
  expiring,
  rateOptions: DISCOUNT_RATE_OPTIONS,
  meanCustomers: 5,
  maxRequiredDiscount: 80,
  priceOf: (rate) => discountedPrice(6000, rate),
  ...overrides,
});

// ── 기대 판매량과 기대 매출 ────────────────────────────────

test('기대 판매량 E[min(S, D)], D ~ 포아송: 손 계산과 독립 참조 계산', () => {
  close(expectedPoissonSales(1, 1), 1 - Math.exp(-1), 1e-12, 'S=1: P(D≥1)');
  close(expectedPoissonSales(2, 1), 2 - 3 / Math.E, 1e-12, 'S=2: 2 − 2·P(0) − 1·P(1)');
  assert.equal(expectedPoissonSales(0, 3), 0);
  assert.equal(expectedPoissonSales(5, 0), 0);
  for (const [s, m] of [[1, 0.625], [3, 1.875], [7, 2.5], [20, 3.125], [40, 30]]) close(expectedPoissonSales(s, m), refExpectedSales(s, m), 1e-9, `${s},${m}`);
  for (const bad of [[-1, 1], [1.5, 1], [1, -1], [1, NaN]]) assert.throws(() => expectedPoissonSales(...bad), RangeError);
});

test('기대 판매량은 min(재고, 평균 수요)와 다르다 (재고가 적을수록 차이가 크다)', () => {
  // S = 1, 평균 1: min(1, 1) = 1이지만 E[min(1, D)] = 1 − e⁻¹ ≈ 0.632
  const sold = expectedPoissonSales(1, 1);
  assert.ok(sold < 0.64 && sold > 0.63);
  assert.notEqual(sold, Math.min(1, 1));
  // 재고가 충분히 많으면 평균 수요에 가까워진다
  close(expectedPoissonSales(50, 3.125), 3.125, 1e-9);
});

test('할인 후보 평가: 샌드위치 만료 재고 1개, 모든 후보의 기대 매출 손 계산 — 가장 높은 할인율이 최선이 아니다', () => {
  // m(δ) = 5 × δ/80, 기대 판매 = 1 − e^(−m), 기대 매출 = 할인 가격 × 기대 판매
  //  10%: 5,400 × (1 − e^−0.625) = 2,509.59 | 20%: 4,800 × (1 − e^−1.25) = 3,424.78 | 30%: 4,200 × (1 − e^−1.875) = 3,555.91
  //  40%: 3,600 × (1 − e^−2.5) = 3,304.49   | 50%: 3,000 × (1 − e^−3.125) = 2,868.19
  const r = evaluateDiscountCandidates(sandwichInput(1));
  assert.deepEqual(r.candidates.map((c) => c.rate), [0, 10, 20, 30, 40, 50]);
  assert.deepEqual(r.candidates.map((c) => c.price), [null, 5400, 4800, 4200, 3600, 3000]);
  const hand = [0, 2509.5883, 3424.777, 3555.9091, 3304.494, 2868.1892];
  r.candidates.forEach((c, i) => close(c.expectedRevenue, hand[i], 1e-3, `${c.rate}%`));
  r.candidates.forEach((c) => c.rate > 0 && close(c.expectedSold, 1 - Math.exp(-c.demandMean), 1e-12));
  assert.equal(r.best.rate, 30);
  assert.equal(r.candidates[0].expectedRevenue, 0, '할인하지 않으면 추가 매출 0');
});

test('할인 후보 평가: 재고가 많을수록 높은 할인율을 고른다 (재고량 반영)', () => {
  const pick = (s) => evaluateDiscountCandidates(sandwichInput(s)).best;
  assert.equal(pick(1).rate, 30);
  // S = 3: 30% 7,120.20 < 40% 7,512.50 > 50% 7,137.14
  assert.equal(pick(3).rate, 40);
  close(pick(3).expectedRevenue, 7512.4958, 1e-3);
  // S = 20: 사실상 재고 제약이 없어 기대 매출 ≈ 가격 × 평균 수요 = 6000(1 − δ)·5δ/80 → 50%에서 최대(9,375원)
  assert.equal(pick(20).rate, 50);
  close(pick(20).expectedRevenue, 9375, 1e-6);
});

test('할인 후보 평가: 상품별 판매가와 평균 잠재 고객 수를 반영한다 (조각 케이크 손 계산)', () => {
  // 케이크 7,000원, λ = 3, 재고 2개: 30% 4,828.76 < 40% 5,119.99 > 50% 4,920.12
  const r = evaluateDiscountCandidates({ ...sandwichInput(2), meanCustomers: 3, priceOf: (rate) => discountedPrice(7000, rate) });
  assert.equal(r.best.rate, 40);
  close(r.best.expectedRevenue, 5119.9866, 1e-3);
  close(r.best.expectedSold, 1.219044, 1e-6);
});

test('할인 후보 평가: 재고가 없거나 기대 매출이 양수인 후보가 없으면 할인하지 않는다', () => {
  const none = evaluateDiscountCandidates(sandwichInput(0));
  assert.equal(none.best.rate, 0);
  assert.ok(none.candidates.every((c) => c.expectedRevenue === 0));
  const noCustomers = evaluateDiscountCandidates(sandwichInput(5, { meanCustomers: 0 }));
  assert.equal(noCustomers.best.rate, 0);
  const free = evaluateDiscountCandidates(sandwichInput(5, { priceOf: () => 0 }));
  assert.equal(free.best.rate, 0, '할인 가격이 0원이면 기대 매출 0');
});

test('할인 후보 평가: 기대 매출이 같으면(차이 10⁻⁶원 이하) 할인하지 않는 쪽·낮은 할인율을 고른다', () => {
  // 가격을 기대 판매량에 반비례하게 두어 모든 양의 후보가 같은 기대 매출 1,000원이 되게 한다
  const input = sandwichInput(1);
  const equal = { ...input, priceOf: (rate) => 1000 / (1 - Math.exp(-(5 * rate) / 80)) };
  assert.equal(evaluateDiscountCandidates(equal).best.rate, 10);
  const nearly = { ...input, priceOf: (rate) => (rate === 50 ? 1000 + DISCOUNT_SCORE_TOLERANCE / 2 : 1000) / (1 - Math.exp(-(5 * rate) / 80)) };
  assert.equal(evaluateDiscountCandidates(nearly).best.rate, 10, '허용 오차 안의 차이는 동점');
  const clearly = { ...input, priceOf: (rate) => (rate === 50 ? 1000.01 : 1000) / (1 - Math.exp(-(5 * rate) / 80)) };
  assert.equal(evaluateDiscountCandidates(clearly).best.rate, 50);
  // 후보 순서가 섞여 들어와도 낮은 할인율부터 본다
  assert.equal(evaluateDiscountCandidates({ ...equal, rateOptions: [50, 30, 0, 10, 40, 20] }).best.rate, 10);
});

test('할인 후보 평가: 무작위 사례에서 독립 참조 계산(포아송 pmf 직접 합)과 같은 기대 매출·선택', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 300; i++) {
    const stock = Math.floor(rand() * 25);
    const lambda = rand() * 12;
    const price = 100 * (5 + Math.floor(rand() * 80));
    const r = evaluateDiscountCandidates({ ...sandwichInput(stock), meanCustomers: lambda, priceOf: (rate) => discountedPrice(price, rate) });
    let bestRate = 0;
    let bestValue = 0;
    for (const rate of DISCOUNT_RATE_OPTIONS) {
      const value = rate === 0 ? 0 : discountedPrice(price, rate) * refExpectedSales(stock, (lambda * rate) / 80);
      const c = r.candidates.find((x) => x.rate === rate);
      close(c.expectedRevenue, value, 1e-6, `case ${i} ${rate}%`);
      if (value > bestValue + 1e-6) [bestRate, bestValue] = [rate, value];
    }
    assert.equal(r.best.rate, bestRate, `case ${i}`);
  }
});

// ── 에이전트의 decideDiscounts ────────────────────────────

test('에이전트 할인 결정: 상품마다 만료 재고와 판매가로 할인율을 고르고, 모든 상품에 이유를 쓴다', () => {
  const agent = createAdaptiveAgent().create();
  const ctx = discountContext({ expiring: { sandwich: 1, cake: 2, cookie: 20 } });
  assert.deepEqual(Object.keys(ctx).sort(), [...DISCOUNT_CONTEXT_KEYS].sort(), '엔진 context와 같은 항목');
  const result = agent.decideDiscounts(ctx);
  const valid = validateDiscountDecision(result, { expiring: ctx.expiringStock });
  assert.equal(valid.discounts.sandwich.rate, 30);
  assert.equal(valid.discounts.cake.rate, 40);
  assert.equal(valid.discounts.cookie.rate, 50, '쿠키 20개: 재고 제약이 거의 없어 50%');
  assert.equal(valid.discounts.bagel.rate, 0);
  assert.equal(valid.discounts.pudding.rate, 0);
  assert.match(valid.discounts.bagel.reason, /오늘 만료 재고 0개라 할인하지 않음/);
  assert.match(valid.discounts.sandwich.reason, /오늘 만료 재고 1개\(정가 6,000원\)/);
  assert.match(valid.discounts.sandwich.reason, /10% 2,510원·20% 3,425원·30% 3,556원·40% 3,304원·50% 2,868원 → 30%\(4,200원, 기대 판매 0\.85개, 기대 매출 3,556원\)/);
  assert.match(valid.discounts.sandwich.reason, /매몰 비용/);
  for (const id of PRODUCT_IDS) assert.ok(valid.discounts[id].reason.length <= MAX_REASON_LENGTH);
  // 결정 시점의 후보 평가 기록 (실제 판매 결과는 엔진 기록에 있다)
  const t = agent.getDiscountTrace();
  assert.equal(t.length, 1);
  assert.equal(t[0].day, 5);
  assert.equal(t[0].products.sandwich.rate, 30);
  assert.equal(t[0].products.sandwich.candidates.length, 6);
  close(t[0].products.sandwich.candidates[3].expectedRevenue, 3555.9091, 1e-3);
  assert.ok(Object.isFrozen(t) && Object.isFrozen(t[0].products.sandwich.candidates[0]));
});

test('에이전트 할인 결정: 매입가는 결정에 쓰지 않는다(이미 산 재고의 비용은 매몰 비용)', () => {
  const pricey = PRODUCTS.map((p) => ({ ...p, unitCost: p.unitPrice - 1 }));
  const cheap = PRODUCTS.map((p) => ({ ...p, unitCost: 1 }));
  const expiring = { sandwich: 1, bagel: 3, cake: 2, pudding: 7, cookie: 20 };
  const a = createAdaptiveAgent().create().decideDiscounts(discountContext({ expiring, products: pricey }));
  const b = createAdaptiveAgent().create().decideDiscounts(discountContext({ expiring, products: cheap }));
  assert.deepEqual(a, b);
  // 할인 가격(샌드위치 30% 4,200원)이 매입가(3,000원)보다 높든 낮든, 50% 3,000원도 후보로 같은 기준으로 비교한다
  const c = createAdaptiveAgent().create().decideDiscounts(discountContext({ expiring: { sandwich: 20 } }));
  assert.equal(c.discounts.sandwich.rate, 50, '할인 가격 3,000원 = 매입가여도 폐기보다 낫다');
});

test('에이전트 할인 결정: 공개 가정이 할인 고객 0명이면 할인하지 않고 이유를 쓴다', () => {
  const model = { ...DISCOUNT_CUSTOMER_MODEL, meanCustomers: { ...zeros() } };
  const r = createAdaptiveAgent().create().decideDiscounts(discountContext({ expiring: { sandwich: 4 }, customerModel: model }));
  assert.equal(r.discounts.sandwich.rate, 0);
  assert.match(r.discounts.sandwich.reason, /기대 매출이 0원보다 큰 할인율이 없어 할인하지 않음\(남은 재고는 폐기\)/);
});

test('에이전트 할인 결정: 결정론적이고, 발주 학습 상태를 바꾸지 않는다', () => {
  const ctx = discountContext({ expiring: { sandwich: 3, bagel: 2 } });
  const a = createAdaptiveAgent().create();
  const b = createAdaptiveAgent().create();
  assert.deepEqual(a.decideDiscounts(ctx), b.decideDiscounts(ctx));
  assert.equal(a.getLearningSnapshot(), null, '할인 결정은 학습기를 만들거나 바꾸지 않는다');
  assert.deepEqual(a.getTrace(), [], '발주 기록도 그대로');
});

// ── 할인 결정 결과 검증 ──────────────────────────────────

const validResult = () => ({ discounts: Object.fromEntries(PRODUCT_IDS.map((id) => [id, { rate: 0, reason: '테스트' }])) });
const withEntry = (id, entry) => {
  const r = validResult();
  r.discounts[id] = entry;
  return r;
};

test('할인 결정 검증: 올바른 결과는 복사해 고정하고, 원래 객체가 바뀌어도 기록은 그대로다', () => {
  const raw = withEntry('sandwich', { rate: 30, reason: '마감 할인' });
  const v = validateDiscountDecision(raw, { expiring: { ...zeros(), sandwich: 2 } }, { strategyId: 's', day: 3 });
  raw.discounts.sandwich.rate = 50;
  assert.equal(v.discounts.sandwich.rate, 30);
  assert.ok(Object.isFrozen(v) && Object.isFrozen(v.discounts.sandwich));
});

for (const [label, result, pattern] of [
  ['Promise', Promise.resolve(validResult()), /동기 함수/],
  ['then 함수가 있는 객체', { then() {} }, /동기 함수/],
  ['null', null, /{ discounts } 객체/],
  ['배열', [], /{ discounts } 객체/],
  ['추가 항목', { ...validResult(), orders: {} }, /지원하지 않는 할인 결과 항목.*orders/],
  ['discounts 없음', {}, /discounts는/],
  ['알 수 없는 상품', { discounts: { ...validResult().discounts, coffee: { rate: 0, reason: 'x' } } }, /알 수 없는 상품 ID.*coffee/],
  ['상품 누락', { discounts: { sandwich: { rate: 0, reason: 'x' } } }, /빠진 상품/],
  ['허용되지 않은 할인율 15', withEntry('sandwich', { rate: 15, reason: 'x' }), /할인율은 0, 10, 20, 30, 40, 50 중 하나/],
  ['음수 할인율', withEntry('sandwich', { rate: -10, reason: 'x' }), /할인율은/],
  ['NaN', withEntry('sandwich', { rate: NaN, reason: 'x' }), /할인율은/],
  ['Infinity', withEntry('sandwich', { rate: Infinity, reason: 'x' }), /할인율은/],
  ['문자열 할인율', withEntry('sandwich', { rate: '30', reason: 'x' }), /할인율은/],
  ['소수 할인율', withEntry('sandwich', { rate: 0.3, reason: 'x' }), /할인율은/],
  ['이유 누락', withEntry('sandwich', { rate: 0 }), /할인 이유/],
  ['빈 이유', withEntry('sandwich', { rate: 0, reason: '  ' }), /할인 이유/],
  ['긴 이유', withEntry('sandwich', { rate: 0, reason: 'x'.repeat(MAX_REASON_LENGTH + 1) }), /300자 이하/],
  ['항목 추가', withEntry('sandwich', { rate: 0, reason: 'x', quantity: 3 }), /지원하지 않는 할인 항목.*quantity/],
  ['만료 재고 없는 상품 할인', withEntry('bagel', { rate: 10, reason: 'x' }), /bagel: 당일 만료 예정 재고가 없어/],
]) {
  test(`할인 결정 검증: 잘못된 결과를 거부한다 — ${label}`, () => {
    assert.throws(
      () => validateDiscountDecision(result, { expiring: { ...zeros(), sandwich: 2 } }, { strategyId: 'bad', day: 4 }),
      (e) => e instanceof StrategyDecisionError && pattern.test(e.message) && /전략 bad, 4일차/.test(e.message),
    );
  });
}
