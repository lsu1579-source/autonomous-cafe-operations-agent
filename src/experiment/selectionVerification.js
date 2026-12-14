/**
 * 파라미터 선정 결과 검증 (순수 함수, 최종 평가 사전 검증)
 *
 * verifySelectionDocument(document, { approvedSha256, requireApproval })
 * 선정 결과 JSON(scripts/experiment/tune.mjs가 쓴 { resultSha256, runInfo, result })을 다음 순서로 검사한다.
 *   1. 무결성: result를 JSON.stringify로 다시 직렬화해 SHA-256을 계산하고 기록된 resultSha256과 비교한다.
 *      (tune.mjs도 같은 방법 JSON.stringify(result)로 해시를 계산한다. JSON.parse·JSON.stringify는 키 순서와 숫자 값을 보존한다.)
 *   2. 승인: 파일 안의 해시는 파일과 함께 다시 계산할 수 있으므로 그것만으로는 승인된 결과라는 뜻이 아니다.
 *      별도로 확정한 승인 해시(approvedSha256)와 일치해야 한다. 최종 평가(requireApproval: true)에서는 승인 해시가 필수다.
 *   3. 정식 선정: kind 'parameter-tuning', official true, 용도 tuning, 60일, 공식 선정 시드 20개(순서까지 같음),
 *      전략 4종(순서 고정), 전략별 후보 25개, 마감 할인 끔, 실행 횟수 2,000회, 시나리오 20개, 조건 100개.
 *   4. 후보: 전략마다 후보 id·순서·전체 파라미터·기본 후보 표시가 현재 코드의 후보 목록(PARAMETER_CANDIDATES)과 같다.
 *   5. 선정 규칙: 후보별 운영이익 합계(시드별 운영이익의 합과 일치해야 함)로 selectCandidate를 다시 적용한 결과가
 *      기록된 선정 후보·파라미터·최고 합계와 같다. selectedParams도 그 후보의 파라미터와 같다.
 *   6. 선정 파라미터가 기존 생성 함수의 검사를 통과하고 에이전트 품절 보정이 켜져 있다(plan.assertSelectedParams).
 * 하나라도 실패하면 모든 문제를 모아 SelectionVerificationError를 던진다. 시나리오를 만들거나 운영하지 않는다.
 */
import { CANDIDATES_PER_STRATEGY, PARAMETER_CANDIDATES, STRATEGY_KEYS, paramsKey, selectCandidate } from './candidates.js';
import { SEED_SETS } from './seeds.js';
import { assertSelectedParams } from './plan.js';
import { sha256Hex } from './fingerprint.js';

const HEX64 = /^[0-9a-f]{64}$/;
const OFFICIAL = Object.freeze({ purpose: 'tuning', durationDays: 60, closingDiscount: false });

export class SelectionVerificationError extends Error {
  constructor(problems) {
    super(`파라미터 선정 결과 검증 실패:\n- ${problems.join('\n- ')}`);
    this.name = 'SelectionVerificationError';
    this.problems = Object.freeze([...problems]);
  }
}

const sameList = (a, b) => Array.isArray(a) && a.length === b.length && b.every((x, i) => a[i] === x);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkStrategy(key, s, selectedParams, problems) {
  const expected = PARAMETER_CANDIDATES[key];
  const where = `strategies.${key}`;
  if (!isObject(s)) return void problems.push(`${where}가 없습니다.`);
  if (!Array.isArray(s.candidates) || s.candidates.length !== CANDIDATES_PER_STRATEGY) {
    return void problems.push(`${where}.candidates가 ${CANDIDATES_PER_STRATEGY}개가 아닙니다.`);
  }
  const sums = {};
  let candidatesOk = true;
  s.candidates.forEach((c, i) => {
    const e = expected[i];
    if (!isObject(c) || c.id !== e.id || !isObject(c.params) || paramsKey(c.params) !== paramsKey(e.params) || c.isDefault !== e.isDefault) {
      candidatesOk = false;
      return void problems.push(`${where}.candidates[${i}]가 후보 목록의 ${e.id} 항목과 다릅니다(id·순서·파라미터·기본 표시).`);
    }
    const m = c.summary;
    const seedsOk = isObject(m) && m.seedCount === SEED_SETS.tuning.length && sameList(m.seeds, SEED_SETS.tuning) && m.durationDays === OFFICIAL.durationDays;
    if (!seedsOk) {
      candidatesOk = false;
      return void problems.push(`${where} ${c.id}: 집계의 시드 목록·시드 수·운영 기간이 공식 선정 조건과 다릅니다.`);
    }
    const bySeed = m.bySeed;
    const profitSum = m.profit?.sum;
    const seedProfits = Array.isArray(bySeed) && bySeed.length === SEED_SETS.tuning.length ? bySeed.map((b) => b?.operatingProfit) : null;
    if (!Number.isSafeInteger(profitSum) || !seedProfits || !seedProfits.every(Number.isSafeInteger) || seedProfits.reduce((x, y) => x + y, 0) !== profitSum) {
      candidatesOk = false;
      return void problems.push(`${where} ${c.id}: 운영이익 합계가 정수가 아니거나 시드별 운영이익의 합과 다릅니다.`);
    }
    if (!sameList(bySeed.map((b) => b.seed), SEED_SETS.tuning)) {
      candidatesOk = false;
      return void problems.push(`${where} ${c.id}: 시드별 결과의 시드 목록이 공식 선정 시드와 다릅니다.`);
    }
    sums[e.id] = profitSum;
  });
  if (!candidatesOk) return;
  const again = selectCandidate(expected, sums);
  const sel = s.selection;
  if (!isObject(sel)) return void problems.push(`${where}.selection이 없습니다.`);
  if (sel.candidateId !== again.selected.id) {
    problems.push(`${where}: 기록된 선정 후보(${String(sel.candidateId)})가 선정 규칙으로 고른 후보와 다릅니다(규칙의 결과: ${again.selected.id}).`);
  }
  if (!isObject(sel.params) || paramsKey(sel.params) !== paramsKey(again.selected.params)) problems.push(`${where}: 선정 파라미터가 선정 후보의 파라미터와 다릅니다.`);
  if (sel.bestProfitSum !== again.bestProfitSum) problems.push(`${where}: 기록된 최고 운영이익 합계가 다시 계산한 값과 다릅니다.`);
  if (!isObject(selectedParams?.[key]) || paramsKey(selectedParams[key]) !== paramsKey(again.selected.params)) {
    problems.push(`selectedParams.${key}가 선정 규칙으로 고른 후보 ${again.selected.id}의 파라미터와 다릅니다.`);
  }
}

/**
 * @param {unknown} document 선정 결과 JSON을 파싱한 객체
 * @param {{ approvedSha256?: string, requireApproval?: boolean }} [options]
 * @returns {Readonly<{ resultSha256: string, approvedSha256: string | null, approved: boolean,
 *   selectedParams: object, candidateIds: Record<string, string> }>}
 */
export function verifySelectionDocument(document, { approvedSha256, requireApproval = false } = {}) {
  const problems = [];
  if (typeof requireApproval !== 'boolean') throw new TypeError('requireApproval은 true 또는 false여야 합니다.');
  if (!isObject(document) || !isObject(document.result)) throw new SelectionVerificationError(['선정 결과 문서에 result가 없습니다.']);
  const recorded = document.resultSha256;
  const computed = sha256Hex(JSON.stringify(document.result));
  if (typeof recorded !== 'string' || !HEX64.test(recorded)) problems.push('resultSha256이 64자리 소문자 16진수가 아닙니다.');
  else if (recorded !== computed) problems.push(`result의 SHA-256(${computed})이 기록된 resultSha256(${recorded})과 다릅니다(내용 변조 또는 손상).`);

  if (approvedSha256 !== undefined && approvedSha256 !== null) {
    if (typeof approvedSha256 !== 'string' || !HEX64.test(approvedSha256)) problems.push('승인 해시가 64자리 소문자 16진수가 아닙니다.');
    else if (approvedSha256 !== computed) problems.push(`선정 결과의 SHA-256(${computed})이 승인된 해시(${approvedSha256})와 다릅니다.`);
  } else if (requireApproval) {
    problems.push('최종 평가에는 별도로 확정한 승인 해시가 필요합니다.');
  }

  const r = document.result;
  if (r.kind !== 'parameter-tuning') problems.push(`kind가 parameter-tuning이 아닙니다: ${String(r.kind)}`);
  if (r.official !== true) problems.push('정식 파라미터 선정 실행(official: true)이 아닙니다.');
  const d = r.design;
  if (!isObject(d)) problems.push('design이 없습니다.');
  else {
    if (d.purpose !== OFFICIAL.purpose) problems.push(`선정 용도가 tuning이 아닙니다: ${String(d.purpose)}`);
    if (d.durationDays !== OFFICIAL.durationDays) problems.push(`운영 기간이 60일이 아닙니다: ${String(d.durationDays)}`);
    if (d.closingDiscount !== OFFICIAL.closingDiscount) problems.push('마감 할인이 꺼져 있지 않습니다.');
    if (!sameList(d.seeds, SEED_SETS.tuning)) problems.push('선정 시드 목록이 공식 파라미터 선정 시드 20개와 다릅니다.');
    if (!sameList(d.strategyKeys, STRATEGY_KEYS)) problems.push('전략 목록이 전략 4종과 다릅니다.');
    if (d.candidatesPerStrategy !== CANDIDATES_PER_STRATEGY) problems.push('전략별 후보 수가 25개가 아닙니다.');
  }
  const conditions = STRATEGY_KEYS.length * CANDIDATES_PER_STRATEGY;
  if (r.conditionCount !== conditions) problems.push(`실행 조건 수가 ${conditions}개가 아닙니다: ${String(r.conditionCount)}`);
  if (r.scenarioCount !== SEED_SETS.tuning.length) problems.push(`시나리오 수가 ${SEED_SETS.tuning.length}개가 아닙니다: ${String(r.scenarioCount)}`);
  if (r.executionCount !== conditions * SEED_SETS.tuning.length) problems.push(`실행 횟수가 ${conditions * SEED_SETS.tuning.length}회가 아닙니다: ${String(r.executionCount)}`);

  const strategies = r.strategies;
  if (!isObject(strategies) || !sameList(Object.keys(strategies), STRATEGY_KEYS)) problems.push('strategies의 전략 목록이 전략 4종과 다릅니다.');
  else for (const key of STRATEGY_KEYS) checkStrategy(key, strategies[key], r.selectedParams, problems);
  if (!isObject(r.selectedParams) || !sameList(Object.keys(r.selectedParams), STRATEGY_KEYS)) problems.push('selectedParams의 전략 목록이 전략 4종과 다릅니다.');

  let selectedParams = null;
  if (!problems.length) {
    try {
      selectedParams = assertSelectedParams(r.selectedParams);
    } catch (e) {
      problems.push(`선정 파라미터 검사 실패: ${e.message}`);
    }
  }
  if (problems.length) throw new SelectionVerificationError(problems);
  return Object.freeze({
    resultSha256: computed,
    approvedSha256: approvedSha256 ?? null,
    approved: approvedSha256 === computed,
    selectedParams,
    candidateIds: Object.freeze(Object.fromEntries(STRATEGY_KEYS.map((k) => [k, strategies[k].selection.candidateId]))),
  });
}
