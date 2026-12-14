/**
 * 제안서 성과 기준(AC1 ~ AC5) 자동 판정 (순수 함수, 최종 평가는 승인 뒤에만 실행한다)
 *
 * 상태: 'PASS'(통과), 'FAIL'(미달), 'NOT_EVALUABLE'(판단 불가: 데이터 누락, 조건 불일치, 분모 0 등).
 * 판단 불가를 통과로 처리하지 않는다. 여러 조건을 모두 만족해야 하는 기준은 하나라도 FAIL이면 FAIL,
 * FAIL이 없고 판단 불가가 있으면 NOT_EVALUABLE, 모두 PASS일 때만 PASS다.
 *
 * 입력 "조건 결과" = { purpose, durationDays, closingDiscount, strategyKey, params, records }
 *   records는 runner.summarizeRun 결과 목록이다.
 *
 * 판단 불가가 되는 경우 (통과로 처리하지 않고, 처리되지 않은 예외도 내지 않는다)
 *   - 조건 결과가 없거나, 용도·운영 기간·시드 수·전략·할인 설정·품절 보정 설정이 요구 조건과 다름
 *   - 실행 기록의 시드 집합이 요구 시드 목록(requirements.seeds)과 다름(순서는 무관, 누락·중복·다른 이름은 불일치).
 *     최종 평가(purpose 'evaluation')는 요구 시드 목록이 공식 최종 평가 시드(SEED_SETS.evaluation)여야 한다.
 *   - 판정에 필요한 항목이 없거나 부적절함: 금액은 안전한 정수, 수량은 0 이상 안전한 정수, 예측 오차 합은 0 이상 유한수,
 *     예측 건수·누락 건수는 0 이상 안전한 정수, 상품별 예측 자료가 모든 상품에 있음, 상품별 건수의 합 = 전체 건수.
 *     상품별 절대오차 합의 합 = 전체 절대오차 합(runner와 같은 순서로 다시 더해 정확히 비교, 허용 오차 0), 유효 예측 0건이면 오차 합 0.
 *     최종 평가(60일)는 예측 구간과 대상 건수도 확인: 초기 0 ~ 6일차(상품마다 유효 + 누락 = 7, 전체 35),
 *     후기 30 ~ 59일차(상품마다 30, 전체 150). 기록된 누락 예측은 허용하고, 예측 대상 자체가 빠지면 판단 불가.
 *     폐기 ≤ 입고, 정가 판매 ≤ 정가 총수요(초기 재고 0이므로 항상 성립해야 하는 관계). 누락이나 NaN을 0으로 바꾸지 않는다.
 *   - 분모가 0이거나(입고 0, 정가 총수요 0, 유효 예측 0건) 개선율 해석이 부적절함(이동평균 이익 합 ≤ 0)
 *   - 최종 평가 용도(purpose 'evaluation')의 요구 조건이 제안서 기준과 다름: 60일, 시드 100개, 공식 평가 시드 집합,
 *     이익 3/100, 충족률 9/10. 같은 값을 담은 복사 객체는 허용하고, 기간·시드 수·임계값을 바꾸면 판단 불가.
 * 합계 비교는 BigInt 정수 연산으로 한다. 항목마다 안전한 정수(2^53 미만)인 값을 더하고 곱해도 오차가 없다.
 *
 * AC1 수익성: 60일, 같은 최종 평가 시드 100개, 할인 끔. 에이전트 평균 운영이익이 이동평균보다 3% 이상 높은가.
 *   시드 수가 같으므로 정수 합계로 비교한다: 100 × Σ에이전트 ≥ 103 × Σ이동평균 (경계 3.000%는 통과).
 *   이동평균 합계가 0 이하이면 개선율 해석이 부적절하므로 판단 불가.
 * AC2 재고 효율: 에이전트 합산 폐기율 < 이동평균 합산 폐기율 (같으면 미달), 그리고 에이전트 합산 정가 수요 충족률 ≥ 90%.
 *   정수 교차곱으로 비교: 폐기_A × 입고_B < 폐기_B × 입고_A, 10 × 정가판매 ≥ 9 × 정가총수요.
 * AC3 학습: 에이전트의 마지막 30일 MAE < 처음 7일 MAE (유효 상품·일 건수 가중, 실제 정가 총수요 기준). 같거나 크면 미달.
 * AC4 마감 할인: 같은 파라미터의 에이전트를 같은 시드에서 할인 켬/끔으로 비교.
 *   켬의 합산 폐기율 < 끔의 합산 폐기율 (같으면 미달), 그리고 켬의 평균 운영이익 ≥ 끔 (같으면 통과).
 * AC5 신뢰성: 테스트 개수가 아니라 근거별로 판정한다(AC5_EVIDENCE 참고).
 *   - 정보 접근 제한: 지정한 테스트 파일 실행 결과(통과 여부, 실행한 파일 목록)
 *   - 재현성: 같은 시드·설정을 다시 실행해 실행 요약이 완전히 같은지(비교한 실행 수 > 0)
 *   - 결정 이유: 실행 조건에서 정해지는 예상 결정 수 = 실제 기록 수 = 이유가 있는 기록 수인지
 *     (발주·할인 예상 수 > 0, 마지막 날 발주 기록 없음). 기록이 통째로 빠지면 실제 기록 수가 예상보다 적어 통과하지 않는다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { paramsKey } from './candidates.js';
import { assertRunRecords, REASON_KEYS } from './summary.js';
import { sum } from './statistics.js';
import { SEED_SETS } from './seeds.js';

export const STATUS = Object.freeze({ PASS: 'PASS', FAIL: 'FAIL', NOT_EVALUABLE: 'NOT_EVALUABLE' });

/** 최종 평가 조건 (제안서 기준) */
export const FINAL_REQUIREMENTS = Object.freeze({
  purpose: 'evaluation',
  durationDays: 60,
  seedCount: 100,
  /** 실행 기록의 시드 집합이 정확히 이 목록과 같아야 한다(순서 무관). 최종 평가는 공식 평가 시드 */
  seeds: SEED_SETS.evaluation,
  /** AC1: 3% = 3/100 (정수 비교용 분자·분모) */
  profitImprovementNumerator: 3,
  profitImprovementDenominator: 100,
  /** AC2: 90% = 9/10 */
  fillRateNumerator: 9,
  fillRateDenominator: 10,
});

/** 최종 평가 요구 조건에서 제안서 기준과 정확히 같아야 하는 항목 (시드 집합은 따로 확인) */
const OFFICIAL_FIXED_KEYS = Object.freeze([
  'durationDays',
  'seedCount',
  'profitImprovementNumerator',
  'profitImprovementDenominator',
  'fillRateNumerator',
  'fillRateDenominator',
]);

/**
 * 최종 평가(60일)의 예측 오차 비교 구간: 처음 7일(0 ~ 6일차), 마지막 30일(30 ~ 59일차).
 * runner.js의 EARLY_DAYS(7)·LATE_DAYS(30)와 같은 값이다(테스트로 확인). 각 상품의 유효 예측 + 누락 예측 = 구간 일수.
 */
export const OFFICIAL_FORECAST_WINDOWS = Object.freeze({
  early: Object.freeze({ fromDay: 0, toDay: 6, days: 7 }),
  late: Object.freeze({ fromDay: 30, toDay: 59, days: 30 }),
});

/** AC5 근거로 쓰는 자동 테스트 (기준별) */
export const AC5_EVIDENCE = Object.freeze({
  informationAccess: Object.freeze({
    description: '실제 정가 수요·할인 고객 수요에 대한 정보 접근 제한',
    testFiles: Object.freeze([
      'tests/informationAccess.test.js', // 비공개 모듈 정적 검사(전략·에이전트·엔진·설정)
      'tests/engineInformation.test.js', // 전략 context 허용 키, 숨은 수요만 다른 시나리오에서 결정 동일
      'tests/agentIntegration.test.js', // 에이전트: 숨은 수요·미래 정보 차단, 실제 파일 import 검사
      'tests/discountEngine.test.js', // 할인 context 허용 키, 숨은 할인 고객만 다른 시나리오에서 결정 동일
    ]),
  }),
  reproducibility: Object.freeze({
    description: '같은 시드·설정에서 같은 결과 재현',
    testFiles: Object.freeze(['tests/engine.test.js', 'tests/agentIntegration.test.js', 'tests/experimentRunner.test.js']),
    runtimeCheck: '최종 평가 실행 뒤 같은 설정을 다시 실행해 실행 요약 전체가 같은지 비교',
  }),
  decisionReasons: Object.freeze({
    description: '모든 발주 결정과 활성화된 할인 결정의 이유 기록',
    testFiles: Object.freeze(['tests/engineInformation.test.js', 'tests/discountDecision.test.js']),
    runtimeCheck: '최종 평가 실행 결과의 발주·할인 결정 이유 개수 점검',
  }),
});

const pickReasons = (r) => Object.fromEntries(REASON_KEYS.map((k) => [k, r[k]]));

const result = (id, title, status, details) => Object.freeze({ id, title, status, ...details });

/** 세 값 AND: FAIL 우선, 다음 NOT_EVALUABLE, 모두 PASS면 PASS */
export function combineStatuses(statuses) {
  if (statuses.length === 0) return STATUS.NOT_EVALUABLE;
  if (statuses.includes(STATUS.FAIL)) return STATUS.FAIL;
  if (statuses.includes(STATUS.NOT_EVALUABLE)) return STATUS.NOT_EVALUABLE;
  return STATUS.PASS;
}

/** 조건 결과 검사. 문제가 있으면 이유 목록(판단 불가 사유)을 돌려준다. */
const isSafeInt = (v) => Number.isSafeInteger(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isNonNegFinite = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const show = (v) => (typeof v === 'number' ? String(v) : v === undefined ? 'undefined' : JSON.stringify(v) ?? String(v));
const MAX_LISTED = 5;

/** 금액(정수, 음수 가능)과 수량(0 이상 정수) 항목 */
const MONEY_KEYS = new Set(['operatingProfit', 'revenue', 'purchaseCost', 'discountRevenue']);

/** 요구 조건 자체의 검사: 최종 평가는 공식 평가 시드 목록과 정수 임계값이어야 한다. */
function requirementProblems(requirements) {
  const problems = [];
  const r = requirements ?? {};
  for (const k of ['profitImprovementNumerator', 'profitImprovementDenominator', 'fillRateNumerator', 'fillRateDenominator', 'durationDays', 'seedCount']) {
    if (!Number.isSafeInteger(r[k]) || r[k] <= 0) problems.push(`요구 조건 ${k}가 양의 정수가 아닙니다: ${show(r[k])}`);
  }
  if (r.seeds !== undefined && r.seeds !== null && !Array.isArray(r.seeds)) problems.push('요구 조건의 시드 목록(seeds)이 배열이 아닙니다.');
  if (r.purpose === 'evaluation') {
    for (const k of OFFICIAL_FIXED_KEYS) {
      if (r[k] !== FINAL_REQUIREMENTS[k]) problems.push(`최종 평가 요구 조건 ${k}가 제안서 기준(${FINAL_REQUIREMENTS[k]})과 다릅니다: ${show(r[k])}`);
    }
    const official = new Set(SEED_SETS.evaluation);
    const req = Array.isArray(r.seeds) ? r.seeds : [];
    if (req.length !== official.size || new Set(req).size !== official.size || !req.every((x) => official.has(x))) {
      problems.push('최종 평가 요구 조건의 시드 목록이 공식 최종 평가 시드 목록이 아닙니다.');
    }
  }
  return problems;
}

/** 실행 기록 시드 집합 = 요구 시드 집합 (순서 무관). 기록 안의 중복은 assertRunRecords가 먼저 거부한다. */
function seedSetProblems(records, requiredSeeds, label) {
  if (requiredSeeds === undefined || requiredSeeds === null) return [];
  const required = new Set(requiredSeeds);
  const actual = new Set(records.map((r) => r.seed));
  const missing = [...required].filter((x) => !actual.has(x));
  const extra = [...actual].filter((x) => !required.has(x));
  if (!missing.length && !extra.length && required.size === requiredSeeds.length) return [];
  const list = (a) => (a.length > MAX_LISTED ? `${a.slice(0, MAX_LISTED).join(', ')} 외 ${a.length - MAX_LISTED}개` : a.join(', ') || '없음');
  return [`${label}: 실행 기록의 시드 집합이 요구 시드 목록과 다릅니다 (누락: ${list(missing)} / 목록에 없는 시드: ${list(extra)}).`];
}

/** 판정에 필요한 합계 항목 검사 */
function totalsProblems(records, keys, label) {
  const problems = [];
  records.forEach((r, i) => {
    const t = r.totals;
    for (const k of keys) {
      const v = t?.[k];
      const ok = MONEY_KEYS.has(k) ? isSafeInt(v) : isCount(v);
      if (!ok) problems.push(`${label} ${r.seed ?? i}: totals.${k} 값이 부적절합니다(${MONEY_KEYS.has(k) ? '안전한 정수' : '0 이상 안전한 정수'} 필요): ${show(v)}`);
    }
    if (keys.includes('disposedQuantity') && keys.includes('receivedQuantity') && isCount(t?.disposedQuantity) && isCount(t?.receivedQuantity) && t.disposedQuantity > t.receivedQuantity) {
      problems.push(`${label} ${r.seed}: 폐기 수량이 입고 수량보다 큽니다.`);
    }
    if (keys.includes('fullPriceSoldQuantity') && keys.includes('totalDemand') && isCount(t?.fullPriceSoldQuantity) && isCount(t?.totalDemand) && t.fullPriceSoldQuantity > t.totalDemand) {
      problems.push(`${label} ${r.seed}: 정가 판매 수량이 정가 총수요보다 큽니다.`);
    }
  });
  return problems;
}

/**
 * 예측 오차 자료 검사 (초기·후기, 전체와 모든 상품)
 * - 전체 절대오차 합은 상품별 합을 PRODUCT_IDS 순서로 0부터 더한 값과 정확히 같아야 한다.
 *   runner.forecastErrorSums가 같은 순서·같은 부동소수점 덧셈으로 전체를 만들고, JSON 저장·복원은 숫자를 그대로 보존하므로
 *   정상 자료는 비트 단위로 같다. 그래서 허용 오차를 두지 않는다(다른 순서로 합산한 자료는 판단 불가로 드러난다).
 * - windows가 있으면(최종 평가) 구간(fromDay, toDay)과 상품별·전체 예측 대상 건수(유효 + 누락)도 확인한다.
 */
function forecastProblems(records, label, windows) {
  const problems = [];
  const part = (p, where) => {
    if (p === null || typeof p !== 'object') return [`${where}: 예측 오차 자료가 없습니다.`];
    const out = [];
    if (!isNonNegFinite(p.absErrorSum)) out.push(`${where}.absErrorSum 값이 부적절합니다(0 이상 유한수 필요): ${show(p.absErrorSum)}`);
    if (!isCount(p.count)) out.push(`${where}.count 값이 부적절합니다(0 이상 안전한 정수 필요): ${show(p.count)}`);
    if (!isCount(p.missing)) out.push(`${where}.missing 값이 부적절합니다(0 이상 안전한 정수 필요): ${show(p.missing)}`);
    if (!out.length && p.count === 0 && p.absErrorSum !== 0) out.push(`${where}: 유효 예측이 0건인데 절대오차 합이 ${show(p.absErrorSum)}입니다.`);
    return out;
  };
  records.forEach((r, i) => {
    const who = `${label} ${r.seed ?? i}`;
    for (const k of ['early', 'late']) {
      const p = r.forecast?.[k];
      const own = part(p, `${who} forecast.${k}`);
      problems.push(...own);
      if (own.length) continue;
      if (p.byProduct === null || typeof p.byProduct !== 'object') {
        problems.push(`${who} forecast.${k}.byProduct가 없습니다.`);
        continue;
      }
      const w = windows?.[k];
      if (w && (p.fromDay !== w.fromDay || p.toDay !== w.toDay)) {
        problems.push(`${who} forecast.${k}: 예측 구간이 ${w.fromDay} ~ ${w.toDay}일차가 아닙니다(${show(p.fromDay)} ~ ${show(p.toDay)}).`);
      }
      let count = 0;
      let missing = 0;
      let absErrorSum = 0;
      let productOk = true;
      for (const id of PRODUCT_IDS) {
        const where = `${who} forecast.${k}.byProduct.${id}`;
        const pp = part(p.byProduct[id], where);
        if (pp.length) {
          problems.push(...pp);
          productOk = false;
          continue;
        }
        const q = p.byProduct[id];
        if (w && q.count + q.missing !== w.days) problems.push(`${where}: 예측 대상 건수(유효 ${q.count} + 누락 ${q.missing})가 ${w.days}건이 아닙니다.`);
        count += q.count;
        missing += q.missing;
        absErrorSum += q.absErrorSum;
      }
      if (!productOk) continue;
      if (count !== p.count || missing !== p.missing) problems.push(`${who} forecast.${k}: 상품별 예측 건수·누락 건수의 합이 전체와 다릅니다.`);
      if (!Number.isFinite(absErrorSum)) problems.push(`${who} forecast.${k}: 상품별 절대오차 합을 더한 값이 유한하지 않습니다.`);
      else if (absErrorSum !== p.absErrorSum) {
        problems.push(`${who} forecast.${k}: 상품별 절대오차 합의 합(${absErrorSum})이 전체 절대오차 합(${show(p.absErrorSum)})과 다릅니다.`);
      }
      if (w && p.count + p.missing !== w.days * PRODUCT_IDS.length) {
        problems.push(`${who} forecast.${k}: 전체 예측 대상 건수(유효 ${p.count} + 누락 ${p.missing})가 ${w.days * PRODUCT_IDS.length}건이 아닙니다.`);
      }
    }
  });
  return problems;
}

/** 문제 목록이 너무 길면 앞부분과 개수만 남긴다 */
function capped(problems) {
  return problems.length > 20 ? [...problems.slice(0, 20), `외 ${problems.length - 20}건`] : problems;
}

/**
 * 조건 결과 검사
 * @param {object} cond 조건 결과
 * @param {string} label
 * @param {{ strategyKey?: string, closingDiscount?: boolean, stockoutCorrection?: boolean }} expect
 * @param {object} requirements
 * @param {{ totals?: string[], forecast?: boolean }} fields 판정에 필요한 항목
 */
function checkCondition(cond, label, expect, requirements, fields = {}) {
  const problems = [];
  if (cond === null || typeof cond !== 'object') return [`${label}: 결과가 없습니다.`];
  try {
    assertRunRecords(cond.records, `${label} 실행 요약`);
  } catch (e) {
    return [`${label}: ${e.message}`];
  }
  if (cond.purpose !== requirements.purpose) problems.push(`${label}: 실험 용도가 ${requirements.purpose}가 아닙니다(${String(cond.purpose)}).`);
  if (cond.durationDays !== requirements.durationDays || cond.records.some((r) => r.durationDays !== requirements.durationDays)) {
    problems.push(`${label}: 운영 기간이 ${requirements.durationDays}일이 아닙니다.`);
  }
  if (cond.records.length !== requirements.seedCount) problems.push(`${label}: 시드 수가 ${requirements.seedCount}개가 아닙니다(${cond.records.length}개).`);
  problems.push(...seedSetProblems(cond.records, requirements.seeds, label));
  if (expect.strategyKey && cond.strategyKey !== expect.strategyKey) problems.push(`${label}: 전략이 ${expect.strategyKey}가 아닙니다(${String(cond.strategyKey)}).`);
  if (expect.closingDiscount !== undefined) {
    if (cond.closingDiscount !== expect.closingDiscount || cond.records.some((r) => r.closingDiscount !== expect.closingDiscount)) {
      problems.push(`${label}: 마감 할인 설정이 ${expect.closingDiscount ? '켬' : '끔'}이 아닙니다.`);
    }
  }
  if (expect.stockoutCorrection !== undefined && cond.params?.stockoutCorrection !== expect.stockoutCorrection) {
    problems.push(`${label}: 품절 보정 설정이 ${expect.stockoutCorrection}가 아닙니다.`);
  }
  if (fields.totals?.length) problems.push(...totalsProblems(cond.records, fields.totals, label));
  if (fields.forecast) problems.push(...forecastProblems(cond.records, label, requirements.purpose === 'evaluation' ? OFFICIAL_FORECAST_WINDOWS : null));
  return problems;
}

function sameSeeds(a, b) {
  const sa = new Set(a.records.map((r) => r.seed));
  return a.records.length === b.records.length && b.records.every((r) => sa.has(r.seed));
}

/** 정수 합계 (BigInt). 항목 검사를 통과한 안전한 정수만 들어온다. */
const bigSum = (cond, key) => cond.records.reduce((s, r) => s + BigInt(r.totals[key]), 0n);
/** BigInt 비율의 표시용 근삿값 */
const ratioOf = (num, den) => (den === 0n ? null : Number(num) / Number(den));

/** 판정 전 공통 검사: 요구 조건 → 조건별 검사 → 시드 일치 */
function precheck(requirements, checks, pairs = []) {
  const req = requirementProblems(requirements);
  if (req.length) return req;
  const problems = checks.flatMap(([cond, label, expect, fields]) => checkCondition(cond, label, expect, requirements, fields));
  if (!problems.length) for (const [a, b, message] of pairs) if (!sameSeeds(a, b)) problems.push(message);
  return capped(problems);
}

const PROFIT = ['operatingProfit'];
const WASTE = ['disposedQuantity', 'receivedQuantity'];
const FILL = ['fullPriceSoldQuantity', 'totalDemand'];

/** AC1 수익성 */
export function judgeAC1({ agent, movingAverage }, requirements = FINAL_REQUIREMENTS) {
  const title = '수익성: 에이전트 평균 운영이익이 이동평균보다 3% 이상 높음';
  const problems = precheck(
    requirements,
    [
      [agent, '에이전트', { strategyKey: 'adaptiveAgent', closingDiscount: false, stockoutCorrection: true }, { totals: PROFIT }],
      [movingAverage, '이동평균', { strategyKey: 'movingAverage', closingDiscount: false }, { totals: PROFIT }],
    ],
    [[agent, movingAverage, '두 전략의 시드 목록이 다릅니다.']],
  );
  if (problems.length) return result('AC1', title, STATUS.NOT_EVALUABLE, { problems });
  const a = bigSum(agent, 'operatingProfit');
  const b = bigSum(movingAverage, 'operatingProfit');
  const n = agent.records.length;
  const { profitImprovementNumerator: k, profitImprovementDenominator: d } = requirements;
  const measured = {
    agentMeanProfit: Number(a) / n,
    movingAverageMeanProfit: Number(b) / n,
    agentProfitSum: String(a),
    movingAverageProfitSum: String(b),
    improvement: b > 0n ? Number(a - b) / Number(b) : null,
    threshold: k / d,
  };
  if (!(b > 0n)) return result('AC1', title, STATUS.NOT_EVALUABLE, { measured, problems: ['이동평균 운영이익 합계가 0 이하라 개선율을 해석할 수 없습니다.'] });
  const pass = a * BigInt(d) >= b * BigInt(d + k);
  return result('AC1', title, pass ? STATUS.PASS : STATUS.FAIL, { measured, rule: `${d} × Σ에이전트 ≥ ${d + k} × Σ이동평균` });
}

function wasteLess(a, b) {
  const da = bigSum(a, 'disposedQuantity');
  const ra = bigSum(a, 'receivedQuantity');
  const db = bigSum(b, 'disposedQuantity');
  const rb = bigSum(b, 'receivedQuantity');
  const rates = { first: ratioOf(da, ra), second: ratioOf(db, rb) };
  if (ra === 0n || rb === 0n) return { status: STATUS.NOT_EVALUABLE, rates, problem: '입고 수량 합계가 0이라 폐기율을 계산할 수 없습니다.' };
  return { status: da * rb < db * ra ? STATUS.PASS : STATUS.FAIL, rates };
}

/** AC2 재고 효율 */
export function judgeAC2({ agent, movingAverage }, requirements = FINAL_REQUIREMENTS) {
  const title = '재고 효율: 폐기율이 이동평균보다 낮고 정가 수요 충족률 90% 이상';
  const problems = precheck(
    requirements,
    [
      [agent, '에이전트', { strategyKey: 'adaptiveAgent', closingDiscount: false, stockoutCorrection: true }, { totals: [...WASTE, ...FILL] }],
      [movingAverage, '이동평균', { strategyKey: 'movingAverage', closingDiscount: false }, { totals: WASTE }],
    ],
    [[agent, movingAverage, '두 전략의 시드 목록이 다릅니다.']],
  );
  if (problems.length) return result('AC2', title, STATUS.NOT_EVALUABLE, { problems });
  const waste = wasteLess(agent, movingAverage);
  const sold = bigSum(agent, 'fullPriceSoldQuantity');
  const demand = bigSum(agent, 'totalDemand');
  const { fillRateNumerator: k, fillRateDenominator: d } = requirements;
  const fillStatus = demand === 0n ? STATUS.NOT_EVALUABLE : BigInt(d) * sold >= BigInt(k) * demand ? STATUS.PASS : STATUS.FAIL;
  const subChecks = {
    wasteRate: { status: waste.status, agent: waste.rates.first, movingAverage: waste.rates.second, rule: '에이전트 < 이동평균 (같으면 미달)' },
    fillRate: { status: fillStatus, agent: ratioOf(sold, demand), threshold: k / d, rule: `${d} × 정가 판매 ≥ ${k} × 정가 총수요` },
  };
  const extra = [waste.problem, demand === 0n ? '정가 총수요가 0이라 충족률을 계산할 수 없습니다.' : null].filter(Boolean);
  return result('AC2', title, combineStatuses([waste.status, fillStatus]), { subChecks, ...(extra.length ? { problems: extra } : {}) });
}

/** AC3 학습 */
export function judgeAC3({ agent }, requirements = FINAL_REQUIREMENTS) {
  const title = '학습: 마지막 30일 MAE < 처음 7일 MAE (실제 정가 총수요 기준)';
  const problems = precheck(requirements, [
    [agent, '에이전트', { strategyKey: 'adaptiveAgent', closingDiscount: false, stockoutCorrection: true }, { forecast: true }],
  ]);
  if (problems.length) return result('AC3', title, STATUS.NOT_EVALUABLE, { problems });
  const part = (k) => ({
    absErrorSum: sum(agent.records.map((r) => r.forecast[k].absErrorSum)),
    count: sum(agent.records.map((r) => r.forecast[k].count)),
    missing: sum(agent.records.map((r) => r.forecast[k].missing)),
  });
  const early = part('early');
  const late = part('late');
  // 시드별 값은 모두 유한하지만 시드를 더하는 과정에서 무한대가 되면 판정하지 않는다.
  const aggregateProblems = [early, late].some((x) => !Number.isFinite(x.absErrorSum) || !Number.isSafeInteger(x.count) || !Number.isSafeInteger(x.missing))
    ? ['시드별 예측 오차 자료를 합한 값이 유한하지 않거나 건수가 안전한 정수 범위를 넘습니다.']
    : [];
  if (aggregateProblems.length) return result('AC3', title, STATUS.NOT_EVALUABLE, { problems: aggregateProblems });
  const measured = {
    earlyMae: early.count ? early.absErrorSum / early.count : null,
    lateMae: late.count ? late.absErrorSum / late.count : null,
    earlyCount: early.count,
    earlyMissing: early.missing,
    lateCount: late.count,
    lateMissing: late.missing,
    byProduct: Object.fromEntries(
      PRODUCT_IDS.map((id) => {
        const s = (k, f) => sum(agent.records.map((r) => r.forecast[k].byProduct[id][f]));
        const e = s('early', 'count') ? s('early', 'absErrorSum') / s('early', 'count') : null;
        const l = s('late', 'count') ? s('late', 'absErrorSum') / s('late', 'count') : null;
        return [id, { earlyMae: e, lateMae: l, worsened: e !== null && l !== null ? l > e : null }];
      }),
    ),
  };
  if (early.count === 0 || late.count === 0) {
    return result('AC3', title, STATUS.NOT_EVALUABLE, { measured, problems: ['유효한 예측이 없는 구간이 있습니다.'] });
  }
  return result('AC3', title, measured.lateMae < measured.earlyMae ? STATUS.PASS : STATUS.FAIL, { measured, rule: '후기 MAE < 초기 MAE (같으면 미달)' });
}

/** AC4 마감 할인 */
export function judgeAC4({ agentDiscountOff, agentDiscountOn }, requirements = FINAL_REQUIREMENTS) {
  const title = '마감 할인: 같은 에이전트의 할인 켬이 끔보다 폐기율이 낮고 평균 운영이익이 같거나 높음';
  const problems = precheck(
    requirements,
    [
      [agentDiscountOff, '에이전트(할인 끔)', { strategyKey: 'adaptiveAgent', closingDiscount: false, stockoutCorrection: true }, { totals: [...PROFIT, ...WASTE] }],
      [agentDiscountOn, '에이전트(할인 켬)', { strategyKey: 'adaptiveAgent', closingDiscount: true, stockoutCorrection: true }, { totals: [...PROFIT, ...WASTE] }],
    ],
    [[agentDiscountOff, agentDiscountOn, '할인 켬/끔의 시드 목록이 다릅니다.']],
  );
  if (!problems.length) {
    if (!agentDiscountOff.params || !agentDiscountOn.params || paramsKey(agentDiscountOff.params) !== paramsKey(agentDiscountOn.params)) {
      problems.push('할인 켬/끔의 에이전트 파라미터가 다릅니다.');
    }
  }
  if (problems.length) return result('AC4', title, STATUS.NOT_EVALUABLE, { problems });
  const waste = wasteLess(agentDiscountOn, agentDiscountOff);
  const on = bigSum(agentDiscountOn, 'operatingProfit');
  const off = bigSum(agentDiscountOff, 'operatingProfit');
  const n = agentDiscountOn.records.length;
  const subChecks = {
    wasteRate: { status: waste.status, discountOn: waste.rates.first, discountOff: waste.rates.second, rule: '켬 < 끔 (같으면 미달)' },
    profit: { status: on >= off ? STATUS.PASS : STATUS.FAIL, discountOnMean: Number(on) / n, discountOffMean: Number(off) / n, rule: 'Σ켬 ≥ Σ끔 (같으면 통과)' },
  };
  return result('AC4', title, combineStatuses([waste.status, subChecks.profit.status]), { subChecks, ...(waste.problem ? { problems: [waste.problem] } : {}) });
}

/**
 * AC5 신뢰성 (근거 기반)
 * @param {{
 *   informationAccess?: { passed: boolean, testFiles: string[] },
 *   reproducibility?: { passed: boolean, comparedRuns: number },
 *   decisionReasons?: { orderDecisionsExpected: number, orderDecisionsRecorded: number, ordersWithReason: number,
 *     unexpectedOrderDecisions: number, discountDecisionsExpected: number, discountDecisionsRecorded: number, discountsWithReason: number },
 * }} evidence
 */
export function judgeAC5(evidence = {}) {
  const title = '신뢰성: 정보 접근 제한, 재현성, 결정 이유 기록 (근거 기반)';
  const ev = evidence ?? {};
  const sub = {};
  const info = ev.informationAccess;
  const required = AC5_EVIDENCE.informationAccess.testFiles;
  if (!info || typeof info.passed !== 'boolean' || !Array.isArray(info.testFiles)) {
    sub.informationAccess = { status: STATUS.NOT_EVALUABLE, problem: '정보 접근 제한 테스트 실행 결과가 없습니다.' };
  } else {
    const missingFiles = required.filter((f) => !info.testFiles.includes(f));
    sub.informationAccess = missingFiles.length
      ? { status: STATUS.NOT_EVALUABLE, problem: `필요한 테스트를 실행하지 않았습니다: ${missingFiles.join(', ')}` }
      : { status: info.passed ? STATUS.PASS : STATUS.FAIL, testFiles: [...info.testFiles] };
  }
  const rep = ev.reproducibility;
  if (!rep || typeof rep.passed !== 'boolean' || !Number.isSafeInteger(rep.comparedRuns) || rep.comparedRuns <= 0) {
    sub.reproducibility = { status: STATUS.NOT_EVALUABLE, problem: '재실행 비교 결과가 없거나 비교한 실행이 0개입니다.' };
  } else {
    sub.reproducibility = { status: rep.passed ? STATUS.PASS : STATUS.FAIL, comparedRuns: rep.comparedRuns };
  }
  const r = ev.decisionReasons;
  if (!r || typeof r !== 'object' || REASON_KEYS.some((k) => !isCount(r[k]))) {
    sub.decisionReasons = { status: STATUS.NOT_EVALUABLE, problem: `결정 이유 점검 건수가 없거나 부적절합니다(필요 항목: ${REASON_KEYS.join(', ')}).` };
  } else if (r.orderDecisionsExpected === 0 || r.discountDecisionsExpected === 0) {
    sub.decisionReasons = { status: STATUS.NOT_EVALUABLE, problem: '점검할 예상 발주·할인 결정이 없습니다(예상 건수 0).', ...pickReasons(r) };
  } else {
    const failures = [];
    if (r.orderDecisionsRecorded !== r.orderDecisionsExpected) failures.push(`발주 결정 기록 ${r.orderDecisionsRecorded}건 / 예상 ${r.orderDecisionsExpected}건`);
    if (r.ordersWithReason !== r.orderDecisionsExpected) failures.push(`이유가 있는 발주 결정 ${r.ordersWithReason}건 / 예상 ${r.orderDecisionsExpected}건`);
    if (r.unexpectedOrderDecisions !== 0) failures.push(`마지막 운영일의 예상 밖 발주 기록 ${r.unexpectedOrderDecisions}건`);
    if (r.discountDecisionsRecorded !== r.discountDecisionsExpected) failures.push(`할인 결정 기록 ${r.discountDecisionsRecorded}건 / 예상 ${r.discountDecisionsExpected}건`);
    if (r.discountsWithReason !== r.discountDecisionsExpected) failures.push(`이유가 있는 할인 결정 ${r.discountsWithReason}건 / 예상 ${r.discountDecisionsExpected}건`);
    sub.decisionReasons = { status: failures.length ? STATUS.FAIL : STATUS.PASS, ...pickReasons(r), ...(failures.length ? { problems: failures } : {}) };
  }
  return result('AC5', title, combineStatuses(Object.values(sub).map((s) => s.status)), { subChecks: sub, evidenceDefinition: AC5_EVIDENCE });
}
