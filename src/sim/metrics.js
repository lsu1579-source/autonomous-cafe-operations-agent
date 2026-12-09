/**
 * 성과 지표 (내부 평가·화면 표시용)
 *
 * 운영 엔진의 내부 운영 기록(dailyLog)과 개업 전 발주 기록으로 일별·상품별·전체 기간 지표를 계산한다.
 * 실제 총수요, 미충족 수요, 수요 충족률은 실제 수요를 쓰는 평가 지표이므로 전략·에이전트에 넘기지 않는다.
 *
 * 정의
 * - 판매 매출(revenue) = Σ 판매 수량 × 판매가. 단체 주문도 정가로 판매한다. (마감 할인은 아직 비활성화: 할인 매출 0)
 * - 매입 비용(purchaseCost) = Σ 발주 수량 × 매입가. 발주한 날에 기록하고 입고 때 다시 기록하지 않는다.
 *   개업 전(-1일차) 발주 비용은 preOpening과 전체 기간 합계에 들어간다.
 * - 운영이익(operatingProfit) = 판매 매출 − 매입 비용.
 *   폐기 비용과 미충족 수요의 기회손실은 따로 빼지 않는다(폐기분의 매입 비용은 이미 매입 비용에 들어 있다).
 *   운영 종료 때 남은 재고는 폐기하지 않고, 잔존가치를 더하지도 않는다.
 * - 판매 수량(soldQuantity) = 단체 주문 납품 + 매장 정가 판매 + 마감 할인 판매(현재 0)
 * - 정가 판매 수량(fullPriceSoldQuantity) = 단체 주문 납품 + 매장 정가 판매
 * - 실제 총수요(totalDemand) = 실제 매장 수요 + 그날 납품할 단체 주문 수량
 * - 미충족 수요(unmetDemand) = 매장 미충족 수요 + 단체 주문 미이행 수량
 * - 종료 시 잔여 재고(endingStock): 일별 지표는 그날 마감 후 재고, 기간 지표는 마지막 날 마감 후 재고
 * - 폐기율(wasteRate) = 폐기 수량 / 입고 수량
 * - 수요 충족률(fillRate) = 정가 판매 수량 / 실제 총수요
 * - 단체 주문 충족률(groupFillRate) = 단체 주문 납품 수량 / 단체 주문 수량
 * - 재고 고갈 관측 일수(stockoutDays): 정가 판매를 마쳤을 때 판매 가능 재고가 0개였던 운영일 수.
 *   일별 지표의 상품 값은 0 또는 1, 합계(total)는 상품별 일수의 합(상품·일 수)이다.
 *
 * 비율은 모두 수량 합계로 계산한다(일별 비율의 단순 평균이 아니다).
 * 분모가 0이면 비율은 null(정의되지 않음)이다. 예: 입고가 없으면 폐기율 null, 수요가 0이면 수요 충족률 null,
 * 단체 주문이 없으면 단체 주문 충족률 null. 화면에서는 '-'로 표시한다.
 * 일별 폐기율은 이전에 입고된 재고의 폐기도 포함하므로 1을 넘을 수 있다. 기간 폐기율은 1을 넘지 않는다.
 */
import { PRODUCT_IDS } from '../config/products.js';

/** 수량 합계로 더하는 항목 */
export const QUANTITY_KEYS = Object.freeze([
  'revenue',
  'purchaseCost',
  'orderedQuantity',
  'receivedQuantity',
  'soldQuantity',
  'fullPriceSoldQuantity',
  'walkInSoldQuantity',
  'groupDeliveredQuantity',
  'discountSoldQuantity',
  'disposedQuantity',
  'totalDemand',
  'unmetDemand',
  'groupOrderedQuantity',
  'stockoutDays',
]);

/**
 * 분모가 0이면 null, 아니면 numerator / denominator.
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number | null}
 */
export function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

const zeroCounts = () => ({ ...Object.fromEntries(QUANTITY_KEYS.map((k) => [k, 0])), endingStock: 0 });

/** 합계 수량으로 파생 지표를 붙여 고정된 지표 묶음을 만든다. */
function finalize(counts) {
  return Object.freeze({
    ...counts,
    operatingProfit: counts.revenue - counts.purchaseCost,
    wasteRate: ratio(counts.disposedQuantity, counts.receivedQuantity),
    fillRate: ratio(counts.fullPriceSoldQuantity, counts.totalDemand),
    groupFillRate: ratio(counts.groupDeliveredQuantity, counts.groupOrderedQuantity),
  });
}

/** 상품별 수량 묶음들의 합계(endingStock 포함) */
function sumCounts(list) {
  const total = zeroCounts();
  for (const c of list) {
    for (const k of QUANTITY_KEYS) total[k] += c[k];
    total.endingStock += c.endingStock;
  }
  return total;
}

/** 내부 운영 기록 하루치에서 상품 하나의 수량을 꺼낸다. */
function dayCounts(record, id) {
  const { stock, walkIn, groupOrders, decision, finance } = record;
  const groupOrdered = groupOrders.filter((o) => o.productId === id).reduce((s, o) => s + o.quantity, 0);
  const groupUnmet = groupOrders.filter((o) => o.productId === id).reduce((s, o) => s + o.unmet, 0);
  const fullPrice = stock.groupDelivered[id] + stock.walkInSold[id];
  return {
    revenue: finance.revenue[id],
    purchaseCost: finance.purchaseCost[id],
    orderedQuantity: decision ? decision.orders[id].quantity : 0,
    receivedQuantity: stock.received[id],
    soldQuantity: fullPrice + stock.discountSold[id],
    fullPriceSoldQuantity: fullPrice,
    walkInSoldQuantity: stock.walkInSold[id],
    groupDeliveredQuantity: stock.groupDelivered[id],
    discountSoldQuantity: stock.discountSold[id],
    disposedQuantity: stock.disposed[id],
    totalDemand: walkIn.demand[id] + groupOrdered,
    unmetDemand: walkIn.unmet[id] + groupUnmet,
    groupOrderedQuantity: groupOrdered,
    stockoutDays: record.stockoutObserved[id] ? 1 : 0,
    endingStock: stock.closing[id],
  };
}

/**
 * @param {{ preOpening: { decision: any }, dailyLog: ReadonlyArray<any> }} run
 * @returns 고정된 지표 { preOpening, byDay, byProduct, total }
 *   각 지표 묶음: QUANTITY_KEYS + endingStock + operatingProfit, wasteRate, fillRate, groupFillRate
 */
export function computeMetrics({ preOpening, dailyLog }) {
  const preByProduct = {};
  for (const id of PRODUCT_IDS) {
    const c = zeroCounts();
    c.orderedQuantity = preOpening.decision.orders[id].quantity;
    c.purchaseCost = preOpening.decision.purchaseCost[id];
    preByProduct[id] = c;
  }

  const periodByProduct = Object.fromEntries(PRODUCT_IDS.map((id) => [id, { ...preByProduct[id] }]));
  const byDay = dailyLog.map((record) => {
    const products = {};
    for (const id of PRODUCT_IDS) {
      const c = dayCounts(record, id);
      products[id] = c;
      const p = periodByProduct[id];
      for (const k of QUANTITY_KEYS) p[k] += c[k];
      p.endingStock = c.endingStock; // 마지막 날 값이 남는다
    }
    return Object.freeze({
      day: record.day,
      byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalize(products[id])]))),
      total: finalize(sumCounts(Object.values(products))),
    });
  });

  return Object.freeze({
    preOpening: Object.freeze({
      byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalize(preByProduct[id])]))),
      total: finalize(sumCounts(Object.values(preByProduct))),
    }),
    byDay: Object.freeze(byDay),
    byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalize(periodByProduct[id])]))),
    total: finalize(sumCounts(Object.values(periodByProduct))),
  });
}
