/**
 * 목표 재고 보충 전략 (Target Stock)
 *
 * 상품별 목표 재고를 정해 두고, 다음 날 판매할 수 있는 남은 재고를 뺀 부족분만 발주한다.
 *   기본 목표 재고    = ceil(초기 참고 판매량 × 발주 계수)        ← 운영 기간 내내 같다
 *   다음 날 목표 재고 = 기본 목표 재고 + 다음 날 납품 단체 주문 수량
 *   발주량            = max(0, 다음 날 목표 재고 − 다음 날 판매 가능한 남은 재고)
 *   forecast          = 초기 참고 판매량 + 다음 날 납품 단체 주문 수량
 *
 * 남은 재고는 다음 날(arrivalDay)에도 판매할 수 있는 묶음(만료일 ≥ arrivalDay)만 센다.
 * 목표 재고 기준은 최근 판매량이나 요일·날씨·시험기간에 따라 바꾸지 않는다.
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
  sellableOnArrivalDay,
} from './common.js';

export const TARGET_STOCK_ID = 'target-stock';
export const TARGET_STOCK_DEFAULTS = Object.freeze({ orderFactor: DEFAULT_ORDER_FACTOR });

/**
 * 목표 재고 보충 전략 정의를 만든다.
 * @param {{ orderFactor?: number }} [options]
 */
export function createTargetStockStrategy(options = {}) {
  const label = '목표 재고 보충';
  assertOptions(options, Object.keys(TARGET_STOCK_DEFAULTS), label);
  const params = Object.freeze({ ...TARGET_STOCK_DEFAULTS, ...options });
  const factorUnits = orderFactorUnits(params.orderFactor, label);

  return Object.freeze({
    id: TARGET_STOCK_ID,
    name: label,
    params,
    create() {
      return {
        decideOrders(context) {
          const group = nextDayGroupOrders(context);
          const sellable = sellableOnArrivalDay(context);
          const orders = {};
          for (const id of PRODUCT_IDS) {
            const reference = context.openingReferenceSales[id];
            const baseTarget = ceilDiv(reference * factorUnits, ORDER_FACTOR_SCALE);
            const target = baseTarget + group[id];
            const order = limitOrder(target - sellable[id]);
            orders[id] = {
              quantity: order.quantity,
              forecast: reference + group[id],
              reason:
                `목표 재고 ${productName(context, id)}: 참고 판매량 ${reference}개 × 계수 ${params.orderFactor} → ` +
                `기본 목표 ${baseTarget}개 + 다음 날(${context.arrivalDay}일차) 단체 주문 ${group[id]}개 = 목표 ${target}개 − ` +
                `다음 날 판매 가능 재고 ${sellable[id]}개 → ${order.capped ? '계산 발주량' : '발주'} ${order.required}개${capNote(order)}` +
                (order.quantity === 0 ? ' (재고가 목표 이상)' : ''),
            };
          }
          return { orders };
        },
      };
    },
  });
}

/** 기본 파라미터(발주 계수 1.15)의 목표 재고 보충 전략 */
export const targetStockStrategy = createTargetStockStrategy();

