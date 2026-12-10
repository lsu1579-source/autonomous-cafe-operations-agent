/**
 * 적응형 에이전트의 수요 분포 도구 (순수 계산)
 *
 * 수요는 0 이상 정수이므로, 평균 μ와 표준편차 σ의 정규분포를 정수 단위로 나눈 "이산화 정규분포"로 다룬다.
 *   P(D = 0) = Φ((0.5 − μ) / σ)                       (0 아래 확률은 0개에 모은다)
 *   P(D = k) = Φ((k + 0.5 − μ) / σ) − Φ((k − 0.5 − μ) / σ),  1 ≤ k < K
 *   P(D = K) = 1 − Φ((K − 0.5 − μ) / σ),              K = max(1, ceil(μ + 6σ))
 * 확률의 합은 정확히 1이다(누적 확률의 차이를 더하므로).
 *
 * 이 모듈은 다른 모듈을 import하지 않는다.
 */

/** 표준편차 하한. 0에 가까운 표준편차로 분포가 한 점에 몰리는 것을 막는다. */
export const MIN_DEMAND_SD = 0.5;
/** 분포를 자르는 표준편차 배수 */
export const SUPPORT_SD = 6;

/**
 * 상보 오차 함수 erfc(x). Numerical Recipes의 체비쇼프 근사(상대 오차 1.2 × 10⁻⁷ 이하).
 * 결정론적인 순수 함수다.
 */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** 표준정규분포 누적확률 Φ(x) */
export function normalCdf(x) {
  return 0.5 * erfc(-x / Math.SQRT2);
}

/**
 * 이산화 정규분포
 * @param {number} mean 평균(0 이상)
 * @param {number} sd 표준편차 (MIN_DEMAND_SD보다 작으면 하한을 쓴다)
 * @returns {{ mean: number, sd: number, pmf: number[] }} pmf[k] = P(D = k)
 */
export function discreteNormal(mean, sd) {
  if (!(Number.isFinite(mean) && mean >= 0 && Number.isFinite(sd) && sd >= 0)) {
    throw new RangeError(`수요 분포의 평균과 표준편차는 0 이상의 유한한 수여야 합니다: ${mean}, ${sd}`);
  }
  const s = Math.max(sd, MIN_DEMAND_SD);
  const max = Math.max(1, Math.ceil(mean + SUPPORT_SD * s));
  const pmf = [];
  let previous = 0;
  for (let k = 0; k < max; k++) {
    const cdf = normalCdf((k + 0.5 - mean) / s);
    pmf.push(Math.max(0, cdf - previous));
    previous = Math.max(previous, cdf);
  }
  pmf.push(Math.max(0, 1 - previous));
  return { mean, sd: s, pmf };
}

/** 분포의 평균 Σ k·P(k) */
export function pmfMean(pmf) {
  let sum = 0;
  for (let k = 0; k < pmf.length; k++) sum += k * pmf[k];
  return sum;
}

/**
 * 하한 조건부 기대값 E[D | D ≥ lower]. 품절일 수요 보정에 쓴다.
 * 결과는 항상 lower 이상이다. 분포에서 lower 이상일 확률이 사실상 0이면 lower를 돌려준다
 * (관측한 판매량보다 큰 수요를 추정할 근거가 없으므로 판매량을 그대로 쓴다).
 * @param {number[]} pmf
 * @param {number} lower 0 이상 정수
 */
export function conditionalMeanAtLeast(pmf, lower) {
  let mass = 0;
  let weighted = 0;
  for (let k = lower; k < pmf.length; k++) {
    mass += pmf[k];
    weighted += k * pmf[k];
  }
  if (mass < 1e-12) return lower;
  return Math.max(lower, weighted / mass);
}

/**
 * 생존 함수의 누적합: C[k] = Σ_{i=1..k} P(X ≥ i), C[0] = 0. 길이는 pmf.length + 1이고, 그 뒤로는 C가 일정하다.
 * E[min(n, (X − o)⁺)] = C[o + n] − C[o] 계산에 쓴다(o, n은 0 이상 정수).
 */
export function survivalPrefix(pmf) {
  const n = pmf.length;
  const tail = new Array(n + 1).fill(0); // tail[k] = P(X ≥ k)
  for (let k = n - 1; k >= 0; k--) tail[k] = tail[k + 1] + pmf[k];
  const prefix = [0];
  for (let k = 1; k <= n; k++) prefix.push(prefix[k - 1] + tail[k]);
  return prefix;
}

/** survivalPrefix 결과에서 C[k]를 읽는다(범위를 넘으면 마지막 값). */
export function prefixAt(prefix, k) {
  return prefix[Math.min(k, prefix.length - 1)];
}
