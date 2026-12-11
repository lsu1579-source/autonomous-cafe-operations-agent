/**
 * 마감 할인 공개 설정 (전략·에이전트가 사용할 수 있는 공개 정보)
 *
 * ■ 할인율 후보 (정수 %)
 *   0, 10, 20, 30, 40, 50. 0은 "마감 할인 행사를 하지 않는다"는 뜻이다(정가 마감 판매가 아니다). 0이면 할인 고객 판매도 없다.
 *
 * ■ 할인 가격 = floor(정상 판매가 × (100 − 할인율) / 100)  (원 미만 버림)
 *   버림이므로 실제 할인 폭이 선택한 할인율보다 작아지지 않는다. 현재 상품 가격은 모두 100원 단위라 10% 단위 할인에서
 *   버림이 생기지 않는다(예: 2,800원 × 0.7 = 1,960원).
 *
 * ■ 할인 고객 수요 가정 (실제 카페 고객 데이터가 아닌 시뮬레이션용 가정)
 *   할인 고객은 일반 매장 고객과 다른, 마감 시간대에 들르는 잠재 고객 집단이다. 일반 고객의 미충족 수요를 옮겨 오지 않는다.
 *   - 날짜·상품마다 잠재 고객 수 N ~ 포아송(평균 λ_p). N = 0인 날(할인 고객이 없는 날)도 있다.
 *   - 잠재 고객 i마다 "구매에 필요한 최소 할인율" r_i를 정해 두고, 할인율 δ ≥ r_i이면 1개를 산다.
 *     r_i는 1 ~ 80% 정수 균등분포: P(r ≤ δ) = δ / 80 (0 ≤ δ ≤ 80).
 *   - 할인율 δ에서의 할인 수요 D(δ) = #{i : r_i ≤ δ}. 같은 고객 집단으로 모든 할인율의 수요를 정하므로
 *     δ가 커지면 수요는 줄지 않는다(20%에서 사는 고객은 30%에서도 산다). r_i > 50%인 고객은 최대 할인(50%)에서도 사지 않는다.
 *   - 포아송 분포의 솎아내기 성질로 D(δ) ~ 포아송(λ_p · δ / 80)이다. 에이전트는 이 공개 분포를 쓸 수 있지만,
 *     날짜별로 실제로 생성된 고객 수와 r_i(비공개 시나리오 데이터)는 볼 수 없다.
 *   - 상품별 평균 잠재 고객 수 λ_p (가정): 마감 무렵(저녁) 매장 앞을 지나며 할인 진열대를 볼 학생 중 그 상품에 관심이 있는 사람 수.
 *       샌드위치 5: 저녁 식사 대용으로 가장 관심이 많다고 가정
 *       쿠키 5: 저가 간식이라 충동 구매가 많다고 가정
 *       베이글 4: 다음 날 아침 식사용으로 사 가는 고객을 가정, 샌드위치보다 조금 적다
 *       조각 케이크 3, 푸딩 3: 디저트라 마감 시간대 관심이 적다고 가정
 *     요일·날씨·시험기간에 따라 바꾸지 않았다(단순화). 필요한 최소 할인율 분포는 모든 상품이 같다고 가정했다
 *     (할인율은 가격 대비 비율이라 상품 가격 차이가 어느 정도 반영된다고 보았다).
 *
 * ■ 모형 범위 밖 (할인 효과를 현실보다 유리하게 만들 수 있다)
 *   정가 고객이 할인을 기다렸다가 사는 행동(정가 판매 잠식), 상품 간 대체 구매, 할인에 따른 브랜드 가치 하락,
 *   할인 운영의 추가 비용(인력·포장·진열)은 넣지 않았다.
 */
import { PRODUCT_IDS } from './products.js';

/** 할인율 후보(%). 0 = 할인하지 않음 */
export const DISCOUNT_RATE_OPTIONS = Object.freeze([0, 10, 20, 30, 40, 50]);

/** 할인 고객 수요 공개 가정 */
export const DISCOUNT_CUSTOMER_MODEL = Object.freeze({
  /** 상품별 마감 시간대 평균 잠재 고객 수 λ_p */
  meanCustomers: Object.freeze({ sandwich: 5, bagel: 4, cake: 3, pudding: 3, cookie: 5 }),
  /** 구매에 필요한 최소 할인율 r의 범위: 1 ~ maxRequiredDiscount(%) 정수 균등분포 */
  maxRequiredDiscount: 80,
});

if (PRODUCT_IDS.some((id) => !(DISCOUNT_CUSTOMER_MODEL.meanCustomers[id] >= 0))) {
  throw new Error('모든 상품의 평균 할인 잠재 고객 수가 필요합니다.');
}

/**
 * 할인 가격(원): floor(정상 판매가 × (100 − 할인율) / 100)
 * @param {number} unitPrice 정상 판매가(원, 0 이상 정수)
 * @param {number} rate 할인율(%, DISCOUNT_RATE_OPTIONS 중 하나)
 */
export function discountedPrice(unitPrice, rate) {
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) throw new RangeError(`정상 판매가 오류: ${String(unitPrice)}`);
  if (!DISCOUNT_RATE_OPTIONS.includes(rate)) throw new RangeError(`허용되지 않은 할인율: ${String(rate)}`);
  return Math.floor((unitPrice * (100 - rate)) / 100);
}

/**
 * 공개 가정에서 할인율 rate(%)일 때 잠재 고객 한 명이 살 확률 P(r ≤ rate)
 * @param {number} rate
 * @param {{ maxRequiredDiscount: number }} [model]
 */
export function purchaseProbability(rate, model = DISCOUNT_CUSTOMER_MODEL) {
  return Math.min(1, Math.max(0, rate) / model.maxRequiredDiscount);
}
