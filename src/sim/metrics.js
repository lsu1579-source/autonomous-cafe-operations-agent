/**
 * 성과 지표 (내부 평가·화면 표시용)
 *
 * 운영 엔진의 내부 운영 기록(dailyLog)과 개업 전 발주 기록으로 일별·상품별·전체 기간 지표를 계산한다.
 * 실제 총수요, 미충족 수요, 수요 충족률은 실제 수요를 쓰는 평가 지표이므로 전략·에이전트에 넘기지 않는다.
 *
 * 정의
 * - 판매 매출(revenue) = 정가 매출 + 마감 할인 매출
 *   정가 매출 = Σ 정가 판매 수량(단체 주문 납품 + 매장 판매) × 정상 판매가, 마감 할인 매출 = Σ 할인 판매 수량 × 할인 가격
 *   (마감 할인을 끄면 할인 매출은 0)
 * - 매입 비용(purchaseCost) = Σ 발주 수량 × 매입가. 발주한 날에 기록하고 입고 때 다시 기록하지 않는다.
 *   개업 전(-1일차) 발주 비용은 preOpening과 전체 기간 합계에 들어간다.
 * - 운영이익(operatingProfit) = 판매 매출(정가 + 할인) − 전체 매입 비용.
 *   폐기 비용과 미충족 수요의 기회손실은 따로 빼지 않는다(폐기분의 매입 비용은 이미 매입 비용에 들어 있다).
 *   운영 종료 때 남은 재고는 폐기하지 않고, 잔존가치를 더하지도 않는다.
 * - 판매 수량(soldQuantity) = 단체 주문 납품 + 매장 정가 판매 + 마감 할인 판매(할인을 끄면 0)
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
 * 마감 할인 지표(metrics.discount, 일별·상품별·기간 전체)
 * - 할인 판매 수량(discountSoldQuantity), 할인 매출(discountRevenue), 정가 매출(fullPriceRevenue = 판매 매출 − 할인 매출)
 * - 당일 만료 예정 재고(expiringQuantity) = 할인 판매 수량 + 폐기 수량
 *   (엔진이 매일 마감하므로 그날 폐기되는 재고는 모두 그날 만료 예정 재고이고, 할인은 그 재고에서만 판다.
 *    할인을 켠 날에는 엔진이 기록한 할인 직전 만료 예정 재고와 같다)
 * - 할인 판단 일수(discountDecisionDays): 할인을 켰고, 전략이 할인 결정을 지원하며(decideDiscounts가 있어 실제로 호출),
 *   만료 예정 재고가 있던 상품·일 수. 할인 결정 함수가 없는 전략은 할인을 켜도 0이다(0%를 스스로 고른 것과 구분).
 * - 할인 시행 일수(discountDays): 할인율 > 0을 고른 상품·일 수
 * - 할인율별 선택 횟수(rateCounts): 할인 판단 일수의 할인율별 내역. 합계 = 할인 판단 일수
 *   (만료 예정 재고가 없던 날과 할인 결정 미지원 전략은 세지 않는다)
 * - 할인 소진율(discountSellThroughRate) = 할인 판매 수량 / 당일 만료 예정 재고 (분모 0이면 null)
 * 할인 판매는 정가 수요 충족률의 분자(정가 판매 수량)와 실제 총수요(정가 수요)에 넣지 않는다.
 *
 * 비율은 모두 수량 합계로 계산한다(일별 비율의 단순 평균이 아니다).
 * 분모가 0이면 비율은 null(정의되지 않음)이다. 예: 입고가 없으면 폐기율 null, 수요가 0이면 수요 충족률 null,
 * 단체 주문이 없으면 단체 주문 충족률 null. 화면에서는 '-'로 표시한다.
 * 일별 폐기율은 이전에 입고된 재고의 폐기도 포함하므로 1을 넘을 수 있다. 기간 폐기율은 1을 넘지 않는다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { DISCOUNT_RATE_OPTIONS } from '../config/discount.js';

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
    discount: computeDiscountMetrics(dailyLog),
    preOpening: Object.freeze({
      byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalize(preByProduct[id])]))),
      total: finalize(sumCounts(Object.values(preByProduct))),
    }),
    byDay: Object.freeze(byDay),
    byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalize(periodByProduct[id])]))),
    total: finalize(sumCounts(Object.values(periodByProduct))),
  });
}

const DISCOUNT_SUM_KEYS = Object.freeze([
  'discountSoldQuantity',
  'discountRevenue',
  'fullPriceRevenue',
  'expiringQuantity',
  'discountDecisionDays',
  'discountDays',
]);

const zeroDiscount = () => ({
  ...Object.fromEntries(DISCOUNT_SUM_KEYS.map((k) => [k, 0])),
  rateCounts: Object.fromEntries(DISCOUNT_RATE_OPTIONS.map((r) => [r, 0])),
});

function addDiscount(target, c) {
  for (const k of DISCOUNT_SUM_KEYS) target[k] += c[k];
  for (const r of DISCOUNT_RATE_OPTIONS) target.rateCounts[r] += c.rateCounts[r];
}

function finalizeDiscount(c) {
  return Object.freeze({
    ...c,
    rateCounts: Object.freeze({ ...c.rateCounts }),
    discountSellThroughRate: ratio(c.discountSoldQuantity, c.expiringQuantity),
  });
}

function discountDayCounts(record, id) {
  const { stock, discount, finance } = record;
  const c = zeroDiscount();
  c.discountSoldQuantity = stock.discountSold[id];
  c.discountRevenue = discount.revenue[id];
  c.fullPriceRevenue = finance.revenue[id] - discount.revenue[id];
  c.expiringQuantity = stock.discountSold[id] + stock.disposed[id];
  // 실제 할인 판단: 할인을 켰고, 전략이 할인 결정을 지원하며(decideDiscounts 호출), 만료 예정 재고가 있던 상품·일.
  // 할인 결정 함수가 없는 전략(supported: false)의 0%는 판단이 아니므로 세지 않는다.
  if (discount.enabled && discount.supported && discount.expiring[id] > 0) {
    c.discountDecisionDays = 1;
    c.rateCounts[discount.decision[id].rate] = 1;
    if (discount.decision[id].rate > 0) c.discountDays = 1;
  }
  return c;
}

/**
 * 마감 할인 지표 (위 정의 참고). 할인을 끈 운영에서는 할인 수량·매출·일수가 0이고, 만료 예정 재고 = 폐기 수량이다.
 * @param {ReadonlyArray<any>} dailyLog
 */
export function computeDiscountMetrics(dailyLog) {
  const period = Object.fromEntries(PRODUCT_IDS.map((id) => [id, zeroDiscount()]));
  const byDay = dailyLog.map((record) => {
    const products = {};
    const total = zeroDiscount();
    for (const id of PRODUCT_IDS) {
      const c = discountDayCounts(record, id);
      products[id] = c;
      addDiscount(total, c);
      addDiscount(period[id], c);
    }
    return Object.freeze({
      day: record.day,
      byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalizeDiscount(products[id])]))),
      total: finalizeDiscount(total),
    });
  });
  const total = zeroDiscount();
  for (const id of PRODUCT_IDS) addDiscount(total, period[id]);
  return Object.freeze({
    byDay: Object.freeze(byDay),
    byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, finalizeDiscount(period[id])]))),
    total: finalizeDiscount(total),
  });
}
