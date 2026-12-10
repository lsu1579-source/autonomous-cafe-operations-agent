/**
 * 적응형 에이전트의 수요 학습기 (관측 기반, 결정론적)
 *
 * ■ 모형: 상품 p, 날짜 i의 일반 매장 수요 D(p,i)의 평균 μ(p,i)를 곱셈형으로 둔다.
 *     log μ(p,i) = a_p + (s_요일 + d_p,요일) + (s_날씨 + d_p,날씨) + [시험기간이면] (s_시험 + d_p,시험)
 *   - a_p: 상품별 기본 수요(로그)
 *   - s_*: 모든 상품에 공통인 환경 효과(요일 7개, 날씨 4개, 시험기간 1개)
 *   - d_p,*: 상품별 편차(상품마다 12개)
 *   - 모수는 모두 77개(상품 5 + 공통 12 + 상품별 편차 60). 효과는 배율 exp(s + d)로 읽는다.
 *   요일·날씨·시험기간 효과를 우선 공통이라고 보고, 상품별 차이는 데이터가 충분히 보여 줄 때만 반영한다(부분 풀링).
 *   관측이 적은 환경(폭우, 시험기간)도 다른 상품의 관측을 함께 써서 덜 흔들린다.
 *
 * ■ 분산: Var[D] = μ + φ_p μ² (음이항 분포의 분산). φ_p는 상품별 과분산이다. μ가 클 때 √φ_p가 변동계수에 가까워지지만,
 *   포아송 항 μ가 있으므로 수요 분포의 변동계수 자체는 √φ_p보다 크다(√(1/μ + φ_p)).
 *
 * ■ 학습(정규화 회귀): 음이항 로그 가능도에 정규분포 사전분포(릿지 벌점)를 더한 사후 최빈값을 구한다.
 *     최소화 목적: Σ_i −ℓ(y_i; μ_i, φ_p) + ½ Σ_j λ_j (θ_j − m_j)²
 *     ℓ(y; μ, φ) = y·log(φμ / (1 + φμ)) − (1/φ)·log(1 + φμ)        (μ와 무관한 항 제외)
 *   - 사전분포 평균 m: a_p = log(개업 전 참고 판매량), 환경 효과 = 0(배율 1, "차이 없음")
 *   - 사전분포 정밀도 λ = 1/표준편차²: a_p는 baseLevelPriorSd, 공통 효과는 effectPriorSd, 상품별 편차는 effectPriorSd / 2
 *   - 풀이: 피셔 스코어링(가중 최소제곱 반복). θ ← θ + Δ,  (XᵀWX + Λ)Δ = Xᵀr − Λ(θ − m)
 *       W_i = μ_i / (1 + φ_p μ_i),  r_i = (y_i − μ_i) / (1 + φ_p μ_i)
 *     목적함수가 줄지 않으면 보폭을 절반으로 줄인다. 목적함수가 볼록하므로 해는 하나다.
 *   - 매일 새 관측 하루치를 자료에 더하고, 전날 해에서 출발해 다시 푼다(같은 기록은 한 번만 자료에 들어간다).
 *   - 과분산: φ_p = (n₀·φ₀ + Σ_정상관측 ((y − μ̂)² − μ̂) / μ̂²) / (n₀ + 정상관측 수),  φ₀ = initialCv², n₀ = 7일.
 *     μ̂는 새 기록을 더하기 직전의 모수로 계산한다. [0.0025, 1] 범위로 자른다. 품절 관측은 분산 추정에 쓰지 않는다.
 *     하루를 배울 때 순서: 자료 추가 → φ 갱신 → 그 φ로 θ 다시 풀기.
 *
 * ■ 예측: μ = exp(xᵀθ), 예측 분산 σ² = μ + φ_p μ² + μ²·(xᵀH⁻¹x)
 *   마지막 항은 모수 불확실성(H = XᵀWX + Λ)이다. 관측이 적거나 처음 보는 환경일수록 예측이 넓어진다.
 *
 * ■ 품절(재고 고갈) 관측의 처리 — 실제로 관측한 정보만 쓴다.
 *   - 고갈이 관측되지 않은 날: 판매량 = 수요 관측값
 *   - 고갈이 관측되고 판매량 > 0: 판매량은 수요의 하한이다. 보정을 켜면 그날 환경의 예측 분포(그날 기록을 배우기 전 모형)로
 *       y* = min( E[D | D ≥ 판매량], 판매량 × (1 + maxStockoutUplift) )
 *     를 수요 관측값으로 쓴다. E[D | D ≥ s] ≥ s이므로 판매량보다 낮게 보정하지 않고, D = s일 확률도 포함하므로
 *     "수요가 판매량보다 반드시 많았다"고 확정하지 않는다. 상한은 관측 하루의 보정 수요를 그날 판매량의 (1 + 상한)배 이하로
 *     제한한다. 같은 판매량의 연속 품절에서 보정이 쌓여 추정이 끝없이 커지는 것을 막지만, 판매량 자체가 계속 늘면
 *     예측도 그에 따라 늘 수 있다(예측 전체의 증가를 제한하지는 않는다).
 *     보정을 끄면 판매량을 그대로 수요로 배운다(나머지 학습은 같다).
 *   - 고갈이 관측되고 판매량 = 0(팔 재고가 없던 날): 수요에 관한 정보가 없으므로 학습하지 않는다(보정 설정과 무관).
 *     수요 0으로 배우지 않으므로 추정이 0으로 무너져 다시 관측할 기회를 잃는 일이 없다.
 *   - 학습 대상은 매장 정가 판매량(sold)뿐이다. 단체 주문 납품(groupDelivered)과 할인 판매(discountSold)는 쓰지 않는다.
 *
 * 이 모듈은 공개 설정(상품, 환경)만 import한다. 모듈 전역에는 상수만 두고, 학습 상태는 createDemandLearner가 만드는
 * 학습기 안에만 있다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { WEATHER_IDS, WEATHER_TYPES } from '../config/simulation.js';
import { conditionalMeanAtLeast, discreteNormal } from './distribution.js';

const P = PRODUCT_IDS.length;
/** 환경 효과 수: 요일 7 + 날씨 4 + 시험기간 1 */
const DOW_OFFSET = 0;
const WEATHER_OFFSET = 7;
const EXAM_OFFSET = 7 + WEATHER_IDS.length;
const EFFECTS = EXAM_OFFSET + 1;
const SHARED_OFFSET = P;
const DEVIATION_OFFSET = P + EFFECTS;
/** 모수 개수 = 5 + 12 + 60 = 77 */
export const PARAMETER_COUNT = P + EFFECTS + P * EFFECTS;

/** 과분산 사전분포의 가상 관측일 수 n₀ */
export const DISPERSION_PRIOR_DAYS = 7;
/** 과분산 φ의 허용 범위 (√φ = 0.05 ~ 1) */
export const MIN_DISPERSION = 0.0025;
export const MAX_DISPERSION = 1;
/** 상품별 편차의 사전 표준편차 = 공통 효과 사전 표준편차 × 이 비율 */
export const DEVIATION_SD_RATIO = 0.5;
const MAX_ITERATIONS = 60;
const TOLERANCE = 1e-10;

/** 공개 날씨 발생 확률 (예보 범위 밖 날짜의 날씨는 이 확률로 섞어 예측한다) */
export const WEATHER_PROBABILITIES = Object.freeze(Object.fromEntries(WEATHER_TYPES.map((w) => [w.id, w.probability])));

/** 환경 {dayOfWeek, weather, isExamPeriod}에 해당하는 효과 번호(0~11) 목록 */
function effectIndices({ dayOfWeek, weather, isExamPeriod }) {
  const w = WEATHER_IDS.indexOf(weather);
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6 || w < 0) {
    throw new RangeError(`알 수 없는 환경입니다: 요일 ${dayOfWeek}, 날씨 ${weather}`);
  }
  const list = [DOW_OFFSET + dayOfWeek, WEATHER_OFFSET + w];
  if (isExamPeriod) list.push(EXAM_OFFSET);
  return list;
}

/** 관측 하나의 특징 번호(모두 값 1): 기본 수요, 공통 효과, 상품별 편차 */
function featureIndices(p, env) {
  const effects = effectIndices(env);
  return [p, ...effects.map((e) => SHARED_OFFSET + e), ...effects.map((e) => DEVIATION_OFFSET + p * EFFECTS + e)];
}

/** 대칭 양의 정부호 행렬 A(n×n, 1차원 배열)의 촐레스키 분해 L (A = LLᵀ, 하삼각) */
function cholesky(A, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * n + j];
      for (let k = 0; k < j; k++) sum -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(sum > 0)) throw new Error('수요 학습 행렬이 양의 정부호가 아닙니다.');
        L[i * n + i] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j];
      }
    }
  }
  return L;
}

/** LLᵀx = b를 푼다 */
function choleskySolve(L, n, b) {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= L[i * n + k] * y[k];
    y[i] = sum / L[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= L[k * n + i] * x[k];
    x[i] = sum / L[i * n + i];
  }
  return x;
}

/** 음이항 로그 가능도 중 μ에 관한 항: y·log(φμ/(1+φμ)) − (1/φ)·log(1+φμ) */
export function negativeBinomialLogLikelihood(y, mu, phi) {
  return y * Math.log((phi * mu) / (1 + phi * mu)) - Math.log(1 + phi * mu) / phi;
}

/**
 * 수요 학습기를 만든다. 학습 상태(자료, 모수, 과분산)는 이 학습기 안에만 있다.
 * @param {{ referenceSales: Record<string, number>, baseLevelPriorSd: number, effectPriorSd: number,
 *           initialCv: number, stockoutCorrection: boolean, maxStockoutUplift: number }} settings
 */
export function createDemandLearner(settings) {
  const { referenceSales, baseLevelPriorSd, effectPriorSd, initialCv, stockoutCorrection, maxStockoutUplift } = settings;
  const n = PARAMETER_COUNT;
  const priorMean = new Float64Array(n);
  const priorPrecision = new Float64Array(n);
  for (let p = 0; p < P; p++) {
    const ref = referenceSales[PRODUCT_IDS[p]];
    if (!(Number.isFinite(ref) && ref > 0)) throw new RangeError(`참고 판매량은 양수여야 합니다: ${PRODUCT_IDS[p]} ${ref}`);
    priorMean[p] = Math.log(ref);
    priorPrecision[p] = 1 / baseLevelPriorSd ** 2;
  }
  for (let e = 0; e < EFFECTS; e++) priorPrecision[SHARED_OFFSET + e] = 1 / effectPriorSd ** 2;
  for (let j = DEVIATION_OFFSET; j < n; j++) priorPrecision[j] = 1 / (effectPriorSd * DEVIATION_SD_RATIO) ** 2;

  const priorDispersion = initialCv ** 2;
  const theta = Float64Array.from(priorMean);
  const dispersion = new Array(P).fill(priorDispersion);
  /** 학습 자료: { p, features, y, sold, status, day } */
  const observations = [];
  /** 마지막으로 배운 운영일 (-1 = 아직 없음) */
  let learnedThroughDay = Number.NEGATIVE_INFINITY;
  /** H = XᵀWX + Λ의 촐레스키 분해 (예측 분산용). 자료가 없을 때는 사전분포 정밀도 Λ(대각)다. */
  let hessianFactor = choleskyOfDiagonal(priorPrecision, n);
  const counts = PRODUCT_IDS.map(() => ({ observed: 0, censored: 0, corrected: 0, noStock: 0 }));

  function linearPredictor(features) {
    let eta = 0;
    for (const j of features) eta += theta[j];
    return eta;
  }

  function objective(th) {
    let value = 0;
    for (const o of observations) {
      let eta = 0;
      for (const j of o.features) eta += th[j];
      value -= negativeBinomialLogLikelihood(o.y, Math.exp(eta), dispersion[o.p]);
    }
    for (let j = 0; j < n; j++) value += 0.5 * priorPrecision[j] * (th[j] - priorMean[j]) ** 2;
    return value;
  }

  /** 현재 θ에서 H = XᵀWX + Λ와 기울기 g = Xᵀr − Λ(θ − m) */
  function hessianAndGradient() {
    const H = new Float64Array(n * n);
    const g = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      H[j * n + j] = priorPrecision[j];
      g[j] = -priorPrecision[j] * (theta[j] - priorMean[j]);
    }
    for (const o of observations) {
      const mu = Math.exp(linearPredictor(o.features));
      const phi = dispersion[o.p];
      const w = mu / (1 + phi * mu);
      const r = (o.y - mu) / (1 + phi * mu);
      for (const a of o.features) {
        g[a] += r;
        for (const b of o.features) H[a * n + b] += w;
      }
    }
    return { H, g };
  }

  /** 피셔 스코어링으로 사후 최빈값을 구한다. */
  function fit() {
    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
      const { H, g } = hessianAndGradient();
      const L = cholesky(H, n);
      const delta = choleskySolve(L, n, g);
      const before = objective(theta);
      let step = 1;
      let candidate = theta.map((v, j) => v + delta[j]);
      while (objective(candidate) > before + 1e-12 && step > 1e-8) {
        step /= 2;
        candidate = theta.map((v, j) => v + step * delta[j]);
      }
      theta.set(candidate);
      let maxStep = 0;
      for (let j = 0; j < n; j++) maxStep = Math.max(maxStep, Math.abs(step * delta[j]));
      if (maxStep < TOLERANCE) break;
    }
    hessianFactor = cholesky(hessianAndGradient().H, n);
  }

  /** 정상 관측(품절 아님)의 잔차로 상품별 과분산 φ를 갱신한다. */
  function updateDispersion() {
    for (let p = 0; p < P; p++) {
      let sum = priorDispersion * DISPERSION_PRIOR_DAYS;
      let count = DISPERSION_PRIOR_DAYS;
      for (const o of observations) {
        if (o.p !== p || o.status !== 'observed') continue;
        const mu = Math.exp(linearPredictor(o.features));
        sum += ((o.y - mu) ** 2 - mu) / mu ** 2;
        count += 1;
      }
      dispersion[p] = Math.min(MAX_DISPERSION, Math.max(MIN_DISPERSION, sum / count));
    }
  }

  /**
   * 한 상품, 한 환경의 매장 수요 예측.
   * @returns {{ mean: number, sd: number, logVariance: number, dispersion: number,
   *            multipliers: { base: number, dayOfWeek: number, weather: number, exam: number } }}
   */
  function predict(productId, env) {
    const p = productIndex(productId);
    const features = featureIndices(p, env);
    const mean = Math.exp(linearPredictor(features));
    const x = new Float64Array(n);
    for (const j of features) x[j] += 1;
    const z = choleskySolve(hessianFactor, n, x);
    let logVariance = 0;
    for (const j of features) logVariance += z[j];
    const phi = dispersion[p];
    const variance = mean + phi * mean ** 2 + mean ** 2 * logVariance;
    return { mean, sd: Math.sqrt(variance), logVariance, dispersion: phi, multipliers: displayMultipliers(p, env) };
  }

  /**
   * 설명용 배율. 기본 수요와 효과를 나누는 방법은 하나로 정해지지 않으므로(수준 이동을 기본 수요와 효과가 나눠 가짐),
   * 화면에는 "평균적인 요일·날씨 기준 수요 × 상대 배율"로 바꿔 보여 준다. 곱은 예측 평균과 같다.
   *   요일 배율 = exp(요일 효과 − 7개 요일 효과의 평균)
   *   날씨 배율 = exp(날씨 효과 − 공개 날씨 확률로 가중한 평균)
   *   기본 = exp(a_p + 요일 효과 평균 + 날씨 효과 가중 평균),  시험 배율 = exp(시험 효과) (시험기간이 아닐 때 1)
   */
  function displayMultipliers(p, env) {
    const effect = (e) => theta[SHARED_OFFSET + e] + theta[DEVIATION_OFFSET + p * EFFECTS + e];
    let dowMean = 0;
    for (let k = 0; k < 7; k++) dowMean += effect(DOW_OFFSET + k) / 7;
    let weatherMean = 0;
    WEATHER_IDS.forEach((w, k) => {
      weatherMean += WEATHER_PROBABILITIES[w] * effect(WEATHER_OFFSET + k);
    });
    return {
      base: Math.exp(theta[p] + dowMean + weatherMean),
      dayOfWeek: Math.exp(effect(DOW_OFFSET + env.dayOfWeek) - dowMean),
      weather: Math.exp(effect(WEATHER_OFFSET + WEATHER_IDS.indexOf(env.weather)) - weatherMean),
      exam: env.isExamPeriod ? Math.exp(effect(EXAM_OFFSET)) : 1,
    };
  }

  /**
   * 날씨를 모르는 날의 예측: 공개 날씨 확률로 섞은 분포의 평균과 표준편차.
   *   평균 = Σ π_w μ_w,  분산 = Σ π_w (σ_w² + μ_w²) − 평균²
   */
  function predictWithUnknownWeather(productId, { dayOfWeek, isExamPeriod }) {
    let mean = 0;
    let second = 0;
    for (const weather of WEATHER_IDS) {
      const pi = WEATHER_PROBABILITIES[weather];
      const f = predict(productId, { dayOfWeek, weather, isExamPeriod });
      mean += pi * f.mean;
      second += pi * (f.sd ** 2 + f.mean ** 2);
    }
    return { mean, sd: Math.sqrt(Math.max(0, second - mean ** 2)) };
  }

  /**
   * 공개 운영 기록 하루치를 배운다. 이미 배운 날짜(learnedThroughDay 이하)는 무시한다(중복 학습 방지).
   * @returns {null | Record<string, { status: string, sold: number, learnedDemand: number | null }>}
   */
  function learnRecord(record) {
    if (!(record.day > learnedThroughDay)) return null;
    const env = { dayOfWeek: record.dayOfWeek, weather: record.weather, isExamPeriod: record.isExamPeriod };
    const outcome = {};
    const added = [];
    for (let p = 0; p < P; p++) {
      const id = PRODUCT_IDS[p];
      const sold = record.sold[id];
      if (!(Number.isSafeInteger(sold) && sold >= 0)) throw new RangeError(`${record.day}일차 ${id} 판매량 오류: ${sold}`);
      const stockout = record.stockout[id] === true;
      let status;
      let y = sold;
      if (stockout && sold === 0) {
        status = 'no-stock';
        counts[p].noStock += 1;
        outcome[id] = { status, sold, learnedDemand: null };
        continue;
      }
      if (stockout && stockoutCorrection) {
        // 그날 기록을 배우기 전 모형으로 본 그날 환경의 예측 분포
        const f = predict(id, env);
        const conditional = conditionalMeanAtLeast(discreteNormal(f.mean, f.sd).pmf, sold);
        y = Math.max(sold, Math.min(conditional, sold * (1 + maxStockoutUplift)));
        status = 'censored-corrected';
        counts[p].censored += 1;
        counts[p].corrected += 1;
      } else if (stockout) {
        status = 'censored-raw';
        counts[p].censored += 1;
      } else {
        status = 'observed';
        counts[p].observed += 1;
      }
      added.push({ p, features: featureIndices(p, env), y, sold, status, day: record.day });
      outcome[id] = { status, sold, learnedDemand: y };
    }
    observations.push(...added);
    learnedThroughDay = record.day;
    // 과분산을 먼저 갱신(직전 모수 기준 잔차)한 뒤 그 φ로 다시 푼다. 그래서 저장된 (θ, φ)는 항상 목적함수의 최적 조건을 만족한다.
    updateDispersion();
    fit();
    return outcome;
  }

  /** 공개 운영 기록 배열에서 아직 배우지 않은 날짜만 날짜순으로 배운다. */
  function learnHistory(history) {
    const fresh = history.filter((r) => r.day > learnedThroughDay).sort((a, b) => a.day - b.day);
    const outcomes = [];
    for (const record of fresh) {
      const outcome = learnRecord(record);
      if (outcome) outcomes.push({ day: record.day, outcome });
    }
    return outcomes;
  }

  return Object.freeze({
    learnRecord,
    learnHistory,
    predict,
    predictWithUnknownWeather,
    /** 현재 학습 상태 요약 (화면 설명·테스트용 복사본) */
    snapshot() {
      return {
        learnedThroughDay: Number.isFinite(learnedThroughDay) ? learnedThroughDay : null,
        observationCount: observations.length,
        theta: Array.from(theta),
        dispersion: [...dispersion],
        counts: counts.map((c) => ({ ...c })),
      };
    },
    /** 학습 자료 복사본 (테스트에서 목적함수를 따로 계산해 검증할 때 쓴다) */
    observations() {
      return observations.map((o) => ({ ...o, features: [...o.features] }));
    },
  });
}

function productIndex(productId) {
  const p = PRODUCT_IDS.indexOf(productId);
  if (p < 0) throw new RangeError(`알 수 없는 상품 id: ${productId}`);
  return p;
}

/** 대각 행렬의 촐레스키 분해 */
function choleskyOfDiagonal(diagonal, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) L[i * n + i] = Math.sqrt(diagonal[i]);
  return L;
}

/** 테스트용: 모수 배치 정보 */
export const PARAMETER_LAYOUT = Object.freeze({
  products: P,
  effects: EFFECTS,
  sharedOffset: SHARED_OFFSET,
  deviationOffset: DEVIATION_OFFSET,
  dayOfWeekOffset: DOW_OFFSET,
  weatherOffset: WEATHER_OFFSET,
  examOffset: EXAM_OFFSET,
});
