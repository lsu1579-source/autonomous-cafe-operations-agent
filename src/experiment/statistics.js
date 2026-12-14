/**
 * 실험 결과 통계 (순수 함수, DOM·Node 비의존: 향후 웹 UI에서도 재사용)
 *
 * - 평균: 산술 평균. 빈 목록이면 null.
 * - 표준편차: 표본 표준편차(분모 n − 1). 값이 2개 미만이면 null.
 * - 중앙값: 정렬 후 가운데 값(짝수 개면 가운데 두 값의 평균).
 * - 비율은 두 가지를 구분한다.
 *   - 합산 비율 pooledRatio: Σ분자 / Σ분모 (주요 평가에 쓴다). Σ분모 = 0이면 null.
 *   - 시드별 비율 평균 meanOfRatios: 각 시드의 비율(분모 0이면 null)을 구한 뒤, null을 빼고 평균(참고용).
 *     포함한 시드 수와 제외한 시드 수도 돌려준다. 분모가 0인 시드를 0이나 1로 바꾸지 않는다.
 * - 백분위수 percentile: 선형 보간(Hyndman–Fan 7형, R·NumPy 기본값). 정렬된 값 x₀ ≤ … ≤ x_{n−1}에서
 *   h = (n − 1)·p, 값 = x_⌊h⌋ + (h − ⌊h⌋)·(x_⌊h⌋+1 − x_⌊h⌋).
 * - 부트스트랩 bootstrapMeanInterval: 대응 차이(시드별 차이)를 단위로 복원 추출해 평균을 B번 계산하고,
 *   그 분포의 (1 − level)/2, (1 + level)/2 백분위수(위 선형 보간)를 신뢰구간으로 쓴다(백분위수 부트스트랩).
 *   난수는 시뮬레이션과 별개인 고정 평가용 스트림 deriveRng('evaluation-bootstrap', stream)을 쓴다.
 *   재표집 순서: 반복마다 n번 floor(u × n)으로 인덱스를 뽑는다. 시뮬레이션 결과와 운영 결정에는 영향이 없다.
 *   이 신뢰구간은 시뮬레이션 모형 안의 확률적 변동에 대한 보조 통계이며, 실제 카페 성과를 증명하지 않는다.
 */
import { deriveRng } from '../sim/random.js';

/** 숫자 목록 검사: 배열, 빈 항목 없음, 모든 항목이 유한한 수 */
export function assertNumberList(values, label = '값 목록') {
  if (!Array.isArray(values)) throw new TypeError(`${label}은 배열이어야 합니다.`);
  for (let i = 0; i < values.length; i++) {
    if (!(i in values)) throw new TypeError(`${label} ${i}번째 항목이 비어 있습니다(희소 배열).`);
    if (typeof values[i] !== 'number' || !Number.isFinite(values[i])) {
      throw new TypeError(`${label} ${i}번째 항목은 유한한 수여야 합니다: ${String(values[i])}`);
    }
  }
  return values;
}

export function sum(values) {
  assertNumberList(values);
  let s = 0;
  for (const v of values) s += v;
  return s;
}

export function mean(values) {
  assertNumberList(values);
  return values.length === 0 ? null : sum(values) / values.length;
}

/** 표본 표준편차 (n − 1). 값이 2개 미만이면 null */
export function sampleStandardDeviation(values) {
  assertNumberList(values);
  if (values.length < 2) return null;
  const m = mean(values);
  let ss = 0;
  for (const v of values) ss += (v - m) ** 2;
  return Math.sqrt(ss / (values.length - 1));
}

export function median(values) {
  assertNumberList(values);
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function minimum(values) {
  assertNumberList(values);
  return values.length === 0 ? null : Math.min(...values);
}

export function maximum(values) {
  assertNumberList(values);
  return values.length === 0 ? null : Math.max(...values);
}

/** 평균·합계·표준편차·최솟값·중앙값·최댓값 */
export function describe(values) {
  assertNumberList(values);
  return Object.freeze({
    count: values.length,
    sum: sum(values),
    mean: mean(values),
    standardDeviation: sampleStandardDeviation(values),
    min: minimum(values),
    median: median(values),
    max: maximum(values),
  });
}

/** 분모가 0이면 null */
export function safeRatio(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) throw new TypeError('비율의 분자와 분모는 유한한 수여야 합니다.');
  return denominator === 0 ? null : numerator / denominator;
}

/** 합산 비율 Σ분자 / Σ분모 */
export function pooledRatio(numerators, denominators) {
  assertNumberList(numerators, '분자 목록');
  assertNumberList(denominators, '분모 목록');
  if (numerators.length !== denominators.length) throw new RangeError('분자와 분모의 개수가 다릅니다.');
  return safeRatio(sum(numerators), sum(denominators));
}

/**
 * 시드별 비율의 평균 (분모 0인 시드는 null로 두고 평균에서 뺀다)
 * @returns {{ mean: number | null, includedSeeds: number, excludedSeeds: number }}
 */
export function meanOfRatios(numerators, denominators) {
  assertNumberList(numerators, '분자 목록');
  assertNumberList(denominators, '분모 목록');
  if (numerators.length !== denominators.length) throw new RangeError('분자와 분모의 개수가 다릅니다.');
  const ratios = [];
  for (let i = 0; i < numerators.length; i++) {
    const r = safeRatio(numerators[i], denominators[i]);
    if (r !== null) ratios.push(r);
  }
  return Object.freeze({ mean: mean(ratios), includedSeeds: ratios.length, excludedSeeds: numerators.length - ratios.length });
}

/** 선형 보간 백분위수 (Hyndman–Fan 7형). p ∈ [0, 1] */
export function percentile(values, p) {
  assertNumberList(values);
  if (values.length === 0) return null;
  if (!(typeof p === 'number' && p >= 0 && p <= 1)) throw new RangeError(`백분위 p는 0 이상 1 이하여야 합니다: ${String(p)}`);
  const s = [...values].sort((a, b) => a - b);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  return lo + 1 < s.length ? s[lo] + (h - lo) * (s[lo + 1] - s[lo]) : s[lo];
}

export const BOOTSTRAP_SEED = 'evaluation-bootstrap';
export const BOOTSTRAP_RESAMPLES = 10_000;
export const BOOTSTRAP_LEVEL = 0.95;

/**
 * 평균의 백분위수 부트스트랩 신뢰구간.
 * @param {number[]} values 대응 차이(시드별 차이)
 * @param {{ resamples?: number, level?: number, stream?: string }} [options]
 */
export function bootstrapMeanInterval(values, { resamples = BOOTSTRAP_RESAMPLES, level = BOOTSTRAP_LEVEL, stream = 'paired-difference' } = {}) {
  assertNumberList(values, '부트스트랩 값 목록');
  if (!(Number.isSafeInteger(resamples) && resamples >= 1)) throw new RangeError('재표집 횟수는 1 이상 정수여야 합니다.');
  if (!(level > 0 && level < 1)) throw new RangeError('신뢰수준은 0과 1 사이여야 합니다.');
  if (typeof stream !== 'string' || stream === '') throw new TypeError('난수 스트림 이름이 필요합니다.');
  const n = values.length;
  if (n === 0) return null;
  const rng = deriveRng(BOOTSTRAP_SEED, stream);
  const means = new Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rng.next() * n)];
    means[b] = s / n;
  }
  return Object.freeze({
    method: 'percentile-bootstrap',
    percentileMethod: 'linear-interpolation (Hyndman-Fan type 7)',
    resamples,
    level,
    seed: BOOTSTRAP_SEED,
    stream,
    estimate: mean(values),
    lower: percentile(means, (1 - level) / 2),
    upper: percentile(means, (1 + level) / 2),
  });
}
