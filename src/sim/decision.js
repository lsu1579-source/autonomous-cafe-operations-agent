/**
 * 발주 전략 공통 인터페이스와 의사결정 결과 검증 (공개 모듈)
 *
 * 고정 발주, 목표 재고 보충, 이동평균 발주, 적응형 에이전트는 모두 같은 "전략 정의"로 운영 엔진에 들어간다.
 *
 *   전략 정의 = {
 *     id: 'fixed-order',            // 영문 소문자로 시작, 영문 소문자·숫자·하이픈
 *     name: '고정 발주',             // 화면 표시용
 *     create() { return 인스턴스 },  // 시뮬레이션 1회마다 새 인스턴스를 만든다
 *   }
 *   인스턴스 = {
 *     decideOrders(context) → 의사결정 결과   // 동기 함수 (create도 동기 함수)
 *     decideDiscounts?(context) → 할인 결정 결과  // 선택: 마감 할인 (아래 "마감 할인 결정"). 없으면 할인하지 않는다
 *   }
 *   의사결정 결과 = {
 *     orders: {
 *       [모든 상품 ID]: {
 *         quantity: 0 이상 MAX_ORDER_QUANTITY 이하의 정수,   // 0도 하나의 결정이다
 *         reason: '비어 있지 않은 문자열 (MAX_REASON_LENGTH자 이하)',
 *         forecast?: 0 이상의 유한한 수 또는 null      // 선택: 다음 날(arrivalDay) 정가 총수요 예측 (아래 참고)
 *       }
 *     }
 *   }
 *
 * - 학습 상태는 인스턴스 안에만 둔다. 운영 엔진은 시뮬레이션마다 create()를 새로 부르고,
 *   이미 한 시뮬레이션에서 쓴 인스턴스를 다시 받으면 오류를 낸다. 그래서 서로 다른 시뮬레이션이
 *   인스턴스(와 그 학습 상태)를 공유하지 않는다.
 * - 모든 상품에 대해 수량과 이유를 반드시 돌려준다. 그래서 모든 발주 결정에 이유가 기록된다.
 * - 잘못된 결과는 고치거나 무시하지 않고 StrategyDecisionError로 시뮬레이션을 멈춘다.
 * - create와 decideOrders는 동기 함수다. Promise를 돌려주면(async 함수 포함) 거부한다.
 *
 * forecast(수요 예측)의 의미
 * - 발주 결정 시점에 예측한 "다음 날(context.arrivalDay)"의 상품별 정가 총수요
 *   = 예상 매장 수요 + 그 시점에 이미 접수된, 납품일이 arrivalDay인 단체 주문 수량
 *   (observation.knownGroupOrders에는 당일 납품 주문도 들어 있으므로 dueDay === arrivalDay인 것만 더한다)
 * - 발주량과는 별개다(재고, 보관기한, 안전 재고를 고려해 발주량은 예측과 다를 수 있다).
 * - 0은 유효한 예측값이고, 예측하지 않으면 null(생략 시 null)이다.
 * - 나중에 예측 오차를 평가할 때는 arrivalDay의 실제 총수요(내부 운영 기록)와 비교한다.
 *   실제 수요와 예측 오차는 전략에 넘기지 않는다. (오차 평가는 src/sim/forecastAccuracy.js)
 *
 * 마감 할인 결정 (발주와 결정 시점이 다르므로 별도 함수 decideDiscounts(context): 정가 판매 후, 폐기 전)
 *   할인 결정 결과 = {
 *     discounts: {
 *       [모든 상품 ID]: {
 *         rate: DISCOUNT_RATE_OPTIONS 중 하나(정수 %, 0 = 할인하지 않음),
 *         reason: '비어 있지 않은 문자열 (MAX_REASON_LENGTH자 이하)'
 *       }
 *     }
 *   }
 *   - 할인 대상은 그 상품의 당일 만료 예정 재고 전부다(수량은 엔진이 정한다). 만료 예정 재고가 0개인 상품은 rate 0만 허용한다.
 *   - 발주 결과와 마찬가지로 동기 함수, 모든 상품 필수, 정의되지 않은 항목 거부. 잘못되면 StrategyDecisionError.
 *   - 엔진은 모든 상품의 결과를 먼저 검증한 뒤에 할인 판매를 실행한다(일부만 판매된 뒤 오류가 나지 않는다).
 * 발주 결과에는 orders 외의 항목을 넣지 않으며, 다른 항목은 거부한다(오타 방지).
 *
 * 이 모듈은 상품 설정과 공개 할인 설정만 쓴다. 전략과 에이전트도 상수(MAX_ORDER_QUANTITY 등)를 위해 import할 수 있다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { DISCOUNT_RATE_OPTIONS } from '../config/discount.js';

/** 한 상품의 하루 발주 수량 상한. 실제 하루 판매량은 상품별 수십 개 수준이므로, 이를 넘으면 전략 오류로 본다. */
export const MAX_ORDER_QUANTITY = 1_000;
/** 발주 이유 최대 길이(글자 수) */
export const MAX_REASON_LENGTH = 300;

const STRATEGY_ID = /^[a-z][a-z0-9-]*$/;
const DECISION_KEYS = ['orders'];
const ORDER_KEYS = ['quantity', 'reason', 'forecast'];
const DISCOUNT_DECISION_KEYS = ['discounts'];
const DISCOUNT_KEYS = ['rate', 'reason'];

/** 전략 정의나 결과가 규칙을 어겼을 때의 오류. 어느 전략의 몇 일차 결정인지 담는다. */
export class StrategyDecisionError extends Error {
  /**
   * @param {string} message
   * @param {{ strategyId?: string | null, day?: number | null, cause?: unknown }} [info]
   */
  constructor(message, { strategyId = null, day = null, cause } = {}) {
    const where = [strategyId && `전략 ${strategyId}`, day !== null && `${day}일차`].filter(Boolean).join(', ');
    super(where ? `[${where}] ${message}` : message, cause === undefined ? undefined : { cause });
    this.name = 'StrategyDecisionError';
    this.strategyId = strategyId;
    this.day = day;
  }
}

/** 일반 객체({} 또는 Object.create(null))인지. 배열, 함수, 클래스 인스턴스, Promise는 아니다. */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const describe = (value) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return '배열';
  if (typeof value === 'object' && typeof value.then === 'function') return 'Promise';
  if (typeof value === 'string') return `문자열 ${JSON.stringify(value.slice(0, 20))}`;
  return typeof value === 'object' ? '객체' : `${typeof value} ${String(value)}`;
};

/**
 * 비동기 결과(Promise 또는 then 함수가 있는 객체)인지 확인한다.
 * 전략 함수는 동기 계약이므로 비동기 결과는 거부한다. 이때 Promise가 나중에 거부(reject)되어도
 * 처리되지 않은 오류(unhandled rejection)로 프로세스가 멈추지 않도록, 결과를 무시하는 처리기를 붙여 둔다.
 * Promise가 아닌 thenable의 then은 호출하지 않는다(임의 코드를 실행하지 않기 위해).
 * @returns {boolean}
 */
export function discardAsyncResult(value) {
  if (value instanceof Promise) {
    value.catch(() => {});
    return true;
  }
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

/**
 * 전략 정의를 검사한다.
 * @returns {{ id: string, name: string, create: Function }}
 */
export function validateStrategyDefinition(definition) {
  if (definition === null || typeof definition !== 'object') {
    throw new StrategyDecisionError(`전략 정의는 객체여야 합니다: ${describe(definition)}`);
  }
  const { id, name, create } = definition;
  if (typeof id !== 'string' || !STRATEGY_ID.test(id)) {
    throw new StrategyDecisionError(`전략 id는 영문 소문자로 시작하는 영문 소문자·숫자·하이픈 문자열이어야 합니다: ${describe(id)}`);
  }
  if (typeof name !== 'string' || name.trim() === '') {
    throw new StrategyDecisionError('전략 name은 비어 있지 않은 문자열이어야 합니다.', { strategyId: id });
  }
  if (typeof create !== 'function') {
    throw new StrategyDecisionError('전략 정의에는 인스턴스를 만드는 create() 함수가 있어야 합니다.', { strategyId: id });
  }
  return { id, name, create };
}

/**
 * 전략의 의사결정 결과를 검사하고, 엔진이 기록할 새 객체로 복사한다.
 * 값을 한 번만 읽어 복사하므로, 검사 뒤에 원래 객체가 바뀌어도 기록은 바뀌지 않는다.
 * @param {unknown} result
 * @param {{ strategyId?: string, day?: number }} [where]
 * @returns {Readonly<{ orders: Readonly<Record<string, Readonly<{ quantity: number, reason: string, forecast: number | null }>>> }>}
 */
export function validateDecision(result, where = {}) {
  const fail = (message) => {
    throw new StrategyDecisionError(message, where);
  };
  if (discardAsyncResult(result)) {
    fail(
      `decideOrders는 동기 함수여야 합니다. Promise(then 함수가 있는 객체)를 돌려받았습니다. async 함수는 지원하지 않습니다.`,
    );
  }
  if (!isPlainObject(result)) fail(`decideOrders는 { orders } 객체를 돌려줘야 합니다: ${describe(result)}`);
  const extraKeys = Object.keys(result).filter((k) => !DECISION_KEYS.includes(k));
  if (extraKeys.length) fail(`지원하지 않는 결과 항목입니다: ${extraKeys.join(', ')}`);
  const { orders } = result;
  if (!isPlainObject(orders)) fail(`orders는 상품 ID를 키로 하는 객체여야 합니다: ${describe(orders)}`);

  const unknown = Object.keys(orders).filter((k) => !PRODUCT_IDS.includes(k));
  if (unknown.length) fail(`알 수 없는 상품 ID입니다: ${unknown.join(', ')}`);
  const missing = PRODUCT_IDS.filter((id) => !Object.prototype.hasOwnProperty.call(orders, id));
  if (missing.length) fail(`모든 상품의 발주 결정이 필요합니다. 빠진 상품: ${missing.join(', ')}`);

  const copy = {};
  for (const id of PRODUCT_IDS) {
    const entry = orders[id];
    if (!isPlainObject(entry)) fail(`${id}: { quantity, reason } 객체여야 합니다: ${describe(entry)}`);
    const extra = Object.keys(entry).filter((k) => !ORDER_KEYS.includes(k));
    if (extra.length) fail(`${id}: 지원하지 않는 항목입니다: ${extra.join(', ')}`);
    const { quantity, reason } = entry;
    const forecast = Object.prototype.hasOwnProperty.call(entry, 'forecast') ? entry.forecast : null;
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_ORDER_QUANTITY) {
      fail(`${id}: 발주 수량은 0 이상 ${MAX_ORDER_QUANTITY} 이하의 정수여야 합니다: ${describe(quantity)}`);
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
      fail(`${id}: 발주 이유(reason)는 비어 있지 않은 문자열이어야 합니다: ${describe(reason)}`);
    }
    if (reason.length > MAX_REASON_LENGTH) {
      fail(`${id}: 발주 이유는 ${MAX_REASON_LENGTH}자 이하여야 합니다: ${reason.length}자`);
    }
    if (forecast !== null && !(typeof forecast === 'number' && Number.isFinite(forecast) && forecast >= 0)) {
      fail(`${id}: forecast는 0 이상의 유한한 수 또는 null이어야 합니다: ${describe(forecast)}`);
    }
    copy[id] = Object.freeze({ quantity, reason, forecast });
  }
  return Object.freeze({ orders: Object.freeze(copy) });
}

/**
 * 마감 할인 결정 결과를 검사하고, 엔진이 기록할 새 객체로 복사한다(값을 한 번만 읽는다).
 * @param {unknown} result
 * @param {{ expiring: Readonly<Record<string, number>> }} state 상품별 당일 만료 예정 재고
 * @param {{ strategyId?: string, day?: number }} [where]
 * @returns {Readonly<{ discounts: Readonly<Record<string, Readonly<{ rate: number, reason: string }>>> }>}
 */
export function validateDiscountDecision(result, { expiring }, where = {}) {
  const fail = (message) => {
    throw new StrategyDecisionError(message, where);
  };
  if (discardAsyncResult(result)) {
    fail('decideDiscounts는 동기 함수여야 합니다. Promise(then 함수가 있는 객체)를 돌려받았습니다. async 함수는 지원하지 않습니다.');
  }
  if (!isPlainObject(result)) fail(`decideDiscounts는 { discounts } 객체를 돌려줘야 합니다: ${describe(result)}`);
  const extraKeys = Object.keys(result).filter((k) => !DISCOUNT_DECISION_KEYS.includes(k));
  if (extraKeys.length) fail(`지원하지 않는 할인 결과 항목입니다: ${extraKeys.join(', ')}`);
  const { discounts } = result;
  if (!isPlainObject(discounts)) fail(`discounts는 상품 ID를 키로 하는 객체여야 합니다: ${describe(discounts)}`);

  const unknown = Object.keys(discounts).filter((k) => !PRODUCT_IDS.includes(k));
  if (unknown.length) fail(`알 수 없는 상품 ID입니다: ${unknown.join(', ')}`);
  const missing = PRODUCT_IDS.filter((id) => !Object.prototype.hasOwnProperty.call(discounts, id));
  if (missing.length) fail(`모든 상품의 할인 결정이 필요합니다. 빠진 상품: ${missing.join(', ')}`);

  const copy = {};
  for (const id of PRODUCT_IDS) {
    const entry = discounts[id];
    if (!isPlainObject(entry)) fail(`${id}: { rate, reason } 객체여야 합니다: ${describe(entry)}`);
    const extra = Object.keys(entry).filter((k) => !DISCOUNT_KEYS.includes(k));
    if (extra.length) fail(`${id}: 지원하지 않는 할인 항목입니다: ${extra.join(', ')}`);
    const { rate, reason } = entry;
    if (typeof rate !== 'number' || !DISCOUNT_RATE_OPTIONS.includes(rate)) {
      fail(`${id}: 할인율은 ${DISCOUNT_RATE_OPTIONS.join(', ')} 중 하나여야 합니다: ${describe(rate)}`);
    }
    if (typeof reason !== 'string' || reason.trim() === '') {
      fail(`${id}: 할인 이유(reason)는 비어 있지 않은 문자열이어야 합니다: ${describe(reason)}`);
    }
    if (reason.length > MAX_REASON_LENGTH) fail(`${id}: 할인 이유는 ${MAX_REASON_LENGTH}자 이하여야 합니다: ${reason.length}자`);
    if (rate > 0 && !(expiring[id] > 0)) fail(`${id}: 당일 만료 예정 재고가 없어 할인할 수 없습니다(할인율 0만 허용): ${rate}%`);
    copy[id] = Object.freeze({ rate, reason });
  }
  return Object.freeze({ discounts: Object.freeze(copy) });
}
