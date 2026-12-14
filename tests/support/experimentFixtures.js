/**
 * 실험 집계·판정 테스트용 가짜 실행 요약 (테스트 도구)
 *
 * runner.summarizeRun과 같은 형태의 객체를 손으로 정한 값으로 만든다.
 * 상품별 값을 정하면 전체(totals)는 상품별 합으로 채운다(endingStock·stockoutDays 포함).
 */
import { PRODUCT_IDS } from '../../src/config/products.js';
import { RUN_TOTAL_KEYS } from '../../src/experiment/runner.js';
import { REASON_KEYS } from '../../src/experiment/summary.js';

const TOTAL_KEYS = [...RUN_TOTAL_KEYS, 'expiringQuantity', 'discountDecisionDays', 'discountDays'];

const zeroTotals = () => Object.fromEntries(TOTAL_KEYS.map((k) => [k, 0]));
const zeroForecast = () => ({ absErrorSum: 0, count: 0, missing: 0 });

/**
 * @param {string} seed
 * @param {{
 *   products?: Record<string, Partial<Record<string, number>>>,
 *   forecast?: { early?: Record<string, { absErrorSum: number, count: number, missing?: number }>, late?: Record<string, { absErrorSum: number, count: number, missing?: number }> },
 *   reasons?: Partial<Record<string, number>>, (REASON_KEYS 항목, 기본 0)
 *   durationDays?: number, closingDiscount?: boolean,
 * }} [spec]
 */
export function makeRunRecord(seed, { products = {}, forecast = {}, reasons = {}, durationDays = 60, closingDiscount = false } = {}) {
  const byProduct = {};
  const totals = zeroTotals();
  for (const id of PRODUCT_IDS) {
    byProduct[id] = { ...zeroTotals(), ...(products[id] ?? {}) };
    for (const k of TOTAL_KEYS) totals[k] += byProduct[id][k];
  }
  // 구간 표시는 runner.summarizeRun과 같다: 초기 0 ~ 6일차, 후기 마지막 30일
  const period = (part, fromDay, toDay) => {
    const p = {};
    let absErrorSum = 0;
    let count = 0;
    let missing = 0;
    for (const id of PRODUCT_IDS) {
      p[id] = { ...zeroForecast(), ...(part?.[id] ?? {}) };
      absErrorSum += p[id].absErrorSum;
      count += p[id].count;
      missing += p[id].missing;
    }
    return { fromDay, toDay, absErrorSum, count, missing, byProduct: p };
  };
  return {
    seed,
    durationDays,
    closingDiscount,
    totals,
    byProduct,
    forecast: { early: period(forecast.early, 0, 6), late: period(forecast.late, durationDays - 30, durationDays - 1) },
    reasons: { ...Object.fromEntries(REASON_KEYS.map((k) => [k, 0])), ...reasons },
  };
}

/** 운영이익만 다른 간단한 실행 요약 (샌드위치에 몰아 넣음) */
export function profitRecord(seed, operatingProfit, extra = {}) {
  return makeRunRecord(seed, { products: { sandwich: { operatingProfit, ...extra } } });
}

/**
 * 최종 평가(60일) 형식의 예측 오차 자료: 모든 상품이 초기 7건·후기 30건의 예측 대상을 가진다.
 * 상품마다 유효 예측 = 구간 일수 − 누락, 절대오차 합 = MAE × 유효 예측 수.
 * @param {{ earlyMae?: number, lateMae?: number, missing?: { early?: Record<string, number>, late?: Record<string, number> } }} [spec]
 */
export function officialForecastSpec({ earlyMae = 4, lateMae = 3, missing = {} } = {}) {
  const part = (days, mae, miss = {}) =>
    Object.fromEntries(
      PRODUCT_IDS.map((id) => {
        const m = miss[id] ?? 0;
        return [id, { absErrorSum: mae * (days - m), count: days - m, missing: m }];
      }),
    );
  return { early: part(7, earlyMae, missing.early), late: part(30, lateMae, missing.late) };
}
