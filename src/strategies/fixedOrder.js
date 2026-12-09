/**
 * 고정 발주 전략 (Fixed Order)
 *
 * 일반 매장 고객을 위한 기본 발주량을 고정하고, 이미 접수된 다음 날 단체 주문(예약)에만 대응한다.
 *   기본 발주량 = ceil(초기 참고 판매량 × 발주 계수)          ← 운영 기간 내내 같다
 *   최종 발주량 = 기본 발주량 + 다음 날 납품 단체 주문 수량
 *   forecast    = 초기 참고 판매량 + 다음 날 납품 단체 주문 수량
 *
 * 현재 재고, 최근 판매량, 요일, 날씨, 시험기간은 기본 발주량에 반영하지 않는다.
 * 매일 똑같은 총수량을 발주하는 방식과 달리, 접수된 예약 수량만큼은 더 발주한다.
 * 재고를 보지 않으므로 보관기한이 긴 상품은 남은 재고가 쌓여 폐기가 늘 수 있다(전략의 구조적 특성).
 */
import { PRODUCT_IDS } from '../config/products.js';
import {
  DEFAULT_ORDER_FACTOR,
  ORDER_FACTOR_SCALE,
  assertOptions,
  capNote,
  ceilDiv,
  limitOrder,
  nextDayGroupOrders,
  orderFactorUnits,
  productName,
} from './common.js';

export const FIXED_ORDER_ID = 'fixed-order';
export const FIXED_ORDER_DEFAULTS = Object.freeze({ orderFactor: DEFAULT_ORDER_FACTOR });

/**
 * 고정 발주 전략 정의를 만든다.
 * @param {{ orderFactor?: number }} [options]
 */
export function createFixedOrderStrategy(options = {}) {
  const label = '고정 발주';
  assertOptions(options, Object.keys(FIXED_ORDER_DEFAULTS), label);
  const params = Object.freeze({ ...FIXED_ORDER_DEFAULTS, ...options });
  const factorUnits = orderFactorUnits(params.orderFactor, label);

  return Object.freeze({
    id: FIXED_ORDER_ID,
    name: label,
    params,
    create() {
      return {
        decideOrders(context) {
          const group = nextDayGroupOrders(context);
          const orders = {};
          for (const id of PRODUCT_IDS) {
            const reference = context.openingReferenceSales[id];
            const base = ceilDiv(reference * factorUnits, ORDER_FACTOR_SCALE);
            const order = limitOrder(base + group[id]);
            orders[id] = {
              quantity: order.quantity,
              forecast: reference + group[id],
              reason:
                `고정 발주 ${productName(context, id)}: 참고 판매량 ${reference}개 × 계수 ${params.orderFactor} → ` +
                `고정 기본 ${base}개 + 다음 날(${context.arrivalDay}일차) 단체 주문 ${group[id]}개 = ${order.required}개${capNote(order)}. ` +
                `재고·판매 기록·환경은 반영하지 않음`,
            };
          }
          return { orders };
        },
      };
    },
  });
}

/** 기본 파라미터(발주 계수 1.15)의 고정 발주 전략 */
export const fixedOrderStrategy = createFixedOrderStrategy();
