/**
 * 할인 고객 수요 생성기 (비공개: 시뮬레이터와 평가 시스템 전용)
 *
 * 공개 가정(src/config/discount.js)에 따라 날짜·상품마다 마감 시간대 잠재 고객을 미리 만든다.
 *   잠재 고객 수 N ~ 포아송(λ_p), 고객마다 구매에 필요한 최소 할인율 r ~ 1 ~ 80% 정수 균등분포
 * 할인율 δ의 할인 수요 = r ≤ δ인 고객 수(countDiscountDemand). 같은 고객으로 모든 할인율의 수요를 정하므로
 * 할인율이 커지면 수요가 줄지 않으면서(단조성), 날짜마다 고객 수와 r이 달라 확률적으로 변한다.
 *
 * 난수: 날짜마다 전용 스트림 deriveRng(seed, 'discountCustomers:<day>')를 쓴다.
 * - 기존 날씨·단체 주문·매장 수요 스트림과 독립이라 기존 시나리오 값이 바뀌지 않는다.
 * - 날짜별로 독립된 스트림이라 운영 기간(30·60·90일)과 관계없이 같은 날짜의 할인 고객이 같다.
 * - 전략의 할인 결정과 무관하게 시나리오를 만들 때 한 번에 생성한다(결정이 난수 흐름을 바꿀 수 없다).
 * 한 날짜 안에서는 상품 순서(PRODUCT_IDS)대로 고객 수 난수 1개(포아송 역변환), 고객마다 r 난수 1개를 쓴다.
 *
 * ⚠️ 발주 전략과 에이전트는 이 모듈을 import하면 안 된다(실제 고객별 r과 실현 수요는 비공개).
 */
import { PRODUCT_IDS } from '../config/products.js';
import { DISCOUNT_CUSTOMER_MODEL } from '../config/discount.js';
import { deriveRng } from './random.js';

/** 포아송 역변환에서 쓰는 고객 수 상한 (λ ≤ 20 정도에서는 도달하지 않는다) */
const MAX_CUSTOMERS = 1_000;

/**
 * 균등 난수 u 하나로 포아송(λ) 표본을 만든다(역변환: P(N ≤ n) > u인 가장 작은 n).
 * @param {number} lambda
 * @param {number} u [0, 1)
 */
export function poissonInverse(lambda, u) {
  if (!(Number.isFinite(lambda) && lambda >= 0)) throw new RangeError(`포아송 평균 오류: ${lambda}`);
  let p = Math.exp(-lambda);
  let cdf = p;
  let n = 0;
  while (u >= cdf && n < MAX_CUSTOMERS) {
    n += 1;
    p *= lambda / n;
    cdf += p;
  }
  return n;
}

/**
 * 하루치 할인 잠재 고객: 상품별 "필요한 최소 할인율(%)" 목록(오름차순 정수)
 * @param {string | number} seed
 * @param {number} day
 * @param {typeof DISCOUNT_CUSTOMER_MODEL} [model]
 */
export function generateDiscountCustomersForDay(seed, day, model = DISCOUNT_CUSTOMER_MODEL) {
  const rng = deriveRng(seed, `discountCustomers:${day}`);
  const requiredDiscounts = {};
  for (const id of PRODUCT_IDS) {
    const n = poissonInverse(model.meanCustomers[id], rng.next());
    const list = [];
    for (let i = 0; i < n; i++) list.push(1 + Math.floor(rng.next() * model.maxRequiredDiscount));
    requiredDiscounts[id] = Object.freeze(list.sort((a, b) => a - b));
  }
  return Object.freeze({ day, requiredDiscounts: Object.freeze(requiredDiscounts) });
}

/**
 * 운영 기간 전체의 할인 잠재 고객(시나리오의 비공개 항목 discountDemand)
 * @param {string | number} seed
 * @param {number} durationDays
 */
export function generateDiscountDemand(seed, durationDays) {
  const days = [];
  for (let day = 0; day < durationDays; day++) days.push(generateDiscountCustomersForDay(seed, day));
  return Object.freeze({ days: Object.freeze(days) });
}
