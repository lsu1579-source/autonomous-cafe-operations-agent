#!/usr/bin/env node
/**
 * 파라미터 선정 실험 (정식 설계: 60일, tune-1 ~ tune-20, 마감 할인 끔, 네 전략 × 후보 25개 = 2,000회 운영)
 *
 * 사용:
 *   node scripts/experiment/tune.mjs --out <결과 JSON 경로>
 *
 * - 결과 파일에는 설계(시드·기간·후보·선정 규칙), 후보별 집계, 전략별 선정 결과, 선정 파라미터(selectedParams, 승인 전 제안),
 *   실제 실행 횟수, 실행 정보(git 커밋, Node 버전, 시각, 소요 시간)가 들어간다.
 * - 대량 원시 로그는 저장하지 않는다. 결과 파일은 저장소 밖에 두는 것을 권장한다(저장소에 커밋하지 않음).
 * - 최종 평가용 시드는 쓰지 않는다.
 */
import { parseArgs } from 'node:util';
import { runTuning, TUNING_DESIGN } from '../../src/experiment/tuning.js';
import { STRATEGY_KEYS } from '../../src/experiment/candidates.js';
import { baseRunInfo, progressPrinter, writeResultFile } from './common.mjs';

const { values } = parseArgs({ options: { out: { type: 'string' }, quiet: { type: 'boolean', default: false } } });
if (!values.out) {
  console.error('사용: node scripts/experiment/tune.mjs --out <결과 JSON 경로>');
  process.exit(2);
}

const startedAt = Date.now();
const result = runTuning({ onProgress: values.quiet ? undefined : progressPrinter('파라미터 선정') });
const runInfo = {
  ...baseRunInfo('node scripts/experiment/tune.mjs --out <path>', startedAt),
  note: 'runInfo는 실행할 때마다 달라질 수 있다. 재현성 비교는 result(resultSha256)로 한다.',
};
const hash = writeResultFile(values.out, result, runInfo);

const won = (v) => Math.round(v).toLocaleString('en-US');
const pct = (v) => (v === null ? 'null' : `${(v * 100).toFixed(2)}%`);
console.log(`파라미터 선정: ${TUNING_DESIGN.durationDays}일, 시드 ${result.design.seeds.length}개, 조건 ${result.conditionCount}개, 실제 실행 ${result.executionCount}회`);
for (const key of STRATEGY_KEYS) {
  const s = result.strategies[key];
  const sel = s.candidates.find((c) => c.id === s.selection.candidateId);
  const def = s.candidates.find((c) => c.id === s.defaultCandidateId);
  console.log(
    `${s.label}: 선정 ${sel.id} ${JSON.stringify(sel.params)} 평균 이익 ${won(sel.summary.profit.mean)}, 폐기율 ${pct(sel.summary.ratios.wasteRate)}, ` +
      `충족률 ${pct(sel.summary.ratios.fillRate)} / 기본 ${def.id} ${won(def.summary.profit.mean)} / 동점 ${s.selection.tieBroken} / 경계 ${s.selection.boundary.details.join(', ') || '아님'}`,
  );
}
console.log(`결과: ${values.out} (resultSha256 ${hash})`);
