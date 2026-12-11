import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PRODUCT_IDS } from '../src/config/products.js';
import { DISCOUNT_CUSTOMER_MODEL, DISCOUNT_RATE_OPTIONS, discountedPrice, purchaseProbability } from '../src/config/discount.js';
import { generateScenario } from '../src/sim/scenario.js';
import { generateDiscountCustomersForDay, generateDiscountDemand, poissonInverse } from '../src/sim/discountDemand.js';
import { countDiscountDemand } from '../src/sim/engine.js';

const RATES = DISCOUNT_RATE_OPTIONS;

test('할인 잠재 고객: 같은 시드는 같은 고객을 만들고, 다른 시드는 다른 고객을 만든다', () => {
  const a = generateScenario({ seed: 'dd-1', durationDays: 30 }).discountDemand;
  const b = generateScenario({ seed: 'dd-1', durationDays: 30 }).discountDemand;
  const c = generateScenario({ seed: 'dd-2', durationDays: 30 }).discountDemand;
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.days[0].requiredDiscounts.sandwich), '변경할 수 없다');
  assert.deepEqual(a, generateDiscountDemand('dd-1', 30));
});

test('할인 잠재 고객: 필요한 최소 할인율은 1~80 정수이고, 할인율별 수요는 할인율이 커질수록 줄지 않는다', () => {
  let checked = 0;
  for (let i = 0; i < 20; i++) {
    const { discountDemand } = generateScenario({ seed: `mono-${i}`, durationDays: 90 });
    for (const day of discountDemand.days) {
      for (const id of PRODUCT_IDS) {
        const list = day.requiredDiscounts[id];
        assert.ok(list.every((r) => Number.isInteger(r) && r >= 1 && r <= DISCOUNT_CUSTOMER_MODEL.maxRequiredDiscount));
        const demand = RATES.map((rate) => countDiscountDemand(list, rate));
        assert.equal(demand[0], 0, '할인하지 않으면 할인 고객 판매도 없다');
        for (let k = 1; k < demand.length; k++) assert.ok(demand[k] >= demand[k - 1], `${id} ${RATES[k]}%`);
        assert.ok(demand[demand.length - 1] <= list.length, '50%에서도 사지 않는 고객이 있을 수 있다');
        checked += 1;
      }
    }
  }
  assert.equal(checked, 20 * 90 * 5);
});

test('할인 잠재 고객: 할인 고객이 없는 날, 최대 할인율에서도 일부만 사는 날이 생긴다', () => {
  const { discountDemand } = generateScenario({ seed: 'dev-1', durationDays: 90 });
  const all = discountDemand.days.flatMap((d) => PRODUCT_IDS.map((id) => d.requiredDiscounts[id]));
  assert.ok(all.some((list) => list.length === 0), '잠재 고객 0명');
  assert.ok(all.some((list) => list.length > 0 && countDiscountDemand(list, 50) < list.length), '50%에서도 안 사는 고객');
  // 포아송 역변환: u < e^(−λ)이면 0명
  assert.equal(poissonInverse(3, 0), 0);
  assert.equal(poissonInverse(3, Math.exp(-3) - 1e-12), 0);
  assert.equal(poissonInverse(3, Math.exp(-3) + 1e-12), 1);
  assert.equal(poissonInverse(0, 0.999999), 0, '평균 0이면 항상 0명');
  assert.throws(() => poissonInverse(-1, 0.5), RangeError);
});

test('할인 잠재 고객: 생성 분포가 공개 가정(포아송 평균 λ, 필요 할인율 1~80 균등)과 맞다 (표본 검사)', () => {
  const counts = Object.fromEntries(PRODUCT_IDS.map((id) => [id, { n: 0, sum: 0, d30: 0 }]));
  let thresholds = 0;
  let thresholdSum = 0;
  for (let i = 0; i < 40; i++) {
    for (const day of generateDiscountDemand(`dist-${i}`, 90).days) {
      for (const id of PRODUCT_IDS) {
        const list = day.requiredDiscounts[id];
        counts[id].n += 1;
        counts[id].sum += list.length;
        counts[id].d30 += countDiscountDemand(list, 30);
        thresholds += list.length;
        thresholdSum += list.reduce((s, r) => s + r, 0);
      }
    }
  }
  for (const id of PRODUCT_IDS) {
    const lambda = DISCOUNT_CUSTOMER_MODEL.meanCustomers[id];
    const n = counts[id].n; // 3600개 표본: 표준오차 √(λ/n) ≤ 0.04
    assert.ok(Math.abs(counts[id].sum / n - lambda) < 0.2, `${id} 평균 고객 수 ${counts[id].sum / n}`);
    // 솎아내기: D(30%) ~ 포아송(λ × 30/80)
    assert.ok(Math.abs(counts[id].d30 / n - (lambda * 30) / 80) < 0.12, `${id} 30% 평균 수요`);
  }
  assert.ok(Math.abs(thresholdSum / thresholds - 40.5) < 0.6, '필요 할인율 평균 (1+80)/2');
  assert.equal(purchaseProbability(30), 30 / 80);
  assert.equal(purchaseProbability(0), 0);
  assert.equal(purchaseProbability(100), 1);
});

test('할인 잠재 고객: 같은 시드의 30·60·90일 시나리오에서 공통 기간의 할인 고객이 같고, 날짜마다 독립 스트림이다', () => {
  const s30 = generateScenario({ seed: 'span', durationDays: 30 }).discountDemand.days;
  const s60 = generateScenario({ seed: 'span', durationDays: 60 }).discountDemand.days;
  const s90 = generateScenario({ seed: 'span', durationDays: 90 }).discountDemand.days;
  assert.deepEqual(s30, s60.slice(0, 30));
  assert.deepEqual(s60, s90.slice(0, 60));
  // 하루치를 따로 만들어도 같다(이전 날짜의 난수 소비와 무관)
  assert.deepEqual(generateDiscountCustomersForDay('span', 45), s90[45]);
});

test('할인 잠재 고객: 기존 날씨·단체 주문·매장 수요는 할인 기능 추가 전과 같다 (회귀 값)', () => {
  // 할인 기능 추가 전 커밋(c854acb)의 generateScenario로 계산한 기존 항목(config, days, groupOrders)의 해시
  const h = createHash('sha256');
  for (const seed of ['dev-1', 'dev-2', 'fixed-check']) {
    for (const durationDays of [30, 60, 90]) {
      const { config, days, groupOrders } = generateScenario({ seed, durationDays });
      h.update(JSON.stringify({ config, days, groupOrders }));
    }
  }
  assert.equal(h.digest('hex'), 'ac7da717a2f079d694b0e39e6275f027044fbcaea93f5ef19aa74b13493be9e7');
  assert.deepEqual(Object.keys(generateScenario({ seed: 'k', durationDays: 30 })), ['seed', 'config', 'days', 'groupOrders', 'discountDemand']);
});

test('할인 가격: floor(정상 판매가 × (100 − 할인율) / 100), 허용 할인율만', () => {
  assert.equal(discountedPrice(6000, 30), 4200);
  assert.equal(discountedPrice(2800, 30), 1960);
  assert.equal(discountedPrice(1999, 10), 1799, '1799.1 → 버림');
  assert.equal(discountedPrice(1999, 50), 999, '999.5 → 버림');
  assert.equal(discountedPrice(4000, 0), 4000);
  for (const bad of [15, -10, 60, NaN, '10']) assert.throws(() => discountedPrice(6000, bad), RangeError);
  assert.throws(() => discountedPrice(-1, 10), RangeError);
  assert.throws(() => discountedPrice(10.5, 10), RangeError);
  assert.deepEqual([...DISCOUNT_RATE_OPTIONS], [0, 10, 20, 30, 40, 50]);
});

test('countDiscountDemand: 필요한 최소 할인율 ≤ 할인율인 고객 수 (손 계산)', () => {
  const list = [5, 15, 25, 25, 60];
  assert.deepEqual(RATES.map((r) => countDiscountDemand(list, r)), [0, 1, 2, 4, 4, 4]);
  assert.equal(countDiscountDemand([], 50), 0);
  // 경계: 필요 할인율이 할인율과 같으면 산다(r ≤ δ)
  assert.deepEqual(RATES.map((r) => countDiscountDemand([10, 20, 30, 40, 50, 80], r)), [0, 1, 2, 3, 4, 5]);
  assert.equal(countDiscountDemand([1], 0), 0, '할인율 0이면 1%만 필요한 고객도 할인 구매가 아니다');
});
