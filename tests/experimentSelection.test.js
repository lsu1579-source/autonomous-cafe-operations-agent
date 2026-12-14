import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PARAMETER_CANDIDATES, STRATEGY_KEYS, paramsKey } from '../src/experiment/candidates.js';
import { SEED_SETS } from '../src/experiment/seeds.js';
import { buildTuningResult } from '../src/experiment/tuning.js';
import { SelectionVerificationError, verifySelectionDocument } from '../src/experiment/selectionVerification.js';
import { runEvaluation } from '../src/experiment/evaluation.js';
import { FINAL_REQUIREMENTS } from '../src/experiment/criteria.js';
import { buildFinalEvaluationPlan } from '../src/experiment/plan.js';
import { makeRunRecord } from './support/experimentFixtures.js';

/**
 * 정식 선정 결과와 같은 형태의 합성 문서 (시뮬레이션 없이 실행 요약을 손으로 만든다).
 * 후보 운영이익 = 1,000,000 − 10,000 × |후보 순서 − 5| + 시드 번호 → 전략마다 c06이 유일한 최고.
 */
function syntheticOfficialResult() {
  const runs = {};
  for (const key of STRATEGY_KEYS) {
    for (const c of PARAMETER_CANDIDATES[key]) {
      runs[c.id] = SEED_SETS.tuning.map((seed, si) => ({
        ...makeRunRecord(seed, { products: { sandwich: { operatingProfit: 1_000_000 - 10_000 * Math.abs(c.index - 5) + si, receivedQuantity: 100, totalDemand: 100 } } }),
        fingerprints: { scenario: '0'.repeat(64), result: '1'.repeat(64) },
      }));
    }
  }
  const experiment = {
    durationDays: 60,
    purpose: 'tuning',
    seeds: SEED_SETS.tuning,
    conditions: Array.from({ length: 100 }, (_, i) => ({ key: `k${i}` })),
    runs,
    executionCount: 2000,
    scenarioCount: 20,
    scenarioFingerprints: Object.fromEntries(SEED_SETS.tuning.map((s) => [s, '0'.repeat(64)])),
  };
  return JSON.parse(JSON.stringify(buildTuningResult({ experiment })));
}

/** tune.mjs와 같은 방법(JSON.stringify(result)의 SHA-256)으로 문서를 만든다. 해시는 Node crypto로 따로 계산한다. */
const nodeHash = (result) => createHash('sha256').update(JSON.stringify(result)).digest('hex');
const makeDoc = (result) => ({ resultSha256: nodeHash(result), runInfo: { note: 'synthetic' }, result });

const BASE = syntheticOfficialResult();
const VALID = makeDoc(BASE);
const APPROVED = VALID.resultSha256;

/** 시나리오 생성 함수 대역: 호출되면 기록하고 멈춘다(실제 최종 평가 시나리오는 만들지 않는다). */
function generationSpy() {
  const calls = [];
  const generate = (opts) => {
    calls.push(opts.seed);
    throw new Error('GENERATION_REACHED');
  };
  return { generate, calls };
}

const finalArgs = (extra) => ({
  purpose: 'evaluation',
  seeds: SEED_SETS.evaluation,
  allowEvaluationSeeds: true,
  durationDays: 60,
  ...extra,
});

/** 잘못된 선정 결과: 검증 오류, 최종 평가는 시나리오 생성 전에 거부 */
function assertRejected(doc, approved, pattern) {
  assert.throws(() => verifySelectionDocument(doc, { approvedSha256: approved, requireApproval: true }), (e) => {
    assert.ok(e instanceof SelectionVerificationError, e.message);
    assert.match(e.message, pattern);
    return true;
  });
  const spy = generationSpy();
  assert.throws(() => runEvaluation(finalArgs({ selectionDocument: doc, approvedSelectionSha256: approved, generate: spy.generate })), SelectionVerificationError);
  assert.deepEqual(spy.calls, [], '시나리오 생성 함수가 호출되지 않았다');
}

/** result를 고친 뒤 내부 해시를 다시 계산한 문서 (승인 해시는 새로 계산한 값으로 맞춰 다른 검사만 보게 한다) */
function rehashed(mutate) {
  const result = structuredClone(BASE);
  mutate(result);
  return makeDoc(result);
}

test('정상 선정 결과: 무결성·승인·정식 조건·후보·선정 규칙 검증 통과, 선정 해시와 파라미터를 돌려준다', () => {
  const v = verifySelectionDocument(VALID, { approvedSha256: APPROVED, requireApproval: true });
  assert.equal(v.resultSha256, APPROVED, '순수 JS SHA-256 = Node crypto');
  assert.equal(v.approved, true);
  assert.deepEqual({ ...v.candidateIds }, Object.fromEntries(STRATEGY_KEYS.map((k) => [k, `${k}-c06`])));
  for (const k of STRATEGY_KEYS) assert.equal(paramsKey(v.selectedParams[k]), paramsKey(PARAMETER_CANDIDATES[k][5].params));
  // 최종 평가: 검증을 통과하면 첫 공식 평가 시드의 시나리오 생성 단계에 이른다(대역이 그 자리에서 멈춘다)
  const spy = generationSpy();
  assert.throws(() => runEvaluation(finalArgs({ selectionDocument: VALID, approvedSelectionSha256: APPROVED, generate: spy.generate })), /GENERATION_REACHED/);
  assert.deepEqual(spy.calls, [SEED_SETS.evaluation[0]]);
  // 승인 해시 없이 무결성만 확인(개발·테스트용)
  assert.equal(verifySelectionDocument(VALID).approved, false);
});

test('변조·손상: result 내용 변경, 기록된 해시 불일치, 내부 해시를 다시 계산했지만 승인 해시와 다름', () => {
  const tampered = structuredClone(VALID);
  tampered.result.strategies.fixedOrder.candidates[0].summary.bySeed[0].operatingProfit += 1;
  assertRejected(tampered, APPROVED, /기록된 resultSha256.*다릅니다/);

  const wrongHash = { ...structuredClone(VALID), resultSha256: 'f'.repeat(64) };
  assertRejected(wrongHash, APPROVED, /기록된 resultSha256.*다릅니다/);
  assertRejected({ ...structuredClone(VALID), resultSha256: 'not-a-hash' }, APPROVED, /64자리/);

  const consistent = rehashed((r) => (r.strategies.targetStock.candidates[3].summary.profit.mean += 1));
  assert.equal(verifySelectionDocument(consistent).resultSha256, consistent.resultSha256, '내부 해시는 맞다');
  assertRejected(consistent, APPROVED, /승인된 해시.*다릅니다/);
  assertRejected(VALID, undefined, /승인 해시가 필요합니다/);
  assertRejected(VALID, APPROVED.toUpperCase(), /승인 해시가 64자리 소문자/);
});

test('정식 선정 조건: official false, 시드 목록, 운영 기간, 할인 설정, 실행 횟수가 다르면 거부', () => {
  const cases = [
    [(r) => (r.official = false), /official: true/],
    [(r) => (r.kind = 'other'), /kind/],
    [(r) => (r.design.seeds[19] = SEED_SETS.development[0]), /선정 시드 목록/],
    [(r) => r.design.seeds.reverse(), /선정 시드 목록/],
    [(r) => (r.design.durationDays = 30), /60일/],
    [(r) => (r.design.closingDiscount = true), /마감 할인/],
    [(r) => (r.design.purpose = 'development'), /용도/],
    [(r) => (r.executionCount = 1999), /실행 횟수/],
    [(r) => (r.conditionCount = 99), /실행 조건 수/],
    [(r) => (r.scenarioCount = 19), /시나리오 수/],
    [(r) => (r.design.candidatesPerStrategy = 24), /후보 수/],
    [(r) => delete r.strategies.adaptiveAgent, /전략 목록/],
    [(r) => (r.strategies.movingAverage.candidates[0].summary.seeds[0] = 'other'), /시드 목록/],
  ];
  for (const [mutate, pattern] of cases) {
    const doc = rehashed(mutate);
    assertRejected(doc, doc.resultSha256, pattern);
  }
});

test('선정 파라미터가 후보 목록에 없거나 선정 규칙에 맞지 않으면 거부', () => {
  // 후보 목록에 없는 파라미터 (선정·selectedParams·후보를 모두 같은 값으로 바꿈)
  const notCandidate = rehashed((r) => {
    r.strategies.fixedOrder.candidates[5].params.orderFactor = 0.83;
    r.strategies.fixedOrder.selection.params.orderFactor = 0.83;
    r.selectedParams.fixedOrder.orderFactor = 0.83;
  });
  assertRejected(notCandidate, notCandidate.resultSha256, /후보 목록의 fixedOrder-c06 항목과 다릅니다/);
  // selectedParams만 다른 후보로 바꿈
  const otherParams = rehashed((r) => (r.selectedParams.movingAverage = { ...PARAMETER_CANDIDATES.movingAverage[0].params }));
  assertRejected(otherParams, otherParams.resultSha256, /selectedParams\.movingAverage/);
  // 선정 규칙에 맞지 않는 후보(최고가 아닌 기본 후보)를 선정으로 기록
  const wrongPick = rehashed((r) => {
    const def = PARAMETER_CANDIDATES.adaptiveAgent[0];
    r.strategies.adaptiveAgent.selection.candidateId = def.id;
    r.strategies.adaptiveAgent.selection.params = { ...def.params };
    r.selectedParams.adaptiveAgent = { ...def.params };
  });
  assertRejected(wrongPick, wrongPick.resultSha256, /선정 규칙으로 고른 후보와 다릅니다\(규칙의 결과: adaptiveAgent-c06\)/);
  // 운영이익 합계가 시드별 합과 맞지 않음
  const badSum = rehashed((r) => (r.strategies.targetStock.candidates[2].summary.profit.sum += 5));
  assertRejected(badSum, badSum.resultSha256, /시드별 운영이익의 합과 다릅니다/);
  // 시드별 결과 순서가 공식 선정 시드 순서와 다름 (합계는 그대로)
  const reordered = rehashed((r) => r.strategies.fixedOrder.candidates[4].summary.bySeed.reverse());
  assertRejected(reordered, reordered.resultSha256, /시드별 결과의 시드 목록이 공식 선정 시드와 다릅니다/);
  // 기록된 최고 운영이익 합계만 다름
  const wrongBest = rehashed((r) => (r.strategies.targetStock.selection.bestProfitSum += 1));
  assertRejected(wrongBest, wrongBest.resultSha256, /최고 운영이익 합계/);
  // selection.params만 다른 후보의 파라미터 (candidateId·selectedParams는 정상)
  const wrongSelParams = rehashed((r) => (r.strategies.movingAverage.selection.params = { ...PARAMETER_CANDIDATES.movingAverage[0].params }));
  assertRejected(wrongSelParams, wrongSelParams.resultSha256, /선정 파라미터가 선정 후보의 파라미터와 다릅니다/);
});

test('최종 평가 모드 사전 검증: 선정 결과·승인 해시·공식 시드·운영 기간·판정 기준이 맞지 않으면 시나리오 생성 전에 거부', () => {
  const cases = [
    [{ selectionDocument: undefined }, /선정 결과 문서/],
    [{ selectionDocument: VALID, approvedSelectionSha256: APPROVED, allowEvaluationSeeds: false }, /allowEvaluationSeeds/],
    [{ selectionDocument: VALID, approvedSelectionSha256: APPROVED, seeds: [...SEED_SETS.evaluation].reverse() }, /공식 평가 시드/],
    [{ selectionDocument: VALID, approvedSelectionSha256: APPROVED, seeds: SEED_SETS.evaluation.slice(0, 99) }, /공식 평가 시드/],
    [{ selectionDocument: VALID, approvedSelectionSha256: APPROVED, durationDays: 30 }, /60일/],
    [{ selectionDocument: VALID, approvedSelectionSha256: APPROVED, requirements: { ...FINAL_REQUIREMENTS } }, /요구 조건/],
    [
      { selectionDocument: VALID, approvedSelectionSha256: APPROVED, plan: buildFinalEvaluationPlan(Object.fromEntries(STRATEGY_KEYS.map((k) => [k, PARAMETER_CANDIDATES[k][0].params]))) },
      /선정 파라미터가 검증된 선정 결과와 다릅니다/,
    ],
  ];
  for (const [extra, pattern] of cases) {
    const spy = generationSpy();
    assert.throws(() => runEvaluation(finalArgs({ ...extra, generate: spy.generate })), pattern);
    assert.deepEqual(spy.calls, [], String(pattern));
  }
  // 개발·테스트용 실행도 선정 결과를 넘기면 무결성을 검사한다(승인 해시는 선택)
  const spy = generationSpy();
  const tampered = structuredClone(VALID);
  tampered.result.official = false;
  assert.throws(() => runEvaluation({ purpose: 'test', seeds: ['sel-a'], durationDays: 30, selectionDocument: tampered, generate: spy.generate }), SelectionVerificationError);
  assert.throws(() => runEvaluation({ purpose: 'test', seeds: ['sel-a'], durationDays: 30, approvedSelectionSha256: APPROVED, generate: spy.generate }), TypeError);
  assert.deepEqual(spy.calls, []);
  // 검증된 문서로 만든 계획과 같은 계획을 넘기면 허용 (생성 단계에 이른다)
  const spy2 = generationSpy();
  const plan = buildFinalEvaluationPlan(verifySelectionDocument(VALID).selectedParams);
  assert.throws(() => runEvaluation(finalArgs({ plan, selectionDocument: VALID, approvedSelectionSha256: APPROVED, generate: spy2.generate })), /GENERATION_REACHED/);
  assert.equal(spy2.calls.length, 1);
});
