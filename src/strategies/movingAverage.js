/**
 * 이동평균 발주 전략 (Moving Average)
 *
 * 최근 판매량의 이동평균으로 다음 날 일반 매장 수요를 추정한다.
 *   예상 매장 수요 = 최근 N일(기본 7일) 일반 매장 정가 판매량의 평균
 *                    (판매 기록이 N일보다 적으면 모자란 날을 초기 참고 판매량으로 채운다. 개업 전에는 참고 판매량 그대로)
 *   목표 재고      = ceil(예상 매장 수요 × 발주 계수) + 다음 날 납품 단체 주문 수량
 *   발주량         = max(0, 목표 재고 − 다음 날 판매 가능한 남은 재고)
 *   forecast       = 예상 매장 수요 + 다음 날 납품 단체 주문 수량
 *
 * 평균에는 공개 운영 기록의 매장 정가 판매량(history[].sold)만 쓴다.
 * 단체 주문 납품 수량(groupDelivered)과 할인 판매량(discountSold)은 넣지 않는다.
 *
 * 한계: 관측한 판매량을 쓰므로, 재고가 떨어진 날의 판매량은 실제 매장 수요보다 작거나 같다(검열된 수요).
 * 그래서 품절이 잦으면 이동평균이 실제 수요를 과소평가하고, 발주가 줄어 품절이 이어질 수 있다.
 * 품절 보정은 적응형 에이전트의 몫으로 두고 이 전략에는 넣지 않는다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import {
  DEFAULT_ORDER_FACTOR,
  ORDER_FACTOR_SCALE,
  assertOptions,
  capNote,
  ceilDiv,
  formatNumber,
  limitOrder,
  nextDayGroupOrders,
  orderFactorUnits,
  productName,
  sellableOnArrivalDay,
} from './common.js';

export const MOVING_AVERAGE_ID = 'moving-average';
export const DEFAULT_MOVING_AVERAGE_WINDOW = 7;
/** 이동평균 기간 허용 범위: 1 ~ 30일 */
export const MAX_MOVING_AVERAGE_WINDOW = 30;
export const MOVING_AVERAGE_DEFAULTS = Object.freeze({
  orderFactor: DEFAULT_ORDER_FACTOR,
  windowDays: DEFAULT_MOVING_AVERAGE_WINDOW,
});

/**
 * 최근 windowDays일의 매장 정가 판매량 평균. 기록이 모자라면 참고 판매량으로 채운다.
 * @param {ReadonlyArray<{ sold: Record<string, number> }>} history 공개 운영 기록
 * @returns {{ total: number, average: number, observedDays: number, filledDays: number }}
 *   total = 기간 합계(판매량 + 보충값), average = total / windowDays
 */
export function movingAverageSales(history, productId, windowDays, referenceSales) {
  const recent = history.slice(-windowDays);
  const filledDays = windowDays - recent.length;
  const total = recent.reduce((sum, record) => sum + record.sold[productId], 0) + filledDays * referenceSales;
  return { total, average: total / windowDays, observedDays: recent.length, filledDays };
}

/**
 * 이동평균 발주 전략 정의를 만든다.
 * @param {{ orderFactor?: number, windowDays?: number }} [options]
 */
export function createMovingAverageStrategy(options = {}) {
  const label = '이동평균 발주';
  assertOptions(options, Object.keys(MOVING_AVERAGE_DEFAULTS), label);
  const params = Object.freeze({ ...MOVING_AVERAGE_DEFAULTS, ...options });
  const factorUnits = orderFactorUnits(params.orderFactor, label);
  if (!Number.isInteger(params.windowDays) || params.windowDays < 1 || params.windowDays > MAX_MOVING_AVERAGE_WINDOW) {
    throw new RangeError(`${label}: 이동평균 기간은 1 이상 ${MAX_MOVING_AVERAGE_WINDOW} 이하의 정수여야 합니다: ${String(params.windowDays)}`);
  }

  return Object.freeze({
    id: MOVING_AVERAGE_ID,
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
            const { total, average, observedDays, filledDays } = movingAverageSales(context.history, id, params.windowDays, reference);
            // ceil(평균 × 계수) = ceil(합계 × 계수단위 / (기간 × 1000)): 정수로만 계산해 반올림 오차가 없다.
            const walkInTarget = ceilDiv(total * factorUnits, params.windowDays * ORDER_FACTOR_SCALE);
            const target = walkInTarget + group[id];
            const order = limitOrder(target - sellable[id]);
            const basis =
              observedDays === 0
                ? `판매 기록 없음: 참고 판매량 ${reference}개`
                : `최근 ${params.windowDays}일 매장 판매 평균 ${formatNumber(average)}개` +
                  (filledDays > 0 ? `(기록 ${observedDays}일 + 참고 판매량 ${reference}개로 ${filledDays}일 보충)` : '');
            orders[id] = {
              quantity: order.quantity,
              forecast: average + group[id],
              reason:
                `이동평균 ${productName(context, id)}: ${basis} × 계수 ${params.orderFactor} → ${walkInTarget}개 + ` +
                `다음 날(${context.arrivalDay}일차) 단체 주문 ${group[id]}개 = 목표 ${target}개 − ` +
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

/** 기본 파라미터(발주 계수 1.15, 이동평균 7일)의 이동평균 발주 전략 */
export const movingAverageStrategy = createMovingAverageStrategy();
