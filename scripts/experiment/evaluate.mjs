#!/usr/bin/env node
/**
 * 최종 평가 실행 (승인 뒤에만). 주요 비교 조건 6개 + 기본 파라미터 추가 비교 4개, 재현성 재실행, AC1 ~ AC5 판정.
 *
 * 사용:
 *   node scripts/experiment/evaluate.mjs --selection <선정 결과 JSON> --approved-selection-sha256 <승인 해시> \
 *     --purpose evaluation --allow-evaluation-seeds --out <결과 JSON>
 *   node scripts/experiment/evaluate.mjs --selection <선정 결과 JSON> --purpose development --out <결과 JSON>   (흐름 점검용)
 *
 * - --selection: tune.mjs가 쓴 선정 결과 파일 { resultSha256, runInfo, result }.
 * - 최종 평가(--purpose evaluation)는 시나리오를 만들기 전에 선정 결과를 검증한다(selectionVerification.js):
 *   result의 SHA-256 재계산 = 기록된 resultSha256 = 별도로 확정한 승인 해시(--approved-selection-sha256),
 *   정식 선정(official, 60일, 공식 선정 시드 20개, 전략 4종, 후보 25개, 할인 끔), 후보 목록 일치, 선정 규칙 재적용.
 *   하나라도 실패하면 평가용 시나리오를 만들지 않고 종료 코드 2로 끝낸다. --allow-evaluation-seeds도 필요하다.
 * - development는 dev-1 ~ dev-10으로 같은 흐름을 점검한다(선정 결과 무결성은 같은 방법으로 검사하고 승인 해시는 선택.
 *   AC1 ~ AC4는 조건 불일치로 판단 불가).
 * - AC5 정보 접근 근거: criteria.AC5_EVIDENCE.informationAccess의 테스트 파일을 실행해 통과 여부를 넘긴다.
 * - 결과에는 사용한 선정 결과의 SHA-256, 승인 해시, 선정 후보 id, 선정 파라미터(result.selection)가 기록된다.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runEvaluation } from '../../src/experiment/evaluation.js';
import { AC5_EVIDENCE } from '../../src/experiment/criteria.js';
import { SEED_SETS } from '../../src/experiment/seeds.js';
import { verifySelectionDocument } from '../../src/experiment/selectionVerification.js';
import { baseRunInfo, progressPrinter, runTestFiles, sha256, writeResultFile } from './common.mjs';

const { values } = parseArgs({
  options: {
    selection: { type: 'string' },
    'approved-selection-sha256': { type: 'string' },
    purpose: { type: 'string', default: 'development' },
    out: { type: 'string' },
    'allow-evaluation-seeds': { type: 'boolean', default: false },
  },
});
const usage =
  '사용: node scripts/experiment/evaluate.mjs --selection <파일> [--approved-selection-sha256 <해시>] --purpose development|evaluation [--allow-evaluation-seeds] --out <파일>';
if (!values.selection || !values.out || !['development', 'evaluation'].includes(values.purpose)) {
  console.error(usage);
  process.exit(2);
}
const finalMode = values.purpose === 'evaluation';
if (finalMode && !values['allow-evaluation-seeds']) {
  console.error('최종 평가용 시드는 승인 뒤 --allow-evaluation-seeds를 붙여야 실행합니다.');
  process.exit(2);
}
if (finalMode && !values['approved-selection-sha256']) {
  console.error('최종 평가에는 별도로 확정한 선정 결과 승인 해시(--approved-selection-sha256)가 필요합니다.');
  process.exit(2);
}

const doc = JSON.parse(readFileSync(values.selection, 'utf8'));
// 시나리오를 만들기 전에 먼저 검증한다(runEvaluation도 같은 검증을 다시 한다). Node crypto로도 해시를 교차 확인한다.
let verified;
try {
  verified = verifySelectionDocument(doc, { approvedSha256: values['approved-selection-sha256'], requireApproval: finalMode });
  if (sha256(JSON.stringify(doc.result)) !== verified.resultSha256) throw new Error('Node crypto SHA-256과 순수 SHA-256이 다릅니다.');
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
console.log(`선정 결과 검증 통과: SHA-256 ${verified.resultSha256}, 승인 해시 일치 ${verified.approved}, 선정 ${JSON.stringify(verified.candidateIds)}`);

const startedAt = Date.now();
const evidence = runTestFiles(AC5_EVIDENCE.informationAccess.testFiles);
const result = runEvaluation({
  seeds: SEED_SETS[values.purpose],
  purpose: values.purpose,
  allowEvaluationSeeds: values['allow-evaluation-seeds'],
  selectionDocument: doc,
  ...(values['approved-selection-sha256'] ? { approvedSelectionSha256: values['approved-selection-sha256'] } : {}),
  informationAccessEvidence: { passed: evidence.passed, testFiles: evidence.testFiles },
  onProgress: progressPrinter('평가 실행'),
});
const runInfo = {
  ...baseRunInfo(`node scripts/experiment/evaluate.mjs --purpose ${values.purpose}`, startedAt),
  selectionFile: values.selection,
  informationAccessTests: evidence,
};
const hash = writeResultFile(values.out, result, runInfo);
console.log(
  `평가(${values.purpose}): 논리 조건 ${result.logicalConditionCount}개, 실제 실행 조건 ${result.executionConditionCount}개, ` +
    `실행 ${result.executionCount}회 + 재현성 재실행 ${result.reproducibilityExecutionCount}회 (재현성 ${result.reproducibility?.passed})`,
);
for (const c of result.criteria) console.log(`${c.id} ${c.status} ${c.title}`);
console.log(`종합: ${result.overallStatus} / 결과: ${values.out} (resultSha256 ${hash})`);
