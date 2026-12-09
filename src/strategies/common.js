/**
 * 기존 발주 전략 3종의 공통 도구
 *
 * 세 전략(고정 발주, 목표 재고 보충, 이동평균 발주)이 똑같이 쓰는 작은 계산만 둔다.
 * 전략마다 다른 부분(기본 발주량·목표 재고를 정하는 방법)은 각 전략 파일에 그대로 드러나게 한다.
 *
 * 이 모듈과 전략 파일은 운영 엔진이 넘기는 공개 context와 공개 모듈(상품 설정, 결정 검증 상수)만 쓴다.
 * 비공개 모듈(수요 모델, 시나리오, 시드, 난수)은 import하지 않는다(tests/informationAccess.test.js가 검사).
 * 모듈 전역에는 바뀌는 상태를 두지 않는다. 상수와 함수만 있다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { MAX_ORDER_QUANTITY } from '../sim/decision.js';

/**
 * 기본 발주 계수(안전재고 배율). 세 전략 공통 초기 설계 가정이며, 수요 모델에서 계산한 최적값이 아니다.
 * 반복 실험 단계에서 전략별로 다시 검토할 수 있도록 전략 생성 함수의 파라미터로 바꿀 수 있다.
 */
export const DEFAULT_ORDER_FACTOR = 1.15;
/** 발주 계수 허용 범위: 0.001 이상 3 이하, 소수점 셋째 자리까지 */
export const MIN_ORDER_FACTOR = 0.001;
export const MAX_ORDER_FACTOR = 3;
/** 발주 계수의 단위: 1/1000. 계수 1.15는 1150단위로 바꿔 정수로 계산한다. */
export const ORDER_FACTOR_SCALE = 1000;

/**
 * 전략 생성 옵션을 검사한다. 알 수 없는 옵션 이름(오타 포함)은 거부한다.
 * @param {unknown} options
 * @param {string[]} allowed
 * @param {string} label 오류 메시지용 이름
 */
export function assertOptions(options, allowed, label) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${label}: 설정은 객체여야 합니다.`);
  }
  const unknown = Object.keys(options).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new TypeError(`${label}: 지원하지 않는 설정입니다: ${unknown.join(', ')}`);
}

/**
 * 발주 계수를 검사하고 1/1000 단위 정수로 바꾼다.
 * 허용: 0.001 이상 3 이하, 소수점 셋째 자리까지인 수 (예: 1, 1.15, 1.125).
 * JavaScript의 1.15는 정확히 1.15가 아니라 가장 가까운 2진 부동소수점 수이므로,
 * "정수 k에 대해 k / 1000과 같은 수"인지로 판단한다. 1.15 = 1150 / 1000은 허용하고
 * 1.000000000001이나 1.0005처럼 넷째 자리 이하가 있는 수는 거부한다.
 * @returns {number} 계수 × 1000 (1 ~ 3000의 정수)
 */
export function orderFactorUnits(value, label) {
  const units = typeof value === 'number' && Number.isFinite(value) ? Math.round(value * ORDER_FACTOR_SCALE) : NaN;
  if (
    !(units >= MIN_ORDER_FACTOR * ORDER_FACTOR_SCALE && units <= MAX_ORDER_FACTOR * ORDER_FACTOR_SCALE) ||
    units / ORDER_FACTOR_SCALE !== value
  ) {
    throw new RangeError(
      `${label}: 발주 계수는 ${MIN_ORDER_FACTOR} 이상 ${MAX_ORDER_FACTOR} 이하, 소수점 셋째 자리까지의 수여야 합니다: ${String(value)}`,
    );
  }
  return units;
}

/**
 * 정수 나눗셈의 올림: ceil(numerator / denominator). 나머지 연산만 쓰므로 부동소수점 오차가 없다.
 * 발주 공식 ceil(수량 × 계수)는 ceilDiv(수량 × 계수단위, 1000)으로,
 * 이동평균 공식 ceil(합계 / 기간 × 계수)는 ceilDiv(합계 × 계수단위, 기간 × 1000)으로 정확히 계산한다.
 * @param {number} numerator 0 이상 안전한 정수
 * @param {number} denominator 1 이상 안전한 정수
 */
export function ceilDiv(numerator, denominator) {
  const remainder = numerator % denominator;
  return (numerator - remainder) / denominator + (remainder > 0 ? 1 : 0);
}

/**
 * 다음 날(context.arrivalDay) 납품할, 결정 시점까지 접수된 단체 주문 수량(상품별).
 * observation.knownGroupOrders에는 이미 처리한 당일 납품 주문과 그 이후 날짜 주문도 있으므로
 * dueDay === arrivalDay인 주문만 더한다.
 * @returns {Record<string, number>}
 */
export function nextDayGroupOrders(context) {
  const sums = Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
  for (const order of context.observation.knownGroupOrders) {
    if (order.dueDay === context.arrivalDay) sums[order.productId] += order.quantity;
  }
  return sums;
}

/**
 * 다음 날(arrivalDay) 판매할 수 있는 현재 재고(상품별): 입고일 ≤ arrivalDay ≤ 만료일인 묶음의 잔여 수량.
 * 만료일이 arrivalDay보다 이른 묶음은 보유 수량으로 세지 않는다.
 * @returns {Record<string, number>}
 */
export function sellableOnArrivalDay(context) {
  const day = context.arrivalDay;
  const sums = Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
  for (const lot of context.inventory.lots) {
    if (lot.receivedDay <= day && day <= lot.expiryDay) sums[lot.productId] += lot.quantity;
  }
  return sums;
}

/**
 * 계산한 발주량을 엔진 상한(MAX_ORDER_QUANTITY) 안의 0 이상 정수로 만든다.
 * @returns {{ quantity: number, required: number, capped: boolean }}
 *   required = 상한 적용 전 발주량(0 이상), quantity = 최종 발주량
 */
export function limitOrder(quantity) {
  const required = Math.max(0, quantity);
  const capped = required > MAX_ORDER_QUANTITY;
  return { quantity: capped ? MAX_ORDER_QUANTITY : required, required, capped };
}

/** 이유 문자열용 숫자 표기: 정수는 그대로, 아니면 소수 둘째 자리까지 */
export function formatNumber(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** 이유 문자열용 상품 이름 (context.products에서 찾는다) */
export function productName(context, id) {
  const product = context.products.find((p) => p.id === id);
  return product ? product.name : id;
}

/**
 * 상한 적용 문구. 상한 적용 전 수량과 최종 발주량을 등식으로 잇지 않고 단계로 구분한다.
 * 예: "... = 1056개" + " → 발주 상한 1000개 적용 → 최종 발주 1000개"
 */
export const capNote = ({ quantity, capped }) =>
  capped ? ` → 발주 상한 ${MAX_ORDER_QUANTITY}개 적용 → 최종 발주 ${quantity}개` : '';
