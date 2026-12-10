import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, PRODUCT_IDS } from '../src/config/products.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { getDayOfWeek, getExamPeriod } from '../src/config/simulation.js';
import { MAX_ORDER_QUANTITY, MAX_REASON_LENGTH, validateDecision } from '../src/sim/decision.js';
import {
  MIN_DEMAND_SD,
  conditionalMeanAtLeast,
  discreteNormal,
  normalCdf,
  pmfMean,
  survivalPrefix,
} from '../src/agent/distribution.js';
import { createDemandLearner } from '../src/agent/demandLearner.js';
import { evaluateOrderCandidates, futureDemandDistribution } from '../src/agent/orderEvaluator.js';
import {
  ADAPTIVE_AGENT_DEFAULTS,
  ADAPTIVE_AGENT_ID,
  ADAPTIVE_AGENT_NO_CORRECTION_ID,
  createAdaptiveAgent,
} from '../src/agent/adaptiveAgent.js';

// ── 독립 참조 계산 (구현 함수를 쓰지 않는다) ─────────────────────

/** 표준정규 누적확률: 밀도 함수를 심프슨 공식으로 적분 (구현의 erfc 근사와 독립) */
function refPhi(x) {
  if (x < 0) return 1 - refPhi(-x);
  const pdf = (t) => Math.exp(-t * t / 2) / Math.sqrt(2 * Math.PI);
  const n = 2000;
  const h = x / n;
  let s = pdf(0) + pdf(x);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * pdf(i * h);
  return 0.5 + (s * h) / 3;
}

/** 이산화 정규분포 (정의 그대로) */
function refPmf(mean, sd) {
  const s = Math.max(sd, 0.5);
  const max = Math.max(1, Math.ceil(mean + 6 * s));
  const pmf = [refPhi((0.5 - mean) / s)];
  for (let k = 1; k < max; k++) pmf.push(refPhi((k + 0.5 - mean) / s) - refPhi((k - 0.5 - mean) / s));
  pmf.push(1 - refPhi((max - 0.5 - mean) / s));
  return pmf;
}

const refConditionalMean = (pmf, lower) => {
  let mass = 0;
  let sum = 0;
  for (let k = lower; k < pmf.length; k++) {
    mass += pmf[k];
    sum += k * pmf[k];
  }
  return mass < 1e-12 ? lower : sum / mass;
};

/** 발주 후보 기대이익의 무차별 대입 계산: d(다음 날 수요)와 x(이후 기간 수요)를 모두 돌며 판매 수량을 직접 센다. */
function refExpectedProfit({ price, cost, arrivalDay, lots, groupDemand, demandPmf, futurePmf }, q) {
  let value = 0;
  demandPmf.forEach((pd, d) => {
    if (pd === 0) return;
    let need = groupDemand + d;
    let carried = 0;
    for (const lot of lots) {
      const used = Math.min(lot.quantity, need);
      need -= used;
      if (lot.expiryDay > arrivalDay) carried += lot.quantity - used;
    }
    const soldNow = Math.min(q, need);
    const left = q - soldNow;
    let later = 0;
    if (futurePmf && left > 0) futurePmf.forEach((px, x) => (later += px * Math.min(left, Math.max(0, x - carried))));
    value += pd * (price * soldNow + cost * later);
  });
  return value - cost * q;
}

const close = (actual, expected, tol, msg) => assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} ${actual} ≠ ${expected}`);
const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
const falses = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, false]));
const LEARNER_SETTINGS = Object.freeze({ referenceSales: OPENING_REFERENCE_SALES, ...ADAPTIVE_AGENT_DEFAULTS });
const learner = (overrides = {}) => createDemandLearner({ ...LEARNER_SETTINGS, ...overrides });
const SUNNY_MON = Object.freeze({ dayOfWeek: 0, weather: 'sunny', isExamPeriod: false });

/** 공개 운영 기록 하루치 (학습기가 읽는 항목 + 학습에서 빼야 하는 단체·할인 항목) */
function rec(day, sold, { stockout = {}, weather = 'sunny', dayOfWeek = getDayOfWeek(day), isExamPeriod = getExamPeriod(day) !== null, groupDelivered = {}, discountSold = {} } = {}) {
  return {
    day,
    dayOfWeek,
    weather,
    isExamPeriod,
    sold: { ...OPENING_REFERENCE_SALES, ...sold },
    stockout: { ...falses(), ...stockout },
    groupDelivered: { ...zeros(), ...groupDelivered },
    discountSold: { ...zeros(), ...discountSold },
  };
}

// ── 수요 분포 ─────────────────────────────────────────────

test('분포: 정규 누적확률 근사가 독립 적분값과 2×10⁻⁷ 이내로 같다', () => {
  for (const x of [-4, -1.96, -1, -0.5, 0, 0.3, 1, 1.5, 2.5, 4]) close(normalCdf(x), refPhi(x), 2e-7, `Φ(${x})`);
  close(normalCdf(0), 0.5, 2e-7);
  close(normalCdf(1), 0.8413447461, 2e-7);
});

test('분포: 이산화 정규분포는 정의대로 계산되고 확률의 합은 1이다', () => {
  const { pmf, sd } = discreteNormal(2, 1);
  assert.equal(sd, 1);
  assert.equal(pmf.length, 9, 'K = ceil(2 + 6) = 8 → 0~8');
  // 손 계산: P0 = Φ(−1.5) = 0.0668072, P1 = Φ(−0.5) − Φ(−1.5) = 0.2417303, P2 = Φ(0.5) − Φ(−0.5) = 0.3829249
  close(pmf[0], 0.0668072, 1e-6);
  close(pmf[1], 0.2417303, 1e-6);
  close(pmf[2], 0.3829249, 1e-6);
  close(pmf[3], 0.2417303, 1e-6);
  const ref = refPmf(2, 1);
  pmf.forEach((p, k) => close(p, ref[k], 3e-7, `k=${k}`));
  close(pmf.reduce((s, p) => s + p, 0), 1, 1e-12);
  // 표준편차 하한과 잘못된 입력
  assert.equal(discreteNormal(3, 0).sd, MIN_DEMAND_SD);
  assert.equal(discreteNormal(0, 0).pmf.length, 4, '평균 0, 표준편차 하한 0.5: K = max(1, ceil(0 + 6 × 0.5)) = 3 → 0~3');
  for (const bad of [[-1, 1], [1, -1], [NaN, 1], [1, Infinity]]) assert.throws(() => discreteNormal(...bad), RangeError);
});

test('분포: 하한 조건부 기대값과 생존 함수 누적합 (손 계산)', () => {
  const pmf = [0.2, 0.3, 0.5];
  // E[D | D ≥ 1] = (1×0.3 + 2×0.5) / 0.8 = 1.625
  close(conditionalMeanAtLeast(pmf, 1), 1.625, 1e-12);
  assert.equal(conditionalMeanAtLeast(pmf, 0), 0.3 + 1.0);
  assert.equal(conditionalMeanAtLeast(pmf, 5), 5, '하한 이상일 확률이 0이면 하한 그대로');
  for (let s = 0; s <= 3; s++) assert.ok(conditionalMeanAtLeast(pmf, s) >= s);
  // tail: P(X≥1)=0.8, P(X≥2)=0.5, P(X≥3)=0 → C = [0, 0.8, 1.3, 1.3]
  const c = survivalPrefix(pmf);
  assert.deepEqual(c.map((v) => Math.round(v * 1e12) / 1e12), [0, 0.8, 1.3, 1.3]);
});

// ── 수요 학습 ─────────────────────────────────────────────

test('학습: 판매 기록이 없으면 모든 상품이 공통 초기 참고 판매량에서 출발하고, 불확실성이 크다', () => {
  const l = learner();
  for (const id of PRODUCT_IDS) {
    const ref = OPENING_REFERENCE_SALES[id];
    for (const env of [SUNNY_MON, { dayOfWeek: 6, weather: 'storm', isExamPeriod: false }]) {
      const f = l.predict(id, env);
      close(f.mean, ref, 1e-9, id);
      // 모수 불확실성(로그 분산) = 0.3² + (0.2² + 0.1²) × 2 = 0.19 (시험기간이면 + 0.05 = 0.24)
      close(f.logVariance, 0.19, 1e-12);
      close(f.sd, Math.sqrt(ref + 0.09 * ref ** 2 + 0.19 * ref ** 2), 1e-9, `${id} 표준편차`);
      assert.deepEqual(f.multipliers, { base: f.multipliers.base, dayOfWeek: 1, weather: 1, exam: 1 });
      close(f.multipliers.base, ref, 1e-9);
    }
    close(l.predict(id, { ...SUNNY_MON, isExamPeriod: true }).logVariance, 0.24, 1e-12);
  }
  close(l.predict('cookie', SUNNY_MON).sd, 12.5507, 1e-4, '쿠키 손 계산: √(22 + 0.28 × 484) = √157.52');
  assert.deepEqual(l.snapshot().dispersion, [0.09, 0.09, 0.09, 0.09, 0.09]);
});

test('학습: 새 판매 기록에 따라 추정이 판매량 쪽으로 움직이고, 많이 팔릴수록 더 크게 추정한다', () => {
  const estimates = [10, 22, 30, 40].map((sold) => {
    const l = learner();
    l.learnRecord(rec(0, { cookie: sold }));
    return l.predict('cookie', SUNNY_MON).mean;
  });
  close(estimates[1], 22, 1e-6, '참고값과 같으면 그대로');
  assert.ok(estimates[0] > 10 && estimates[0] < 22, `${estimates[0]}`);
  assert.ok(estimates[2] > 22 && estimates[2] < 30, `${estimates[2]}`);
  assert.ok(estimates[3] > estimates[2] && estimates[3] < 40);
});

test('학습: 정규화 회귀의 해가 목적함수의 최적 조건을 만족한다 (독립 계산한 기울기 ≈ 0)', () => {
  const l = learner();
  const records = [];
  for (let day = 0; day < 12; day++) {
    const weather = ['sunny', 'rain', 'cloudy', 'storm'][day % 4];
    const sold = { sandwich: 15 + (day % 5) * 2, bagel: 9 + (day % 3), cake: day % 4, pudding: 7, cookie: 30 - day };
    const stockout = day % 3 === 0 ? { cookie: true } : day === 5 ? { cake: true } : {};
    records.push(rec(day, sold, { weather, stockout }));
  }
  l.learnHistory(records);
  const { theta, dispersion } = l.snapshot();
  const obs = l.observations();
  // 특징 번호를 테스트에서 따로 만든다: 기본 p, 공통 5+e, 상품별 편차 17+12p+e (e: 요일 0~6, 날씨 7~10, 시험 11)
  const weatherIndex = { sunny: 0, cloudy: 1, rain: 2, storm: 3 };
  const features = (p, r) => {
    const e = [r.dayOfWeek, 7 + weatherIndex[r.weather], ...(r.isExamPeriod ? [11] : [])];
    return [p, ...e.map((x) => 5 + x), ...e.map((x) => 17 + 12 * p + x)];
  };
  const priorMean = theta.map((_, j) => (j < 5 ? Math.log(OPENING_REFERENCE_SALES[PRODUCT_IDS[j]]) : 0));
  const precision = theta.map((_, j) => (j < 5 ? 1 / 0.09 : j < 17 ? 1 / 0.04 : 1 / 0.01));
  const rows = obs.map((o) => ({ p: o.p, y: o.y, x: features(o.p, records.find((r) => r.day === o.day)) }));
  const gradient = theta.map((t, j) => -precision[j] * (t - priorMean[j]));
  for (const r of rows) {
    const mu = Math.exp(r.x.reduce((s, j) => s + theta[j], 0));
    for (const j of r.x) gradient[j] += (r.y - mu) / (1 + dispersion[r.p] * mu);
  }
  assert.ok(Math.max(...gradient.map(Math.abs)) < 1e-6, `기울기 ${Math.max(...gradient.map(Math.abs))}`);
  // 목적함수: −Σ[y log(φμ/(1+φμ)) − log(1+φμ)/φ] + ½Σλ(θ−m)²
  const objective = (th) => {
    let v = 0;
    for (const r of rows) {
      const mu = Math.exp(r.x.reduce((s, j) => s + th[j], 0));
      const phi = dispersion[r.p];
      v -= r.y * Math.log((phi * mu) / (1 + phi * mu)) - Math.log(1 + phi * mu) / phi;
    }
    return v + th.reduce((s, t, j) => s + 0.5 * precision[j] * (t - priorMean[j]) ** 2, 0);
  };
  const best = objective(theta);
  for (const j of [0, 4, 5, 12, 16, 17, 40, 76]) {
    for (const step of [-1e-3, 1e-3]) {
      const moved = [...theta];
      moved[j] += step;
      assert.ok(objective(moved) > best, `θ${j} ${step}`);
    }
  }
  assert.equal(obs.length, 12 * 5, '재고 없던 날이 없으므로 모든 상품·날짜가 학습 자료');
});

test('학습: 과분산 φ는 사전값(φ₀ = initialCv² = 0.09)과 정상 관측 잔차의 가중 평균이다 (손 계산)', () => {
  const l = learner();
  l.learnRecord(rec(0, { cookie: 30, cake: 0 }, { stockout: { cake: true } }));
  const { dispersion } = l.snapshot();
  // 쿠키: r = ((30 − 22)² − 22) / 22² = 42/484 → φ = (7 × 0.09 + 42/484) / 8
  close(dispersion[4], (0.63 + 42 / 484) / 8, 1e-12, '쿠키');
  // 샌드위치: 판매량 = 참고값 18 → r = −1/18 → φ = (0.63 − 1/18) / 8
  close(dispersion[0], (0.63 - 1 / 18) / 8, 1e-12, '샌드위치');
  // 케이크: 재고 없던 날(판매 0, 고갈)은 분산 추정에 쓰지 않는다 → 사전값 그대로
  close(dispersion[2], 0.09, 1e-12, '케이크');
});

test('학습: 같은 기록은 한 번만 배우고, 이미 배운 날짜는 무시한다', () => {
  const history = [rec(0, { cookie: 30 }), rec(1, { cookie: 25 }), rec(2, { cookie: 28 })];
  const a = learner();
  a.learnHistory(history);
  const once = a.snapshot();
  assert.deepEqual(a.learnHistory(history), [], '두 번째 호출은 새로 배운 기록이 없다');
  assert.equal(a.learnRecord(history[1]), null);
  assert.deepEqual(a.snapshot(), once);
  assert.equal(once.observationCount, 15);
  assert.equal(once.learnedThroughDay, 2);
  // 기록이 하루씩 늘어나는 실제 사용 방식과, 한 번에 배우는 방식의 결과가 같다
  const b = learner();
  for (let d = 1; d <= 3; d++) b.learnHistory(history.slice(0, d));
  assert.deepEqual(b.snapshot(), once);
  // 순서가 섞여 들어와도 날짜순으로 배운다
  const c = learner();
  c.learnHistory([history[2], history[0], history[1]]);
  assert.deepEqual(c.snapshot(), once);
});

test('학습: 요일·날씨에 따른 수요 차이를 배운다', () => {
  const l = learner();
  for (let day = 0; day < 42; day++) {
    const dow = getDayOfWeek(day);
    const weather = day % 5 === 2 ? 'rain' : 'sunny';
    const factor = (dow >= 5 ? 0.5 : 1) * (weather === 'rain' ? 0.7 : 1);
    const sold = Object.fromEntries(PRODUCT_IDS.map((id) => [id, Math.round(OPENING_REFERENCE_SALES[id] * 1.2 * factor)]));
    l.learnRecord(rec(day, sold, { weather, isExamPeriod: false }));
  }
  for (const id of ['sandwich', 'cookie']) {
    const mon = l.predict(id, SUNNY_MON).mean;
    const sat = l.predict(id, { ...SUNNY_MON, dayOfWeek: 5 }).mean;
    const rain = l.predict(id, { ...SUNNY_MON, weather: 'rain' }).mean;
    close(mon, OPENING_REFERENCE_SALES[id] * 1.2, OPENING_REFERENCE_SALES[id] * 0.08, `${id} 월요일`);
    assert.ok(sat / mon > 0.45 && sat / mon < 0.6, `${id} 토/월 ${sat / mon}`);
    assert.ok(rain / mon > 0.62 && rain / mon < 0.8, `${id} 비/맑음 ${rain / mon}`);
  }
});

test('학습: 시험기간 효과를 배우며, 상품마다 방향이 다르면 상품별 편차로 반영한다', () => {
  const l = learner();
  for (let day = 0; day < 28; day++) {
    const exam = getExamPeriod(day) !== null; // 21~27일차
    const sold = { ...OPENING_REFERENCE_SALES, cookie: exam ? 31 : 22, cake: exam ? 3 : 6 };
    l.learnRecord(rec(day, sold));
  }
  const examEnv = { dayOfWeek: 0, weather: 'sunny', isExamPeriod: true };
  const ratio = (id) => l.predict(id, examEnv).mean / l.predict(id, SUNNY_MON).mean;
  // 시험기간 관측은 7일뿐이고 상품별 편차는 공통 효과보다 강하게 당기므로(사전 표준편차 0.1), 크기는 천천히 배운다.
  // 여기서는 방향(쿠키 증가, 케이크 감소)과 상품 간 순서를 확인한다.
  assert.ok(ratio('cookie') > 1.2, `쿠키 ${ratio('cookie')}`);
  assert.ok(ratio('cake') < 0.95, `케이크 ${ratio('cake')}`);
  assert.ok(ratio('cake') < ratio('pudding') && ratio('pudding') < ratio('cookie'));
  close(ratio('pudding'), 1.05, 0.1, '변화 없는 상품');
  close(l.predict('cookie', examEnv).multipliers.exam, ratio('cookie'), 1e-9, '설명용 시험 배율 = 예측 비율');
});

test('학습: 관측이 적을 때 극단적인 환경 배율을 만들지 않는다', () => {
  const l = learner();
  // 첫날 폭우에 모든 상품이 참고값의 3배 팔린 극단적인 하루
  l.learnRecord(rec(0, Object.fromEntries(PRODUCT_IDS.map((id) => [id, OPENING_REFERENCE_SALES[id] * 3])), { weather: 'storm' }));
  for (const id of PRODUCT_IDS) {
    const storm = l.predict(id, { dayOfWeek: 1, weather: 'storm', isExamPeriod: false }).mean;
    const sunny = l.predict(id, { dayOfWeek: 1, weather: 'sunny', isExamPeriod: false }).mean;
    assert.ok(storm / sunny < 1.5, `${id} 폭우/맑음 ${storm / sunny} (단순 비율이면 3)`);
    assert.ok(storm < OPENING_REFERENCE_SALES[id] * 2.2, `${id} 폭우 예측 ${storm}`);
    assert.ok(sunny < OPENING_REFERENCE_SALES[id] * 1.8, `${id} 맑음 예측 ${sunny}`);
  }
});

test('품절: 판매량을 수요의 하한으로 보고 E[D | D ≥ 판매량]으로 보정하되, 판매량 × 1.5를 넘지 않는다 (독립 계산)', () => {
  const sd0 = Math.sqrt(22 + 0.28 * 22 ** 2); // 학습 전 쿠키 예측 표준편차
  for (const [sold, capped] of [[30, false], [20, true], [5, true], [200, false]]) {
    const l = learner();
    const out = l.learnRecord(rec(0, { cookie: sold }, { stockout: { cookie: true } }));
    const conditional = refConditionalMean(refPmf(22, sd0), sold);
    const expected = Math.max(sold, Math.min(conditional, sold * 1.5));
    assert.equal(out.cookie.status, 'censored-corrected');
    close(out.cookie.learnedDemand, expected, 1e-5, `판매 ${sold}`);
    assert.ok(out.cookie.learnedDemand >= sold, '판매량보다 낮게 보정하지 않는다');
    assert.equal(out.cookie.learnedDemand === sold * 1.5, capped, `판매 ${sold} 상한 적용 여부`);
    assert.equal(out.sandwich.status, 'observed');
    assert.equal(out.sandwich.learnedDemand, 18);
  }
  // 판매 200개는 예측 분포 밖이라 판매량 그대로(더 큰 수요를 지어내지 않는다)
  const far = learner().learnRecord(rec(0, { cookie: 200 }, { stockout: { cookie: true } }));
  assert.equal(far.cookie.learnedDemand, 200);
});

test('품절: 재고가 없어 0개 판매한 날은 수요 0으로 배우지 않는다', () => {
  for (const stockoutCorrection of [true, false]) {
    const a = learner({ stockoutCorrection });
    const b = learner({ stockoutCorrection });
    a.learnRecord(rec(0, { cake: 0 }, { stockout: { cake: true } }));
    b.learnRecord(rec(0, {}, {}));
    const out = a.snapshot();
    assert.equal(out.counts[2].noStock, 1);
    assert.equal(a.observations().filter((o) => o.p === 2).length, 0, '케이크는 학습 자료에 없다');
    // 그날 다른 상품 관측만 같고 케이크 관측이 없는 학습기와, 케이크 예측이 참고값 쪽에 그대로 머문다
    assert.ok(a.predict('cake', SUNNY_MON).mean > 5.5, `${a.predict('cake', SUNNY_MON).mean}`);
    assert.ok(Math.abs(a.predict('cake', SUNNY_MON).mean - b.predict('cake', SUNNY_MON).mean) < 0.2);
  }
  // 판매 0이지만 재고가 남은 날(고갈 아님)은 수요 0의 관측이다
  const zero = learner();
  assert.equal(zero.learnRecord(rec(0, { cake: 0 })).cake.status, 'observed');
  assert.ok(zero.predict('cake', SUNNY_MON).mean < 6);
});

test('품절: 보정을 끄면 품절일 판매량을 그대로 배우고, 나머지 학습은 같다', () => {
  const on = learner();
  const off = learner({ stockoutCorrection: false });
  const records = [rec(0, { cookie: 20 }, { stockout: { cookie: true } }), rec(1, { cookie: 25 })];
  const outOn = on.learnHistory(records);
  const outOff = off.learnHistory(records);
  assert.equal(outOff[0].outcome.cookie.status, 'censored-raw');
  assert.equal(outOff[0].outcome.cookie.learnedDemand, 20);
  assert.ok(outOn[0].outcome.cookie.learnedDemand > 20);
  assert.ok(on.predict('cookie', SUNNY_MON).mean > off.predict('cookie', SUNNY_MON).mean);
  // 품절이 없는 상품은 두 학습기가 같은 자료를 받는다
  assert.deepEqual(
    on.observations().filter((o) => o.p === 0).map((o) => o.y),
    off.observations().filter((o) => o.p === 0).map((o) => o.y),
  );
  // 품절이 전혀 없으면 두 학습기의 결과가 완전히 같다
  const a = learner();
  const b = learner({ stockoutCorrection: false });
  for (let d = 0; d < 5; d++) {
    a.learnRecord(rec(d, { cookie: 20 + d }));
    b.learnRecord(rec(d, { cookie: 20 + d }));
  }
  assert.deepEqual(a.snapshot().theta, b.snapshot().theta);
});

test('품절: 연속 품절이 이어져도 추정 수요가 상한(판매량 × 1.5)을 넘어 커지지 않는다', () => {
  const on = learner();
  const off = learner({ stockoutCorrection: false });
  for (let day = 0; day < 35; day++) {
    const r = rec(day, { cookie: 20 }, { stockout: { cookie: true }, dayOfWeek: 0, isExamPeriod: false });
    const out = on.learnRecord(r);
    off.learnRecord(r);
    assert.ok(out.cookie.learnedDemand >= 20 && out.cookie.learnedDemand <= 30, `${day}일차 ${out.cookie.learnedDemand}`);
  }
  const est = on.predict('cookie', SUNNY_MON).mean;
  assert.ok(est > 21 && est <= 30, `보정 켬 ${est}`);
  close(off.predict('cookie', SUNNY_MON).mean, 20, 0.5, '보정 끔: 판매량 그대로');
});

test('학습: 날씨를 모르는 날은 공개 날씨 확률로 섞은 분포로 예측한다 (평균 Σπμ, 분산 Σπ(σ²+μ²) − 평균²)', () => {
  const l = learner();
  for (let day = 0; day < 20; day++) {
    const weather = ['sunny', 'rain', 'storm', 'cloudy'][day % 4];
    const factor = { sunny: 1.1, cloudy: 1, rain: 0.7, storm: 0.5 }[weather];
    l.learnRecord(rec(day, { cookie: Math.round(26 * factor), sandwich: Math.round(20 * factor) }, { weather }));
  }
  const probability = { sunny: 0.5, cloudy: 0.25, rain: 0.2, storm: 0.05 }; // 공개 설정의 날씨 발생 확률
  for (const id of ['cookie', 'sandwich']) {
    const env = { dayOfWeek: 2, isExamPeriod: false };
    const parts = Object.keys(probability).map((weather) => ({ p: probability[weather], f: l.predict(id, { ...env, weather }) }));
    const mean = parts.reduce((s, x) => s + x.p * x.f.mean, 0);
    const second = parts.reduce((s, x) => s + x.p * (x.f.sd ** 2 + x.f.mean ** 2), 0);
    const u = l.predictWithUnknownWeather(id, env);
    close(u.mean, mean, 1e-9, id);
    close(u.sd, Math.sqrt(second - mean ** 2), 1e-9, id);
    assert.ok(u.mean < parts[0].f.mean, '맑음만 가정하지 않는다');
  }
});

test('학습: 단체 주문 납품과 할인 판매량은 매장 수요 학습에 쓰지 않는다', () => {
  const a = learner();
  const b = learner();
  a.learnRecord(rec(0, { cookie: 25 }));
  b.learnRecord(rec(0, { cookie: 25 }, { groupDelivered: { cookie: 30, sandwich: 15 }, discountSold: { cookie: 9 } }));
  assert.deepEqual(a.snapshot(), b.snapshot());
});

test('학습: 예측은 모든 환경에서 0 이상의 유한한 값이다', () => {
  const l = learner();
  for (let day = 0; day < 10; day++) l.learnRecord(rec(day, { cake: day % 2 ? 0 : 1, cookie: 60 }, { weather: 'storm' }));
  for (const id of PRODUCT_IDS) {
    for (let dow = 0; dow < 7; dow++) {
      for (const weather of ['sunny', 'cloudy', 'rain', 'storm']) {
        for (const isExamPeriod of [false, true]) {
          const f = l.predict(id, { dayOfWeek: dow, weather, isExamPeriod });
          assert.ok(Number.isFinite(f.mean) && f.mean >= 0 && Number.isFinite(f.sd) && f.sd > 0);
        }
      }
    }
    const u = l.predictWithUnknownWeather(id, { dayOfWeek: 2, isExamPeriod: false });
    assert.ok(Number.isFinite(u.mean) && u.mean >= 0 && u.sd > 0);
  }
  assert.throws(() => l.predict('cookie', { dayOfWeek: 7, weather: 'sunny', isExamPeriod: false }), RangeError);
  assert.throws(() => l.predict('cookie', { dayOfWeek: 0, weather: 'snow', isExamPeriod: false }), RangeError);
});

// ── 발주 후보 평가 ────────────────────────────────────────

test('후보 평가: 보관기한 1일 — 기대이익 J(q) = p·E[min(q, D)] − c·q (손 계산)', () => {
  const r = evaluateOrderCandidates({
    price: 6000, cost: 3000, arrivalDay: 5, expiryDay: 5, lastDay: 29, lots: [], groupDemand: 0,
    demand: { pmf: [0.1, 0.2, 0.4, 0.3] }, future: null,
  });
  // E[min(q,D)]: 0, 0.9, 1.6, 1.9 → J: 0, 2400, 3600, 2400 (후보 범위 0~3)
  assert.deepEqual(r.candidates.map((c) => Math.round(c.expectedProfit * 1e6) / 1e6), [0, 2400, 3600, 2400]);
  assert.equal(r.best.quantity, 2);
  close(r.best.expectedWaste, 0.4, 1e-12, '2개 중 기대 판매 1.6');
  assert.deepEqual(r.range, { min: 0, max: 3 });
});

test('후보 평가: 다음 날 단체 주문은 매장 고객보다 먼저 확정 수요로 반영된다 (손 계산)', () => {
  const r = evaluateOrderCandidates({
    price: 6000, cost: 3000, arrivalDay: 5, expiryDay: 5, lastDay: 29, lots: [], groupDemand: 2,
    demand: { pmf: [0.1, 0.2, 0.4, 0.3] }, future: null,
  });
  // 단체 2개는 반드시 팔린다: J(2) = 2 × 3000 = 6000, J(4) = 6000 + 3600 = 9600
  close(r.candidates[2].expectedProfit, 6000, 1e-9);
  close(r.candidates[4].expectedProfit, 9600, 1e-9);
  assert.equal(r.best.quantity, 4);
});

test('후보 평가: 기존 재고는 먼저 팔리고(FIFO), 매입 비용은 다시 빼지 않는다 (손 계산)', () => {
  const base = { price: 6000, cost: 3000, arrivalDay: 5, expiryDay: 5, lastDay: 29, groupDemand: 0, demand: { pmf: [0.1, 0.2, 0.4, 0.3] }, future: null };
  const r = evaluateOrderCandidates({ ...base, lots: [{ expiryDay: 5, quantity: 1 }] });
  // 기존 1개가 먼저 팔리므로 새 묶음에 남는 수요 R = max(0, D − 1): P(R≥1) = 0.7, P(R≥2) = 0.3
  // J(0) = 0 (기존 재고 비용은 매몰 비용), J(1) = 6000×0.7 − 3000 = 1200, J(2) = 6000×1.0 − 6000 = 0
  assert.deepEqual(r.candidates.map((c) => Math.round(c.expectedProfit * 1e6) / 1e6), [0, 1200, 0]);
  assert.equal(r.best.quantity, 1);
  assert.equal(r.oldStock, 1);
});

test('후보 평가: 같은 수량이라도 만료일이 다른 기존 재고는 다르게 평가한다 (손 계산)', () => {
  // 다음 날(5일차) 수요 D: 0 또는 2 (각 0.5), 기존 1개. 이후 1일(6일차) 수요 X: 0 또는 1 (각 0.5)
  const input = (expiryDay) => ({
    price: 4000, cost: 2100, arrivalDay: 5, expiryDay: 6, lastDay: 29, groupDemand: 0,
    lots: [{ expiryDay, quantity: 1 }], demand: { pmf: [0.5, 0, 0.5] }, future: { pmf: [0.5, 0.5] },
  });
  // A: 기존 묶음이 5일차에 만료 → 6일차에 새 묶음보다 먼저 팔릴 재고가 없다
  //   J(1) = 4000×0.5 + 2100×(0.5×0.5) − 2100 = 425,  J(2) = 2000 + 2100×0.5 − 4200 = −1150
  // B: 기존 묶음이 6일차까지 → D=0이면 6일차 수요를 기존 묶음이 먼저 가져간다
  //   J(1) = 2000 + 0 − 2100 = −100,  J(2) = 2000 + 2100×0.25 − 4200 = −1675
  const a = evaluateOrderCandidates(input(5));
  const b = evaluateOrderCandidates(input(6));
  assert.deepEqual(a.candidates.map((c) => Math.round(c.expectedProfit * 1e6) / 1e6), [0, 425, -1150]);
  assert.deepEqual(b.candidates.map((c) => Math.round(c.expectedProfit * 1e6) / 1e6), [0, -100, -1675]);
  assert.equal(a.best.quantity, 1);
  assert.equal(b.best.quantity, 0);
});

test('후보 평가: 같은 점수의 후보가 여럿이면 가장 적은 수량을 고르고, 발주 상한 1000개를 넘지 않는다', () => {
  // p = 2c, D: 0 또는 1 (각 0.5) → J(0) = 0, J(1) = 2×0.5 − 1 = 0, J(2) = −1
  const tie = evaluateOrderCandidates({ price: 2, cost: 1, arrivalDay: 0, expiryDay: 0, lastDay: 29, lots: [], groupDemand: 0, demand: { pmf: [0.5, 0.5] }, future: null });
  assert.equal(tie.candidates[0].expectedProfit, tie.candidates[1].expectedProfit);
  assert.equal(tie.best.quantity, 0);
  const huge = evaluateOrderCandidates({ price: 6000, cost: 3000, arrivalDay: 0, expiryDay: 0, lastDay: 29, lots: [], groupDemand: 1500, demand: { pmf: [1] }, future: null });
  assert.equal(huge.range.max, MAX_ORDER_QUANTITY);
  assert.equal(huge.best.quantity, MAX_ORDER_QUANTITY);
  for (const c of huge.candidates) assert.ok(Number.isInteger(c.quantity) && c.quantity >= 0 && c.quantity <= MAX_ORDER_QUANTITY);
});

test('후보 평가: 이후 판매 기간 분포 = 매장 수요(평균·분산의 합) 분포를 확정 단체 주문만큼 옮긴 것, 기간이 없으면 null', () => {
  assert.equal(futureDemandDistribution([]), null);
  const f = futureDemandDistribution([{ groupDemand: 3, mean: 10, sd: 3 }, { groupDemand: 0, mean: 12, sd: 4 }]);
  // 매장 수요 W ~ 이산화 N(22, √(9 + 16) = 5), 단체 주문 3개는 확정 → X = W + 3
  assert.equal(f.mean, 25);
  assert.equal(f.walkInMean, 22);
  assert.equal(f.groupDemand, 3);
  assert.equal(f.sd, 5);
  const w = refPmf(22, 5);
  assert.equal(f.pmf.length, w.length + 3);
  for (let k = 0; k < 3; k++) assert.equal(f.pmf[k], 0, `X = ${k} < 3`);
  w.forEach((p, k) => close(f.pmf[k + 3], p, 3e-7));
});

test('후보 평가: 확정된 미래 단체 주문보다 작은 총수요의 확률은 0이다 (문제 재현 사례)', () => {
  // 수정 전: N(30 + 12, 7)을 이산화해 P(X < 30) ≈ 0.0371이었다.
  const f = futureDemandDistribution([{ groupDemand: 30, mean: 12, sd: 7 }]);
  const w = discreteNormal(12, 7).pmf;
  assert.equal(f.pmf.slice(0, 30).reduce((s, p) => s + p, 0), 0, 'P(X < 30) = 0');
  close(f.pmf.reduce((s, p) => s + p, 0), 1, 1e-12, '확률 합 1');
  assert.equal(f.pmf.length, 30 + w.length, '지지 범위 30 ~ 30 + W 최댓값');
  assert.deepEqual(f.pmf.slice(30), w, 'P(X = 30 + k) = P(W = k)');
  close(pmfMean(f.pmf), 30 + pmfMean(w), 1e-9);
  // 여러 날에 나뉜 단체 주문도 합계만큼 옮긴다
  const g = futureDemandDistribution([{ groupDemand: 10, mean: 5, sd: 2 }, { groupDemand: 20, mean: 7, sd: 3 }]);
  assert.equal(g.pmf.slice(0, 30).reduce((s, p) => s + p, 0), 0);
  assert.deepEqual(g.pmf.slice(30), discreteNormal(12, Math.sqrt(13)).pmf);
  for (const bad of [1.5, -1, NaN]) {
    assert.throws(() => futureDemandDistribution([{ groupDemand: bad, mean: 5, sd: 2 }]), { name: 'RangeError', message: /단체 주문 수량/ });
  }
});

test('후보 평가: 미래 단체 주문이 없으면 이후 기간 분포는 매장 수요 합의 이산화 정규분포 그대로다', () => {
  const days = [{ groupDemand: 0, mean: 10, sd: 3 }, { groupDemand: 0, mean: 12, sd: 4 }, { groupDemand: 0, mean: 0.4, sd: 0.2 }];
  const f = futureDemandDistribution(days);
  const direct = discreteNormal(22.4, Math.sqrt(9 + 16 + 0.04));
  assert.deepEqual(f.pmf, direct.pmf);
  assert.equal(f.mean, direct.mean);
  assert.equal(f.sd, direct.sd);
});

test('후보 평가: 확정 미래 단체 주문은 반드시 팔리는 이후 수요로 평가된다 (손 계산)', () => {
  // 다음 날 매장 수요 0(확실), 기존 재고 없음, 이후 하루에 단체 주문 2개 + 매장 수요 W(평균 0, 표준편차 하한 0.5)
  // 새 묶음 2개는 모두 이후에 팔린다: E[min(2, X)] = 2 (X ≥ 2 확실). 수정 전 N(2, 0.5)에서는 2 − P(X ≤ 1) = 1 + Φ(1) ≈ 1.841
  const future = futureDemandDistribution([{ groupDemand: 2, mean: 0, sd: 0 }]);
  const r = evaluateOrderCandidates({
    price: 4000, cost: 2000, arrivalDay: 5, expiryDay: 6, lastDay: 29, lots: [], groupDemand: 0, demand: { pmf: [1] }, future,
  });
  close(r.candidates[2].soldLater, 2, 1e-12);
  close(r.candidates[2].expectedProfit, 2000 * 2 - 2000 * 2, 1e-9, 'J(2) = c·2 − c·2 = 0');
  assert.equal(r.candidates[2].expectedWaste, 0);
});

test('후보 평가: 부동소수점 오차가 있어도 예상 미판매·폐기·종료 재고는 음수가 아니다 (회귀)', () => {
  const input = {
    price: 4000, cost: 1800, arrivalDay: 0, expiryDay: 0, lastDay: 29, lots: [], groupDemand: 30,
    demand: discreteNormal(1, 3.4), future: null,
  };
  const r = evaluateOrderCandidates(input);
  // 단체 주문 30개가 확정이라 후보 3개는 모두 팔린다. 확률 합의 오차로 soldOnArrival이 3을 아주 조금 넘을 수 있다.
  const three = r.candidates[3];
  close(three.soldOnArrival, 3, 1e-12);
  assert.equal(three.expectedUnsold, 0, '−4.44e−16이 아니라 0');
  assert.equal(three.expectedWaste, 0);
  assert.equal(three.expectedEndingStock, 0);
  for (const c of r.candidates) {
    assert.ok(c.expectedUnsold >= 0 && c.expectedWaste >= 0 && c.expectedEndingStock >= 0, `q=${c.quantity}`);
    assert.ok(Math.abs(c.quantity - c.soldOnArrival - c.soldLater - c.expectedUnsold) < 1e-9, `수량 보존 q=${c.quantity}`);
    assert.ok(Math.abs(c.expectedWaste + c.expectedEndingStock - c.expectedUnsold) < 1e-12);
  }
  // 종료 재고 쪽(만료일 > 마지막 날)도 같다
  const late = evaluateOrderCandidates({ ...input, arrivalDay: 29, expiryDay: 35 });
  assert.equal(late.candidates[3].expectedUnsold, 0);
  assert.equal(late.candidates[3].expectedEndingStock, 0);
  for (const c of late.candidates) assert.ok(c.expectedUnsold >= 0 && c.expectedWaste >= 0 && c.expectedEndingStock >= 0);
});

test('후보 평가: 미판매분은 새 묶음 만료일이 운영 종료 전·같은 날이면 예상 폐기, 뒤면 예상 종료 재고다 (손 계산)', () => {
  // 다음 날(10일차) 매장 수요 D, 이후 하루 수요 X: 각각 0 또는 1 (0.5씩). q = 2
  //   다음 날 판매 E[min(2, D)] = 0.5
  //   D = 0이면 남은 2개 중 E[min(2, X)] = 0.5, D = 1이면 남은 1개 중 E[min(1, X)] = 0.5 → 이후 판매 0.5
  //   미판매 = 2 − 0.5 − 0.5 = 1,  J(2) = 4000×0.5 + 2000×0.5 − 2000×2 = −1000 (세 경우 모두 같다)
  const at = (expiryDay, lastDay) =>
    evaluateOrderCandidates({
      price: 4000, cost: 2000, arrivalDay: 10, expiryDay, lastDay, lots: [], groupDemand: 0,
      demand: { pmf: [0.5, 0.5] }, future: { pmf: [0.5, 0.5] },
    }).candidates[2];
  const before = at(11, 20); // 만료일 < 운영 마지막 날 → 11일차 마감 때 폐기
  const same = at(11, 11); // 만료일 = 운영 마지막 날 → 마지막 날 마감 때 폐기(기존 재고 규칙)
  const after = at(16, 11); // 만료일 > 운영 마지막 날 → 종료 재고(폐기 아님)
  for (const c of [before, same, after]) {
    close(c.soldOnArrival, 0.5, 1e-12);
    close(c.soldLater, 0.5, 1e-12);
    close(c.expectedUnsold, 1, 1e-12);
    close(c.expectedProfit, -1000, 1e-9, '목적함수는 구분과 무관');
  }
  assert.deepEqual([before.expectedWaste, before.expectedEndingStock], [1, 0]);
  assert.deepEqual([same.expectedWaste, same.expectedEndingStock], [1, 0]);
  assert.deepEqual([after.expectedWaste, after.expectedEndingStock], [0, 1]);
  // 마지막 날 입고, 이후 판매 기간 없음: 보관기한 1일(만료일 = 마지막 날)은 폐기, 7일(만료일 > 마지막 날)은 종료 재고
  const last = (expiryDay) =>
    evaluateOrderCandidates({
      price: 2800, cost: 1000, arrivalDay: 29, expiryDay, lastDay: 29, lots: [], groupDemand: 0, demand: { pmf: [0.6, 0.4] }, future: null,
    }).candidates[1];
  // q = 1: 판매 0.4, 미판매 0.6, J = 2800×0.4 − 1000 = 120
  for (const c of [last(29), last(35)]) {
    close(c.expectedUnsold, 0.6, 1e-12);
    close(c.expectedProfit, 120, 1e-9);
  }
  assert.deepEqual([last(29).expectedWaste, last(29).expectedEndingStock].map((v) => Math.round(v * 1e12) / 1e12), [0.6, 0]);
  assert.deepEqual([last(35).expectedWaste, last(35).expectedEndingStock].map((v) => Math.round(v * 1e12) / 1e12), [0, 0.6]);
  // 입력 검사: 만료일이 입고일보다 앞서거나 마지막 날이 입고일보다 앞서면 거부
  const bad = { price: 1, cost: 1, lots: [], groupDemand: 0, demand: { pmf: [1] }, future: null };
  assert.throws(() => evaluateOrderCandidates({ ...bad, arrivalDay: 5, expiryDay: 4, lastDay: 9 }), RangeError);
  assert.throws(() => evaluateOrderCandidates({ ...bad, arrivalDay: 5, expiryDay: 5, lastDay: 4 }), RangeError);
  assert.throws(() => evaluateOrderCandidates({ ...bad, arrivalDay: 5, lastDay: 9 }), RangeError);
});

test('후보 평가: 실제 크기의 분포에서도 무차별 대입 참조 계산과 같다', () => {
  const cases = [
    { price: 6000, cost: 3000, arrivalDay: 3, expiryDay: 3, lastDay: 29, lots: [], groupDemand: 0, demandPmf: refPmf(18, 6), futurePmf: null },
    { price: 4000, cost: 1800, arrivalDay: 3, expiryDay: 4, lastDay: 29, lots: [{ expiryDay: 3, quantity: 4 }, { expiryDay: 4, quantity: 6 }], groupDemand: 12, demandPmf: refPmf(14, 4), futurePmf: refPmf(15, 4) },
    { price: 2800, cost: 1000, arrivalDay: 3, expiryDay: 9, lastDay: 29, lots: [{ expiryDay: 5, quantity: 10 }], groupDemand: 0, demandPmf: refPmf(24, 6), futurePmf: refPmf(120, 14) },
  ];
  for (const c of cases) {
    const r = evaluateOrderCandidates({ ...c, demand: { pmf: c.demandPmf }, future: c.futurePmf ? { pmf: c.futurePmf } : null });
    let bestQ = 0;
    let bestJ = 0;
    for (const cand of r.candidates.filter((x) => x.quantity % 3 === 0 || Math.abs(x.quantity - r.best.quantity) <= 2)) {
      const ref = refExpectedProfit(c, cand.quantity);
      close(cand.expectedProfit, ref, 1e-6, `q=${cand.quantity}`);
    }
    for (let q = 0; q <= r.range.max; q++) {
      const ref = refExpectedProfit(c, q);
      if (ref > bestJ + 1e-6) [bestQ, bestJ] = [q, ref];
    }
    assert.equal(r.best.quantity, bestQ, '참조 계산의 최적 후보와 같다');
  }
});

// ── 에이전트 결정 (context 단위) ─────────────────────────

/** 운영 엔진이 넘기는 context와 같은 형태 */
function agentContext({ day = 3, durationDays = 30, history = [], lots = [], groupOrders = [], products = PRODUCTS, weather = {} } = {}) {
  const forecast = [];
  for (let d = Math.max(0, day); d <= Math.min(durationDays - 1, day + 2); d++) forecast.push({ day: d, weather: weather[d] ?? 'sunny' });
  const exam = getExamPeriod(day);
  return {
    phase: day === -1 ? 'pre-opening' : 'daily',
    day,
    arrivalDay: day + 1,
    observation: {
      day,
      durationDays,
      dayOfWeek: getDayOfWeek(day),
      dayName: '',
      isExamPeriod: exam !== null,
      examPeriodName: exam ? exam.name : null,
      weatherForecast: forecast,
      knownGroupOrders: groupOrders.map((o, i) => ({ id: `G-${i}`, announcedDay: day - 1, ...o })),
    },
    products,
    openingReferenceSales: OPENING_REFERENCE_SALES,
    inventory: { stock: zeros(), lots },
    history,
    orderHistory: [],
  };
}
const decide = (definition, context) => validateDecision(definition.create().decideOrders(context));

test('에이전트: 개업 전에는 공통 참고 판매량으로 예측하고, 샌드위치는 손으로 계산한 최적 수량을 고른다', () => {
  const ctx = agentContext({ day: -1, groupOrders: [{ productId: 'bagel', quantity: 10, dueDay: 0 }, { productId: 'bagel', quantity: 7, dueDay: 2 }] });
  const d = decide(createAdaptiveAgent(), ctx);
  for (const id of PRODUCT_IDS) {
    const group = id === 'bagel' ? 10 : 0;
    close(d.orders[id].forecast, OPENING_REFERENCE_SALES[id] + group, 1e-9, id);
    assert.match(d.orders[id].reason, new RegExp(`참고 판매량 ${OPENING_REFERENCE_SALES[id]}개`));
  }
  // 샌드위치(보관 1일, 판매가 6000·매입가 3000): q개째를 사는 것이 이득 ⇔ 6000·P(D ≥ q) ≥ 3000 ⇔ P(D ≥ q) ≥ 0.5
  // D ~ 이산화 N(18, √(18 + 0.28 × 18²))
  const pmf = refPmf(18, Math.sqrt(18 + 0.28 * 324));
  const atLeast = (q) => pmf.slice(q).reduce((s, p) => s + p, 0);
  let q = 0;
  while (atLeast(q + 1) >= 0.5) q += 1;
  assert.equal(q, 18, '손 계산: P(D ≥ 18) = 0.518, P(D ≥ 19) = 0.482');
  assert.equal(d.orders.sandwich.quantity, q);
});

test('에이전트: 판매가와 매입가를 반영한다 (매입가가 높으면 덜, 낮으면 더 발주)', () => {
  const withCost = (unitCost) => PRODUCTS.map((p) => (p.id === 'sandwich' ? { ...p, unitCost } : p));
  const qty = (unitCost) => decide(createAdaptiveAgent(), agentContext({ products: withCost(unitCost) })).orders.sandwich.quantity;
  const [low, mid, high] = [1000, 3000, 5500].map(qty);
  assert.ok(low > mid && mid > high, `${low} > ${mid} > ${high}`);
  // 판매 확률 ≥ c/p인 수량까지: c/p = 1000/6000 → 높은 분위수, 5500/6000 → 낮은 분위수
  const pmf = refPmf(18, Math.sqrt(18 + 0.28 * 324));
  const quantile = (ratio) => {
    let q = 0;
    while (pmf.slice(q + 1).reduce((s, p) => s + p, 0) >= ratio) q += 1;
    return q;
  };
  assert.equal(low, quantile(1000 / 6000));
  assert.equal(high, quantile(5500 / 6000));
});

test('에이전트: 보관기한이 길면 남는 재고를 이후에 팔 수 있어 더 많이 발주한다', () => {
  const withLife = (shelfLifeDays) => PRODUCTS.map((p) => (p.id === 'sandwich' ? { ...p, shelfLifeDays } : p));
  const result = (life) => decide(createAdaptiveAgent(), agentContext({ products: withLife(life) })).orders.sandwich;
  const one = result(1);
  const three = result(3);
  assert.ok(three.quantity > one.quantity, `${three.quantity} > ${one.quantity}`);
  assert.match(one.reason, /남으면 당일 폐기/);
  assert.match(three.reason, /남는 분은 2일 더 판매 가능/);
  assert.equal(one.forecast, three.forecast, '예측은 같고 발주만 다르다');
});

test('에이전트: 운영 마지막 날 입고분은 남아도 가치가 없다고 보고 발주하고, 만료되지 않은 미판매분은 종료 재고로 기록한다', () => {
  const mid = decide(createAdaptiveAgent(), agentContext({ day: 10, durationDays: 30 })).orders.cookie;
  const last = decide(createAdaptiveAgent(), agentContext({ day: 28, durationDays: 30 })).orders.cookie;
  assert.match(last.reason, /운영 마지막 날이라 남으면 종료 재고\(가치 0\)/);
  assert.match(last.reason, /예상 종료 재고 [\d.]+개/);
  assert.doesNotMatch(last.reason, /예상 폐기/);
  assert.ok(last.quantity < mid.quantity, `${last.quantity} < ${mid.quantity}`);
  // 마지막 날: 쿠키 q개째 ⇔ 2800·P(D ≥ q) ≥ 1000 (이월 가치 0). 29일차 = 일요일, 맑음
  const f = createAdaptiveAgent().create();
  f.decideOrders(agentContext({ day: 28, durationDays: 30 }));
  const t = f.getTrace()[0].products.cookie;
  const pmf = refPmf(t.forecastWalkIn, t.forecastSd);
  let q = 0;
  while (pmf.slice(q + 1).reduce((s, p) => s + p, 0) * 2800 >= 1000) q += 1;
  assert.equal(last.quantity, q);
  // 쿠키(보관기한 7일) 29일차 입고분의 만료일 35 > 마지막 날 29: 미판매는 종료 재고이지 폐기가 아니다
  assert.equal(t.newLotExpiryDay, 35);
  assert.equal(t.expectedWaste, 0);
  close(t.expectedUnsold, q - t.expectedSoldOnArrival - t.expectedSoldLater, 1e-12);
  assert.ok(t.expectedUnsold > 0);
  assert.equal(t.expectedEndingStock, t.expectedUnsold);
  // 샌드위치(보관기한 1일) 마지막 날 입고분은 만료일 = 마지막 날이라 미판매분이 마지막 날 마감 때 폐기된다
  const s = f.getTrace()[0].products.sandwich;
  assert.equal(s.newLotExpiryDay, 29);
  assert.equal(s.expectedEndingStock, 0);
  assert.equal(s.expectedWaste, s.expectedUnsold);
  assert.match(decide(createAdaptiveAgent(), agentContext({ day: 28, durationDays: 30 })).orders.sandwich.reason, /남으면 당일 폐기.*예상 폐기/);
});

test('에이전트: 다음 날 단체 주문은 예측과 발주에 더하고, 이후 날짜 단체 주문은 다음 날 예측에 넣지 않는다', () => {
  const none = decide(createAdaptiveAgent(), agentContext());
  const next = decide(createAdaptiveAgent(), agentContext({ groupOrders: [{ productId: 'sandwich', quantity: 12, dueDay: 4 }] }));
  const later = decide(createAdaptiveAgent(), agentContext({ groupOrders: [{ productId: 'sandwich', quantity: 12, dueDay: 5 }] }));
  close(next.orders.sandwich.forecast, none.orders.sandwich.forecast + 12, 1e-9);
  assert.equal(next.orders.sandwich.quantity, none.orders.sandwich.quantity + 12, '보관 1일 상품은 단체 주문만큼 더');
  assert.match(next.orders.sandwich.reason, /단체 12개/);
  assert.equal(later.orders.sandwich.forecast, none.orders.sandwich.forecast);
  assert.equal(later.orders.sandwich.quantity, none.orders.sandwich.quantity, '샌드위치는 5일차까지 팔 수 없다');
});

test('에이전트: 결정일이 아니라 다음 날(arrivalDay)의 요일·날씨 예보·시험기간으로 예측한다', () => {
  // 2주 동안 주말(토·일)에 절반만 팔린 기록, 비 오는 날은 0.7배
  const history = [];
  for (let day = 0; day < 14; day++) {
    const weekend = getDayOfWeek(day) >= 5;
    const weather = day % 3 === 1 ? 'rain' : 'sunny';
    const f = (weekend ? 0.5 : 1) * (weather === 'rain' ? 0.7 : 1);
    history.push({ ...rec(day, Object.fromEntries(PRODUCT_IDS.map((id) => [id, Math.round(OPENING_REFERENCE_SALES[id] * f)])), { weather }), received: zeros(), groupOrders: [], disposed: zeros(), closingStock: zeros() });
  }
  // 18일차(금) 결정 → 19일차(토) 입고. 오늘은 맑음, 내일은 비
  const inst = createAdaptiveAgent().create();
  const d = inst.decideOrders(agentContext({ day: 18, history, weather: { 18: 'sunny', 19: 'rain', 20: 'sunny' } }));
  assert.match(d.orders.cookie.reason, /^쿠키 19일차\(토·비\)/);
  const snapshot = inst.getTrace()[0].products.cookie;
  // 같은 기록으로 학습한 학습기의 토요일·비 예측과 같고, 금요일·맑음 예측보다 작다
  const l = learner();
  l.learnHistory(history);
  close(snapshot.forecastWalkIn, l.predict('cookie', { dayOfWeek: 5, weather: 'rain', isExamPeriod: false }).mean, 1e-9);
  assert.ok(snapshot.forecastWalkIn < 0.6 * l.predict('cookie', { dayOfWeek: 4, weather: 'sunny', isExamPeriod: false }).mean);
  // 시험기간 첫날(21일차) 입고: 결정일 20일차는 시험기간이 아니지만 다음 날 기준으로 반영
  const exam = decide(createAdaptiveAgent(), agentContext({ day: 20 }));
  assert.match(exam.orders.cookie.reason, /21일차\(월·맑음·시험\)/);
});

test('에이전트: 새 묶음이 팔릴 수 있는 이후 날짜에 이미 접수된 단체 주문이 있으면 이월 판매 가능성을 높게 본다', () => {
  // 베이글(보관 2일): 4일차 입고분은 5일차까지 판매 가능. 5일차 납품 단체 주문 30개가 있으면 남는 베이글이 팔린다
  const none = createAdaptiveAgent().create();
  const later = createAdaptiveAgent().create();
  const a = none.decideOrders(agentContext());
  const b = later.decideOrders(agentContext({ groupOrders: [{ productId: 'bagel', quantity: 30, dueDay: 5 }] }));
  assert.equal(a.orders.bagel.forecast, b.orders.bagel.forecast, '다음 날 예측에는 넣지 않는다');
  assert.ok(b.orders.bagel.quantity > a.orders.bagel.quantity, `${b.orders.bagel.quantity} > ${a.orders.bagel.quantity}`);
  assert.ok(later.getTrace()[0].products.bagel.expectedSoldLater > none.getTrace()[0].products.bagel.expectedSoldLater);
  // 보관기한 밖(6일차) 단체 주문은 베이글 4일차 입고분과 무관하다
  const outside = decide(createAdaptiveAgent(), agentContext({ groupOrders: [{ productId: 'bagel', quantity: 30, dueDay: 6 }] }));
  assert.deepEqual(outside.orders.bagel, a.orders.bagel);
});

test('에이전트: 판매 가능 재고가 충분하면 0개를 발주하고, 그 이유도 기록한다', () => {
  const lots = PRODUCT_IDS.map((productId) => ({ productId, receivedDay: 3, expiryDay: 12, quantity: 400 }));
  const d = decide(createAdaptiveAgent(), agentContext({ lots }));
  for (const id of PRODUCT_IDS) {
    assert.equal(d.orders[id].quantity, 0, id);
    assert.match(d.orders[id].reason, /판매 가능 재고 400개/);
    assert.match(d.orders[id].reason, /0개보다 기대이익이 큰 수량이 없어 0개\(차이 10⁻⁶원 이하는 동점, 동점이면 적은 수량\)/);
  }
});

test('에이전트: 다음 날 이미 만료된 묶음과 아직 들어오지 않은 묶음은 판매 가능 재고로 세지 않는다', () => {
  const lots = [
    { productId: 'cookie', receivedDay: 0, expiryDay: 3, quantity: 50 }, // 오늘 만료(다음 날 판매 불가)
    { productId: 'cookie', receivedDay: 5, expiryDay: 11, quantity: 50 }, // 아직 입고 전
  ];
  const a = decide(createAdaptiveAgent(), agentContext({ lots }));
  const b = decide(createAdaptiveAgent(), agentContext());
  assert.deepEqual(a.orders.cookie, b.orders.cookie);
});

test('에이전트: 모든 상품에 0 이상 1000 이하 정수 발주량, 300자 이하 이유, 0 이상 예측을 돌려준다', () => {
  const contexts = [
    agentContext({ day: -1 }),
    agentContext({ day: 0, history: [] }),
    agentContext({ day: 20, groupOrders: PRODUCT_IDS.map((productId) => ({ productId, quantity: 900, dueDay: 21 })) }),
    { ...agentContext({ day: 4 }), observation: { ...agentContext({ day: 4 }).observation, weatherForecast: [] } },
  ];
  for (const ctx of contexts) {
    const d = decide(createAdaptiveAgent(), ctx);
    for (const id of PRODUCT_IDS) {
      const o = d.orders[id];
      assert.ok(Number.isInteger(o.quantity) && o.quantity >= 0 && o.quantity <= MAX_ORDER_QUANTITY);
      assert.ok(o.reason.length > 0 && o.reason.length <= MAX_REASON_LENGTH, `${o.reason.length}`);
      assert.ok(Number.isFinite(o.forecast) && o.forecast >= 0);
      assert.match(o.reason, new RegExp(`${o.quantity}개`));
    }
  }
  const unknown = decide(createAdaptiveAgent(), contexts[3]).orders.cookie.reason;
  assert.match(unknown, /날씨 모름/, '예보가 없으면 날씨를 안다고 가정하지 않는다');
});

test('에이전트: 설정 검사, 정의 고정, 인스턴스마다 독립된 학습 상태', () => {
  assert.deepEqual({ ...ADAPTIVE_AGENT_DEFAULTS }, { stockoutCorrection: true, maxStockoutUplift: 0.5, baseLevelPriorSd: 0.3, effectPriorSd: 0.2, initialCv: 0.3 });
  const def = createAdaptiveAgent();
  assert.equal(def.id, ADAPTIVE_AGENT_ID);
  assert.equal(createAdaptiveAgent({ stockoutCorrection: false }).id, ADAPTIVE_AGENT_NO_CORRECTION_ID);
  assert.ok(Object.isFrozen(def) && Object.isFrozen(def.params));
  for (const bad of [42, null, [], 'x']) assert.throws(() => createAdaptiveAgent(bad), TypeError);
  assert.throws(() => createAdaptiveAgent({ learningRate: 0.1 }), /지원하지 않는 설정/);
  assert.throws(() => createAdaptiveAgent({ stockoutCorrection: 'yes' }), TypeError);
  for (const [key, bad] of [['maxStockoutUplift', 0], ['maxStockoutUplift', 2.01], ['baseLevelPriorSd', 0.04], ['effectPriorSd', 1.5], ['initialCv', NaN], ['initialCv', '0.3']]) {
    assert.throws(() => createAdaptiveAgent({ [key]: bad }), RangeError, `${key}=${bad}`);
  }
  for (const [key, ok] of [['maxStockoutUplift', 0.05], ['maxStockoutUplift', 2], ['baseLevelPriorSd', 1], ['initialCv', 0.05]]) {
    assert.doesNotThrow(() => createAdaptiveAgent({ [key]: ok }));
  }
  // 한 인스턴스의 학습이 다른 인스턴스에 영향을 주지 않는다
  const a = def.create();
  const b = def.create();
  const history = [rec(0, { cookie: 60 })].map((r) => ({ ...r, received: zeros(), groupOrders: [], disposed: zeros(), closingStock: zeros() }));
  a.decideOrders(agentContext({ day: 0, history }));
  assert.equal(b.getLearningSnapshot(), null);
  const fresh = def.create().decideOrders(agentContext({ day: 0, history: [] }));
  assert.deepEqual(b.decideOrders(agentContext({ day: 0, history: [] })), fresh);
  assert.equal(a.getLearningSnapshot().learnedThroughDay, 0);
});

test('에이전트: 입력 context를 바꾸지 않고, 같은 입력에는 같은 결정을 내린다', () => {
  const deepFreeze = (v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) {
      Object.freeze(v);
      Object.values(v).forEach(deepFreeze);
    }
    return v;
  };
  const history = [0, 1, 2].map((d) => ({ ...rec(d, { cookie: 25 + d }), received: zeros(), groupOrders: [], disposed: zeros(), closingStock: zeros() }));
  const ctx = deepFreeze(agentContext({ day: 2, history, lots: [{ productId: 'cookie', receivedDay: 2, expiryDay: 8, quantity: 5 }] }));
  const first = decide(createAdaptiveAgent(), ctx);
  const second = decide(createAdaptiveAgent(), ctx);
  assert.deepEqual(first, second);
});

test('에이전트: 결정 기록(trace)의 예측·발주가 결과와 일치하고, forecast = 예상 매장 수요 + 다음 날 단체 주문', () => {
  const inst = createAdaptiveAgent().create();
  const ctx = agentContext({ groupOrders: [{ productId: 'cookie', quantity: 15, dueDay: 4 }] });
  const d = inst.decideOrders(ctx);
  const [entry] = inst.getTrace();
  assert.equal(entry.arrivalDay, 4);
  for (const id of PRODUCT_IDS) {
    const t = entry.products[id];
    assert.equal(d.orders[id].quantity, t.quantity);
    close(d.orders[id].forecast, t.forecastWalkIn + t.groupDemand, 1e-12);
    close(t.multipliers.base * t.multipliers.dayOfWeek * t.multipliers.weather * t.multipliers.exam, t.forecastWalkIn, 1e-9, '배율의 곱 = 예측');
  }
  assert.equal(entry.products.cookie.groupDemand, 15);
  assert.ok(Object.isFrozen(inst.getTrace()) && Object.isFrozen(entry));
});
