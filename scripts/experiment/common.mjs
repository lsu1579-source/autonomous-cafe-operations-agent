/**
 * 실험 명령어 공통 도구 (Node.js 전용: 파일 쓰기, git 정보, 테스트 실행)
 *
 * 실험 계산은 src/experiment/의 순수 모듈이 하고, 이 파일은 입출력만 맡는다.
 * 결과 JSON은 결정론적 부분(result)과 실행할 때마다 달라질 수 있는 정보(runInfo: 시각, 소요 시간, Node 버전,
 * git 상태)를 나눠 담는다. 재현성 비교는 result와 그 SHA-256(resultSha256)으로 한다.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** git 커밋과 작업 트리 변경 여부 (git이 없으면 null) */
export function gitInfo() {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' });
    return { commit, dirty: status.trim() !== '', changedFiles: status.split('\n').filter(Boolean).map((l) => l.slice(3)) };
  } catch {
    return null;
  }
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** 결정론적 결과와 실행 정보를 나눠 JSON 파일로 쓴다. */
export function writeResultFile(path, result, runInfo) {
  const resultJson = JSON.stringify(result);
  const doc = { resultSha256: sha256(resultJson), runInfo, result };
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(resolve(path), `${JSON.stringify(doc, null, 2)}\n`);
  return doc.resultSha256;
}

/** 실행 정보 (매번 달라질 수 있으므로 결정론적 결과와 분리) */
export function baseRunInfo(command, startedAt) {
  return {
    command,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    node: process.version,
    git: gitInfo(),
  };
}

/** 지정한 테스트 파일만 node --test로 실행해 통과 여부를 돌려준다(AC5 정보 접근 근거). */
export function runTestFiles(testFiles) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...testFiles], { cwd: REPO_ROOT, encoding: 'utf8' });
  const num = (name) => {
    const m = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(r.stdout);
    return m ? Number(m[1]) : null;
  };
  return { passed: r.status === 0, testFiles: [...testFiles], tests: num('tests'), pass: num('pass'), fail: num('fail'), exitCode: r.status };
}

/** 진행 표시 (표준 오류 출력) */
export function progressPrinter(label) {
  let last = -1;
  return ({ done, total }) => {
    const pct = Math.floor((done / total) * 100);
    if (pct !== last && (pct % 5 === 0 || done === total)) {
      last = pct;
      process.stderr.write(`\r${label}: ${done}/${total} (${pct}%)`);
      if (done === total) process.stderr.write('\n');
    }
  };
}
