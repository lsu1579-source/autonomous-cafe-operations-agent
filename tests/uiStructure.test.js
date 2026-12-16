/**
 * 웹 UI 구조 테스트: 핵심 코드와 UI의 분리, 공식 결과와 단일 시뮬레이션의 분리, 정적 사이트 조건(상대 경로, 외부 자원 없음)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractModuleSpecifiers, findPrivateModuleAccess } from './support/importGuard.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => relative(REPO_ROOT, p).split('\\').join('/');

function listJs(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return listJs(p);
    return /\.m?js$/.test(name) ? [p] : [];
  });
}

const UI_FILES = [...listJs(join(REPO_ROOT, 'src/ui')), join(REPO_ROOT, 'src/main.js')].map(rel).sort();
const read = (p) => readFileSync(join(REPO_ROOT, p), 'utf8');

/** 화면 없이(Node에서도) 쓰는 순수 모듈 */
const PURE_UI = ['src/ui/format.js', 'src/ui/simulationRunner.js', 'src/ui/runController.js', 'src/ui/viewModel.js', 'src/ui/charts.js', 'src/ui/officialViewModel.js', 'src/ui/modelInfo.js', 'src/ui/officialData.js'];

test('UI 파일 목록: 진입점, 순수 모듈, 화면 모듈', () => {
  for (const f of [...PURE_UI, 'src/ui/dom.js', 'src/main.js', 'src/ui/views/simulationView.js', 'src/ui/views/officialView.js', 'src/ui/views/modelView.js']) {
    assert.ok(UI_FILES.includes(f), f);
  }
});

test('핵심 코드(시뮬레이터·전략·에이전트·설정·실험 도구·스크립트)는 UI 코드를 import하지 않는다', () => {
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/sim', 'src/agent', 'src/strategies', 'src/config', 'src/experiment', 'scripts'],
    privateModules: UI_FILES,
    projectBasePaths: ['/autonomous-cafe-operations-agent/'],
  });
  assert.deepEqual(violations, []);
});

test('UI 모듈은 모두 구문 분석되고, import는 저장소 안 상대 경로의 실제 파일만 가리킨다 (CDN·외부 라이브러리 없음)', () => {
  for (const f of UI_FILES) {
    const { specifiers, unresolvable, errors } = extractModuleSpecifiers(read(f));
    assert.deepEqual(errors, [], `${f}: 구문 분석 오류`);
    assert.deepEqual(unresolvable, [], `${f}: 대상을 알 수 없는 동적 import`);
    for (const spec of specifiers) {
      assert.match(spec, /^\.\.?\//, `${f}: 상대 경로가 아님: ${spec}`);
      assert.ok(existsSync(resolve(REPO_ROOT, dirname(f), spec)), `${f}: 파일 없음: ${spec}`);
    }
  }
});

test('순수 UI 모듈은 DOM에 의존하지 않고 Node에서 import된다', async () => {
  for (const f of PURE_UI) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\b(document|window|localStorage|fetch)\b/, f);
    await import(join(REPO_ROOT, f));
  }
});

test('UI 코드는 innerHTML·eval·new Function·외부 네트워크 요청을 쓰지 않는다', () => {
  for (const f of UI_FILES) {
    const src = read(f);
    assert.doesNotMatch(src, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|\beval\(|new Function\(/, f);
    assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/, f);
    // http(s) 주소는 SVG 이름공간 식별자만 허용 (요청하지 않는 문자열)
    const urls = src.match(/https?:\/\/[^\s'"`)]+/g) ?? [];
    assert.deepEqual(urls.filter((u) => u !== 'http://www.w3.org/2000/svg'), [], f);
  }
});

test('공식 결과 화면은 시뮬레이션 실행 모듈을 쓰지 않고, 단일 시뮬레이션 화면 데이터는 공식 결과 표를 쓰지 않는다', () => {
  const officialSide = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/ui/officialViewModel.js', 'src/ui/views/officialView.js'],
    privateModules: ['src/sim/engine.js', 'src/sim/scenario.js', 'src/ui/simulationRunner.js', 'src/ui/viewModel.js'],
  });
  assert.deepEqual(officialSide, []);
  const simSide = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/ui/viewModel.js', 'src/ui/views/simulationView.js', 'src/ui/views/replayView.js', 'src/ui/views/learningView.js'],
    privateModules: ['src/ui/officialViewModel.js', 'src/ui/views/officialView.js'],
  });
  assert.deepEqual(simSide, []);
});

test('진입점은 페이지를 열 때 시뮬레이션이나 공식 평가를 자동 실행하지 않는다 (실행은 버튼 제출에서만)', () => {
  const main = read('src/main.js');
  assert.doesNotMatch(main, /runUiSimulation|runSimulation|runEvaluation|runExperiment/);
  const view = read('src/ui/views/simulationView.js');
  const calls = view.match(/runUiSimulationAsync\(/g) ?? [];
  assert.equal(calls.length, 1);
  assert.match(view, /addEventListener\('submit'|onsubmit/);
  // 공식 평가 실행 도구는 UI 어디에서도 import하지 않는다
  for (const f of UI_FILES) assert.doesNotMatch(read(f), /experiment\/(evaluation|runner|tuning|plan)\.js/, f);
});

test('index.html과 CSS: 상대 경로만 쓰고 외부 글꼴·CDN·스크립트를 불러오지 않는다', () => {
  const html = read('index.html');
  const refs = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(refs.sort(), ['#main', 'css/style.css', 'src/main.js']);
  for (const r of refs) if (!r.startsWith('#')) assert.ok(existsSync(join(REPO_ROOT, r)), r);
  assert.match(html, /<script type="module" src="src\/main\.js"><\/script>/);
  assert.match(html, /<html lang="ko">/);
  assert.match(html, /Autonomous Café Operations Agent/);
  assert.match(html, /자율형 카페 운영 시뮬레이터/);
  const css = read('css/style.css');
  assert.doesNotMatch(css, /@import|url\(|gradient\(/);
  assert.doesNotMatch(css + html, /https?:\/\/(?!localhost)/);
});

test('런타임 의존성을 추가하지 않았다 (package.json에 dependencies 없음, 개발 도구는 acorn뿐)', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies ?? {}), ['acorn']);
  assert.deepEqual(pkg.scripts, { test: 'node --test' });
});
