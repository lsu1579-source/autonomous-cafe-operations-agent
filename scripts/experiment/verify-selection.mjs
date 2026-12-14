#!/usr/bin/env node
/**
 * 파라미터 선정 결과 파일 검증 (시나리오를 만들거나 운영하지 않는다)
 *
 * 사용:
 *   node scripts/experiment/verify-selection.mjs --selection <선정 결과 JSON> [--approved-sha256 <승인 해시>]
 *
 * - 승인 절차: 검토자가 확정한 승인 해시를 --approved-sha256으로 넘겨, 지금 입력 파일의 result가 그 해시와 같은지 확인한다.
 *   파일 안의 resultSha256은 파일과 함께 다시 계산할 수 있으므로 그것만으로는 승인 여부를 알 수 없다.
 * - 검사 항목은 selectionVerification.verifySelectionDocument와 같다(무결성, 승인 해시, 정식 선정 조건, 후보 목록, 선정 규칙).
 *   SHA-256은 순수 JS 구현과 Node crypto 두 가지로 계산해 서로 같은지도 확인한다.
 * - 통과하면 종료 코드 0, 실패하면 문제 목록을 출력하고 종료 코드 1.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { verifySelectionDocument } from '../../src/experiment/selectionVerification.js';
import { sha256 } from './common.mjs';

const { values } = parseArgs({ options: { selection: { type: 'string' }, 'approved-sha256': { type: 'string' } } });
if (!values.selection) {
  console.error('사용: node scripts/experiment/verify-selection.mjs --selection <선정 결과 JSON> [--approved-sha256 <승인 해시>]');
  process.exit(2);
}
const doc = JSON.parse(readFileSync(values.selection, 'utf8'));
try {
  const v = verifySelectionDocument(doc, { approvedSha256: values['approved-sha256'], requireApproval: values['approved-sha256'] !== undefined });
  const nodeHash = sha256(JSON.stringify(doc.result));
  if (nodeHash !== v.resultSha256) throw new Error(`Node crypto SHA-256(${nodeHash})과 순수 SHA-256(${v.resultSha256})이 다릅니다.`);
  console.log(`검증 통과: result SHA-256 ${v.resultSha256} (순수 JS = Node crypto)`);
  console.log(v.approvedSha256 ? `승인 해시 일치: ${v.approvedSha256}` : '승인 해시를 넘기지 않아 승인 여부는 확인하지 않았습니다.');
  console.log(`선정 후보: ${JSON.stringify(v.candidateIds)}`);
  console.log(`선정 파라미터: ${JSON.stringify(v.selectedParams)}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
