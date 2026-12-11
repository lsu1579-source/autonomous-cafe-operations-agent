/**
 * 적응형 에이전트의 마감 할인율 평가 (기대 할인 매출 최대화, 순수 계산)
 *
 * 공개 가정(src/config/discount.js): 할인율 δ(%)의 할인 수요 D(δ) ~ 포아송(m(δ)),  m(δ) = λ_p · min(1, δ / R),
 *   λ_p = 상품별 평균 잠재 고객 수, R = 필요한 최소 할인율의 상한(80%).
 *
 * 후보 δ마다 (S = 당일 만료 예정 재고, 할인 대상은 그 전부)
 *   기대 판매량  E[min(S, D(δ))] = Σ_{k=1..S} P(D(δ) ≥ k) = S − Σ_{k=0..S−1} (S − k)·P(D(δ) = k)
 *   기대 할인 매출 = 할인 가격(δ) × E[min(S, D(δ))]
 * - δ = 0은 할인하지 않는 선택이며 추가 매출은 0이다.
 * - 이미 매입한 재고의 비용은 매몰 비용이라 빼지 않는다. 할인하지 않으면 그 재고는 오늘 폐기되므로,
 *   할인 가격이 매입가보다 낮아도 팔리는 만큼 이익이 는다.
 * - min(S, 평균 수요)가 아니라 분포로 기대 판매량을 계산한다(재고가 적을 때 차이가 크다. 예: S = 1, m = 1이면
 *   min(1, 1) = 1이지만 E[min(1, D)] = P(D ≥ 1) = 1 − e⁻¹ ≈ 0.632).
 * - 선택: 기대 매출이 가장 큰 후보. 낮은 할인율부터 보며 지금까지의 최선보다 10⁻⁶원을 넘게 클 때만 바꾼다
 *   (동점이면 할인하지 않는 쪽 또는 낮은 할인율). 그래서 기대 매출이 양수인 후보가 없으면 0%(할인하지 않음)다.
 * - 가장 높은 할인율이 늘 최선은 아니다: 할인율을 올리면 수요는 늘지만 가격이 내려가고, 재고가 적으면 판매량이 더 늘지 않는다.
 */

/** 같은 점수로 보는 기대 매출 차이(원) */
export const DISCOUNT_SCORE_TOLERANCE = 1e-6;

/**
 * 포아송(mean)에서 E[min(stock, D)]
 * @param {number} stock 0 이상 정수
 * @param {number} mean 0 이상
 */
export function expectedPoissonSales(stock, mean) {
  if (!Number.isSafeInteger(stock) || stock < 0) throw new RangeError(`재고 오류: ${String(stock)}`);
  if (!(Number.isFinite(mean) && mean >= 0)) throw new RangeError(`평균 수요 오류: ${String(mean)}`);
  let p = Math.exp(-mean); // P(D = 0)
  let shortfall = 0; // Σ_{k<S} (S − k)·P(D = k)
  for (let k = 0; k < stock; k++) {
    shortfall += (stock - k) * p;
    p *= mean / (k + 1);
  }
  return Math.max(0, stock - shortfall);
}

/**
 * @param {{
 *   expiring: number,                                   // 당일 만료 예정 재고 S
 *   rateOptions: ReadonlyArray<number>,                 // 할인율 후보(%), 오름차순, 0 포함
 *   meanCustomers: number,                              // λ_p
 *   maxRequiredDiscount: number,                        // R
 *   priceOf: (rate: number) => number,                  // 할인 가격(원)
 * }} input
 */
export function evaluateDiscountCandidates({ expiring, rateOptions, meanCustomers, maxRequiredDiscount, priceOf }) {
  if (!Number.isSafeInteger(expiring) || expiring < 0) throw new RangeError(`만료 예정 재고 오류: ${String(expiring)}`);
  if (!(maxRequiredDiscount > 0)) throw new RangeError(`필요 할인율 상한 오류: ${String(maxRequiredDiscount)}`);
  const rates = [...rateOptions].sort((a, b) => a - b);
  const candidates = rates.map((rate) => {
    if (rate === 0) return { rate, price: null, demandMean: 0, expectedSold: 0, expectedRevenue: 0 };
    const demandMean = meanCustomers * Math.min(1, rate / maxRequiredDiscount);
    const price = priceOf(rate);
    const expectedSold = expectedPoissonSales(expiring, demandMean);
    return { rate, price, demandMean, expectedSold, expectedRevenue: price * expectedSold };
  });
  let best = candidates.find((c) => c.rate === 0) ?? { rate: 0, price: null, demandMean: 0, expectedSold: 0, expectedRevenue: 0 };
  for (const c of candidates) if (c.expectedRevenue > best.expectedRevenue + DISCOUNT_SCORE_TOLERANCE) best = c;
  return { best, candidates };
}
