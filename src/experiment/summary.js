/**
 * 실행 조건 하나(전략·파라미터·할인 설정)의 여러 시드 결과 집계 (순수 함수)
 *
 * 입력은 runner.summarizeRun이 만든 실행 요약 목록(시드마다 1개)이다.
 *
 * - 운영이익: 합계, 평균, 표본 표준편차, 최솟값, 중앙값, 최댓값
 * - 평균(시드당): 매출, 매입 비용, 재고 고갈 관측 상품·일 수, 종료 재고, 할인 매출
 * - 합계: 입고·판매·정가 판매·할인 판매·폐기 수량, 정가 총수요, 단체 주문 수량·납품 수량, 할인 매출
 * - 비율(주요 = 합산 비율, 참고 = 시드별 비율 평균)
 *   - 폐기율 = Σ폐기 / Σ입고
 *   - 정가 수요 충족률 = Σ정가 판매 / Σ실제 정가 총수요 (할인 판매는 넣지 않는다)
 *   - 단체 주문 충족률 = Σ단체 납품 / Σ단체 주문. 단체 주문이 없는 시드는 시드별 평균에서 빠진다(0%나 100%로 바꾸지 않음)
 *   - 할인 소진율 = Σ할인 판매 / Σ당일 만료 예정 재고
 * - 예측 오차(MAE): 처음 7일·마지막 30일 각각 Σ|오차| / Σ유효 예측 건수 (상품·일 건수로 가중). 누락 건수도 둔다.
 *   개선율 = (초기 MAE − 후기 MAE) / 초기 MAE. 초기 MAE가 null·0이거나 후기 MAE가 null이면 null.
 *   후기 MAE가 초기보다 크면 worsened: true (상품별로도 숨기지 않는다).
 * - 상품별 지표(byProduct)와 시드별 지표(bySeed)
 */
import { PRODUCT_IDS } from '../config/products.js';
import { describe, mean, meanOfRatios, pooledRatio, sum } from './statistics.js';

const RATIO_DEFS = Object.freeze({
  wasteRate: ['disposedQuantity', 'receivedQuantity'],
  fillRate: ['fullPriceSoldQuantity', 'totalDemand'],
  groupFillRate: ['groupDeliveredQuantity', 'groupOrderedQuantity'],
  discountSellThroughRate: ['discountSoldQuantity', 'expiringQuantity'],
});

const SUM_KEYS = Object.freeze([
  'operatingProfit',
  'revenue',
  'purchaseCost',
  'receivedQuantity',
  'soldQuantity',
  'fullPriceSoldQuantity',
  'discountSoldQuantity',
  'discountRevenue',
  'disposedQuantity',
  'totalDemand',
  'unmetDemand',
  'groupOrderedQuantity',
  'groupDeliveredQuantity',
  'expiringQuantity',
  'stockoutDays',
  'endingStock',
  'discountDecisionDays',
  'discountDays',
]);

const MEAN_KEYS = Object.freeze(['revenue', 'purchaseCost', 'stockoutDays', 'endingStock', 'discountRevenue', 'discountSoldQuantity']);

/** 실행 요약 목록 검사: 1개 이상, 빈 항목 없음, 시드 중복 없음, 같은 운영 기간 */
/** 결정 이유 점검 건수 항목 (runner.summarizeRun의 reasons, AC5 근거) */
export const REASON_KEYS = Object.freeze([
  'orderDecisionsExpected',
  'orderDecisionsRecorded',
  'ordersWithReason',
  'unexpectedOrderDecisions',
  'discountDecisionsExpected',
  'discountDecisionsRecorded',
  'discountsWithReason',
]);

export function assertRunRecords(records, label = '실행 요약') {
  if (!Array.isArray(records) || records.length === 0) throw new TypeError(`${label}은 1개 이상의 배열이어야 합니다.`);
  const seeds = new Set();
  for (let i = 0; i < records.length; i++) {
    if (!(i in records)) throw new TypeError(`${label} ${i}번째 항목이 비어 있습니다(희소 배열).`);
    const r = records[i];
    if (r === null || typeof r !== 'object' || typeof r.seed !== 'string' || !r.totals || !r.byProduct || !r.forecast) {
      throw new TypeError(`${label} ${i}번째 항목 형식 오류`);
    }
    if (seeds.has(r.seed)) throw new RangeError(`${label}에 시드가 중복되었습니다: ${r.seed}`);
    seeds.add(r.seed);
    if (r.durationDays !== records[0].durationDays) throw new RangeError(`${label}의 운영 기간이 서로 다릅니다.`);
  }
  return records;
}

function aggregateTotals(totalsList) {
  const sums = {};
  for (const k of SUM_KEYS) sums[k] = sum(totalsList.map((t) => t[k]));
  const means = {};
  for (const k of MEAN_KEYS) means[k] = mean(totalsList.map((t) => t[k]));
  const ratios = {};
  const seedRatioMeans = {};
  for (const [name, [num, den]] of Object.entries(RATIO_DEFS)) {
    const nums = totalsList.map((t) => t[num]);
    const dens = totalsList.map((t) => t[den]);
    ratios[name] = pooledRatio(nums, dens);
    seedRatioMeans[name] = meanOfRatios(nums, dens);
  }
  return {
    profit: describe(totalsList.map((t) => t.operatingProfit)),
    sums: Object.freeze(sums),
    means: Object.freeze(means),
    ratios: Object.freeze(ratios),
    seedRatioMeans: Object.freeze(seedRatioMeans),
  };
}

function maeOf(parts) {
  const absErrorSum = sum(parts.map((p) => p.absErrorSum));
  const count = sum(parts.map((p) => p.count));
  const missing = sum(parts.map((p) => p.missing));
  return Object.freeze({ mae: count === 0 ? null : absErrorSum / count, count, missing, absErrorSum });
}

/** 초기·후기 MAE 비교 */
export function maeComparison(earlyParts, lateParts) {
  const early = maeOf(earlyParts);
  const late = maeOf(lateParts);
  const improvement = early.mae === null || early.mae === 0 || late.mae === null ? null : (early.mae - late.mae) / early.mae;
  return Object.freeze({
    early,
    late,
    improvement,
    worsened: early.mae !== null && late.mae !== null ? late.mae > early.mae : null,
  });
}

/**
 * 실행 조건 하나의 집계.
 * @param {ReadonlyArray<object>} records summarizeRun 결과 목록
 */
export function summarizeCondition(records) {
  assertRunRecords(records);
  const total = aggregateTotals(records.map((r) => r.totals));
  const forecast = maeComparison(
    records.map((r) => r.forecast.early),
    records.map((r) => r.forecast.late),
  );
  const byProduct = {};
  for (const id of PRODUCT_IDS) {
    byProduct[id] = Object.freeze({
      ...aggregateTotals(records.map((r) => r.byProduct[id])),
      forecast: maeComparison(
        records.map((r) => r.forecast.early.byProduct[id]),
        records.map((r) => r.forecast.late.byProduct[id]),
      ),
    });
  }
  const bySeed = records.map((r) => {
    const t = r.totals;
    const ratio = (a, b) => (t[b] === 0 ? null : t[a] / t[b]);
    const f = maeComparison([r.forecast.early], [r.forecast.late]);
    return Object.freeze({
      seed: r.seed,
      operatingProfit: t.operatingProfit,
      revenue: t.revenue,
      purchaseCost: t.purchaseCost,
      wasteRate: ratio('disposedQuantity', 'receivedQuantity'),
      fillRate: ratio('fullPriceSoldQuantity', 'totalDemand'),
      groupFillRate: ratio('groupDeliveredQuantity', 'groupOrderedQuantity'),
      stockoutDays: t.stockoutDays,
      endingStock: t.endingStock,
      discountSoldQuantity: t.discountSoldQuantity,
      discountRevenue: t.discountRevenue,
      earlyMae: f.early.mae,
      lateMae: f.late.mae,
    });
  });
  const reasons = {};
  for (const k of REASON_KEYS) reasons[k] = sum(records.map((r) => r.reasons[k]));
  return Object.freeze({
    seedCount: records.length,
    seeds: Object.freeze(records.map((r) => r.seed)),
    durationDays: records[0].durationDays,
    ...total,
    forecast,
    byProduct: Object.freeze(byProduct),
    bySeed: Object.freeze(bySeed),
    reasons: Object.freeze(reasons),
  });
}
