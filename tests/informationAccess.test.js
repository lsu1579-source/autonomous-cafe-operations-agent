import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateScenario, groupOrderId } from '../src/sim/scenario.js';
import { getObservation, getPreOpeningObservation } from '../src/sim/observation.js';
import { extractModuleSpecifiers, findPrivateModuleAccess } from './support/importGuard.js';

const scenario = generateScenario({ seed: 'info', durationDays: 90 });
const ALLOWED_KEYS = [
  'day',
  'durationDays',
  'dayOfWeek',
  'dayName',
  'isExamPeriod',
  'examPeriodName',
  'weatherForecast',
  'knownGroupOrders',
];
const FORBIDDEN = /demand|multiplier|expected|walkin|cv|profile|noise|seed|config|scenario|rng/i;

function collectKeys(value, keys = []) {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      collectKeys(v, keys);
    }
  }
  return keys;
}

test('관측 정보에는 허용된 공개 항목만 있고 수요·배율 정보가 없다', () => {
  for (let day = 0; day < scenario.days.length; day++) {
    const obs = getObservation(scenario, day);
    assert.deepEqual(Object.keys(obs).sort(), [...ALLOWED_KEYS].sort());
    for (const k of collectKeys(obs)) assert.doesNotMatch(k, FORBIDDEN, `day ${day}: ${k}`);
  }
});

test('개업 전 관측 정보도 같은 공개 항목만 담는다', () => {
  for (const durationDays of [30, 60, 90]) {
    const s = generateScenario({ seed: `pre-keys-${durationDays}`, durationDays });
    const obs = getPreOpeningObservation(s);
    assert.deepEqual(Object.keys(obs).sort(), [...ALLOWED_KEYS].sort());
    for (const k of collectKeys(obs)) assert.doesNotMatch(k, FORBIDDEN, k);
    assert.equal(obs.day, -1);
    assert.equal(obs.durationDays, durationDays);
    assert.deepEqual(obs.weatherForecast.map((f) => f.day), [0, 1]);
    assert.ok(obs.knownGroupOrders.every((o) => o.announcedDay <= -1 && o.dueDay >= 0));
    assert.ok(Object.isFrozen(obs) && Object.isFrozen(obs.knownGroupOrders));
  }
});

test('날씨 예보: 정확도 100%이며 오늘부터 2일 뒤까지, 운영 기간 안에서만 공개된다', () => {
  const obs = getObservation(scenario, 10);
  assert.deepEqual(
    obs.weatherForecast.map((f) => f.day),
    [10, 11, 12],
  );
  for (const f of obs.weatherForecast) assert.equal(f.weather, scenario.days[f.day].weather);
  const last = getObservation(scenario, 89);
  assert.deepEqual(last.weatherForecast.map((f) => f.day), [89]);
});

test('단체 주문은 접수일부터 납품일까지만 보이고, 접수 전에는 보이지 않는다', () => {
  assert.ok(scenario.groupOrders.length > 0);
  for (const order of scenario.groupOrders) {
    for (let day = 0; day < scenario.days.length; day++) {
      const visible = getObservation(scenario, day).knownGroupOrders.some((o) => o.id === order.id);
      assert.equal(visible, day >= order.announcedDay && day <= order.dueDay, `${order.id} day ${day}`);
    }
  }
});

test('개업 전 접수 주문은 0일차 관측에 음수 접수일 그대로 공개된다', () => {
  const s = Array.from({ length: 200 }, (_, i) => generateScenario({ seed: `pre-${i}`, durationDays: 30 })).find((x) =>
    x.groupOrders.some((o) => o.announcedDay < 0),
  );
  assert.ok(s, '개업 전 접수 주문이 있는 시나리오가 있어야 한다');
  const order = s.groupOrders.find((o) => o.announcedDay < 0);
  const seen = getObservation(s, 0).knownGroupOrders.find((o) => o.id === order.id);
  assert.ok(seen);
  assert.equal(seen.announcedDay, order.announcedDay);
  assert.ok(seen.announcedDay < 0);
  // 0일차 관측에서도 개업 전 접수(음수)와 0일차 접수(0)는 접수일로 구분된다.
  for (const o of getObservation(s, 0).knownGroupOrders) assert.ok(o.announcedDay <= 0);
});

test('단체 주문 ID는 공개된 납품일로만 정해지고 유일하다', () => {
  assert.equal(groupOrderId(5), 'G-D005');
  for (let i = 0; i < 50; i++) {
    const s = generateScenario({ seed: `id-${i}`, durationDays: 90 });
    const ids = s.groupOrders.map((o) => o.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const o of s.groupOrders) assert.equal(o.id, groupOrderId(o.dueDay));
  }
});

test('회귀: 공개된 단체 주문의 ID로 아직 접수되지 않은 주문을 추론할 수 없다 (1,000개 시나리오)', () => {
  let checkedOrders = 0;
  for (let i = 0; i < 1000; i++) {
    const s = generateScenario({ seed: `leak-${i}`, durationDays: 90 });
    for (let day = 0; day < s.days.length; day++) {
      for (const o of getObservation(s, day).knownGroupOrders) {
        // ID는 같은 관측 정보 안의 공개 필드(납품일)만으로 다시 계산할 수 있어야 한다.
        // 그러면 ID가 그 밖의 정보(다른 주문의 존재, 개수, 순서)를 담고 있지 않다.
        assert.equal(o.id, groupOrderId(o.dueDay), `${s.seed} day ${day}`);
        assert.doesNotMatch(o.id, /^G\d+$/, '연속 번호 형식이면 안 된다');
        checkedOrders++;
      }
    }
  }
  assert.ok(checkedOrders > 1000, `checked=${checkedOrders}`);
});

test('관측 정보는 고정된 복사본이라 시나리오를 바꿀 수 없다', () => {
  const obs = getObservation(scenario, 0);
  assert.ok(Object.isFrozen(obs) && Object.isFrozen(obs.weatherForecast));
  assert.throws(() => {
    obs.weatherForecast[0].weather = 'storm';
  }, TypeError);
  assert.throws(() => getObservation(scenario, 90), RangeError);
  assert.throws(() => getObservation(scenario, -1), RangeError);
});

// ── 비공개 모듈 접근 검사 ─────────────────────────────────

/** 발주 전략·에이전트가 닿으면 안 되는 모듈: 실제 수요, 수요 공식, 시나리오 재생성 수단 */
const PRIVATE_MODULES = ['src/sim/demandModel.js', 'src/sim/scenario.js', 'src/sim/random.js', 'src/sim/seed.js', 'src/sim/discountDemand.js'];
const RESTRICTED_DIRS = ['src/strategies', 'src/agent'];
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** GitHub Pages 프로젝트 사이트 경로 접두사 (저장소 이름 = package.json의 name) */
const PROJECT_BASE_PATHS = [`/${JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).name}/`];

const D = 'src/sim/demandModel.js';
const S = 'src/sim/scenario.js';
const R = 'src/sim/random.js';
const SEED = 'src/sim/seed.js';

/** 임시 폴더에 가짜 프로젝트를 만들고 검사기를 실행한다. restrictedDirs에는 폴더나 개별 파일을 줄 수 있다. */
function scanFixture(files, restrictedDirs = RESTRICTED_DIRS) {
  const root = mkdtempSync(join(tmpdir(), 'import-guard-'));
  try {
    const all = {
      'src/sim/demandModel.js': 'export const SECRET = 1;\n',
      'src/sim/scenario.js': 'export function generateScenario() {}\n',
      'src/sim/random.js': 'export function createRng() {}\n',
      'src/sim/seed.js': 'export const DEFAULT_SEED = 1;\n',
      'src/sim/observation.js': "import { DAY_NAMES } from '../config/simulation.js';\nexport function getObservation() {}\n",
      'src/config/simulation.js': 'export const DAY_NAMES = [];\n',
      ...files,
    };
    for (const [path, content] of Object.entries(all)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return findPrivateModuleAccess({
      root,
      restrictedDirs,
      privateModules: PRIVATE_MODULES,
      projectBasePaths: PROJECT_BASE_PATHS,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** 위반이 정확히 1건이고, 의도한 종류·대상·시작 파일인지 확인한다. */
function assertSingleViolation(violations, { kind, target, startsAt, via }) {
  assert.equal(violations.length, 1, JSON.stringify(violations.map(String)));
  const [v] = violations;
  assert.equal(v.kind, kind, v.message);
  assert.equal(v.target, target, v.message);
  assert.equal(v.chain[0], startsAt, v.message);
  if (via) assert.ok(v.chain.includes(via), `${via}를 거쳐야 한다: ${v.message}`);
}

test('extractModuleSpecifiers: 모든 모듈 참조 형태를 추출한다', () => {
  const src = [
    "import a from './a.js';",
    "import { b1,\n  b2 } from './b.js';",
    "import * as c from './c.js';",
    "import './d.js';",
    "export * from './e.js';",
    "export * as f from './f.js';",
    "export {\n  g as default\n} from './g.js';",
    "const h = await import('./h.js');",
    'const i = await import(`./i.js`);',
    "const j = require('./j.js');",
    "import k from \"./k.js\"",
  ].join('\n');
  const { specifiers, unresolvable } = extractModuleSpecifiers(src);
  assert.deepEqual(
    [...specifiers].sort(),
    ['./a.js', './b.js', './c.js', './d.js', './e.js', './f.js', './g.js', './h.js', './i.js', './j.js', './k.js'],
  );
  assert.deepEqual(unresolvable, []);
  // import.meta, 일반 export 선언, 변수 이름 from 은 모듈 참조가 아니다.
  const none = extractModuleSpecifiers("const u = import.meta.url;\nexport const from = 1;\nexport function f() {}\n");
  assert.deepEqual(none.specifiers, []);
  assert.deepEqual(none.unresolvable, []);
});

test('extractModuleSpecifiers: 주석이 낀 import 문에서도 경로를 추출하고, 주석 인자 동적 import를 오탐하지 않는다', () => {
  const src = [
    "import { a /* x */, b } from './a.js';",
    "import /* y */ './b.js';",
    "export * // z\n  from './c.js';",
    "const d = await import(/* w */ './d.js');",
  ].join('\n');
  const { specifiers, unresolvable } = extractModuleSpecifiers(src);
  assert.deepEqual([...specifiers].sort(), ['./a.js', './b.js', './c.js', './d.js']);
  assert.deepEqual(unresolvable, []);
});

test('extractModuleSpecifiers: 대상을 알 수 없는 동적 import를 찾아낸다', () => {
  assert.equal(extractModuleSpecifiers('await import(name);').unresolvable.length, 1);
  assert.equal(extractModuleSpecifiers('await import(`../sim/${n}.js`);').unresolvable.length, 1);
  assert.equal(extractModuleSpecifiers("await import('../sim/' + n);").unresolvable.length, 1);
});

test('검사기: 공개 모듈만 쓰는 코드는 통과한다', () => {
  const violations = scanFixture({
    'src/agent/withQuery.js': "import { getObservation /* 공개 */ } from '../sim/observation.js?v=1#top';\n",
    'src/agent/agent.js':
      "import { getObservation } from '../sim/observation.js';\nimport { DAY_NAMES } from '../config/simulation.js';\nexport const x = 1;\n",
    'src/strategies/fixed.js': "export { x } from '../agent/agent.js';\n",
  });
  assert.deepEqual(violations, []);
});

const MOD = 'private-module';
const STR = 'private-path-string';
const DYN = 'unresolvable-dynamic';

/** [설명, 코드, 기대 위반 종류, 기대 대상 비공개 모듈] — 모든 코드는 문법상 올바른 JavaScript여야 한다. */
const VIOLATION_CASES = [
  ['일반 import', "import { SECRET } from '../sim/demandModel.js';", MOD, D],
  ['여러 줄 import', "import {\n  generateScenario,\n} from '../sim/scenario.js';", MOD, S],
  ['부수효과 import', "import '../sim/demandModel.js';", MOD, D],
  ['export * 재내보내기', "export * from '../sim/scenario.js';", MOD, S],
  ['export * as 재내보내기', "export * as hidden from '../sim/demandModel.js';", MOD, D],
  ['export { } 재내보내기', "export { SECRET as s } from '../sim/demandModel.js';", MOD, D],
  ['문자열 동적 import', "const m = await import('../sim/scenario.js');", MOD, S],
  ['require', "const m = require('../sim/demandModel.js');", MOD, D],
  ['확장자 생략', "import { SECRET } from '../sim/demandModel';", MOD, D],
  ['난수 생성기(시드 재생성 수단)', "import { createRng } from '../sim/random.js';", MOD, R],
  ['변수 동적 import', "const name = 'scenario';\nconst m = await import(`../sim/${name}.js`);", DYN, null],
  // 2차: import 문 중간의 주석
  ['중괄호 안 블록 주석', "import { SECRET /* 수요 상수 */ } from '../sim/demandModel.js';", MOD, D],
  ['중괄호 안 줄 주석', "import {\n  SECRET, // 수요 상수\n} from '../sim/demandModel.js';", MOD, D],
  ['import와 경로 사이 주석', "import /* 부수효과 */ '../sim/scenario.js';", MOD, S],
  ['from 앞 주석', "import * as s /* 시나리오 */ from '../sim/scenario.js';", MOD, S],
  ['재내보내기 중간 주석', "export * /* 전부 */ from '../sim/demandModel.js';", MOD, D],
  ['동적 import 인자 주석', "const m = await import(/* 지연 로딩 */ '../sim/scenario.js');", MOD, S],
  // 2차: 쿼리 문자열과 fragment
  ['쿼리 문자열', "import { SECRET } from '../sim/demandModel.js?v=2';", MOD, D],
  ['fragment', "import '../sim/scenario.js#hidden';", MOD, S],
  ['확장자 생략 + 쿼리', "export * from '../sim/demandModel?cache=0';", MOD, D],
  // 3차: 공백 생략, 한글 별칭, URL 뒤 주석
  ['공백 생략 import', "import{SECRET}from '../sim/demandModel.js';", MOD, D],
  ['공백 생략 export *', "export*from '../sim/scenario.js';", MOD, S],
  ['한글 별칭 import', "import { SECRET as 비밀수요 } from '../sim/demandModel.js';", MOD, D],
  ['URL 문자열 뒤 같은 줄 주석 import', "const u = 'https://example.com/a'; import /* c */ { SECRET } from '../sim/demandModel.js';", MOD, D],
  ['공백 생략 export { }', "export{SECRET as s}from'../sim/demandModel.js';", MOD, D],
  // 5차 수정: '수요from'처럼 붙어 있으면 식별자 하나가 되어 구문 오류이므로 공백을 넣었다.
  ['한글 네임스페이스 별칭', "import*as 수요 from '../sim/demandModel.js';", MOD, D],
  ['정규식 리터럴 안 따옴표 뒤 import', "const re = /['\"]/g; import '../sim/scenario.js';", MOD, S],
  ['나눗셈 뒤 import', "const r = 6 / 3 / 2; import '../sim/scenario.js';", MOD, S],
  ['템플릿 안 중첩 중괄호 뒤 import', "const t = `${ { a: 1 }.a }`; import '../sim/scenario.js';", MOD, S],
  ['문자열 경로 (Worker, URL)', "const w = new Worker(new URL('../sim/scenario.js', import.meta.url));", STR, S],
  ['속성 이름 import 호출', "loader.import('../sim/scenario.js');", STR, S],
  ['외부 전체 URL 동적 import (끝부분 비교)', "const m = await import('https://example.com/app/src/sim/scenario.js');", MOD, S],
  ['사이트 루트 기준 경로', "import '/src/sim/scenario.js';", MOD, S],
  ['이스케이프된 경로 문자열', "import '\\u002e\\u002e/sim/scenario.js';", MOD, S],
  ['require(변수)', "const name = 'x';\nconst m = require(name);", DYN, null],
  ['시드 모듈', "import { DEFAULT_SEED } from '../sim/seed.js';", MOD, SEED],
  // 4차: 이스케이프·인코딩·GitHub Pages 경로
  ['유니코드 이스케이프 파일명', "import '../sim/sc\\u0065nario.js';", MOD, S],
  ['유니코드 코드포인트 이스케이프 파일명', "import { SECRET } from '../sim/demand\\u{4D}odel.js';", MOD, D],
  ['URL 인코딩 파일명', "import '../sim/scen%61rio.js';", MOD, S],
  ['URL 인코딩 경로 구분자', "import '..%2Fsim%2Fscenario.js';", MOD, S],
  ['GitHub Pages 프로젝트 경로', "import '/autonomous-cafe-operations-agent/src/sim/scenario.js';", MOD, S],
  ['GitHub Pages 전체 URL', "const m = await import('https://example.github.io/autonomous-cafe-operations-agent/src/sim/demandModel.js');", MOD, D],
  ['조건문 뒤 정규식 다음 import', "if (ok) /'/.test(s);\nimport '../sim/scenario.js';", MOD, S],
  ['증감 연산자 뒤 나눗셈 다음 import', "let i = 1;\ni++ / 2;\nconst q = '/';\nimport '../sim/scenario.js';", MOD, S],
  ['문자열 + 연결 동적 import', "const m = await import('../sim/' + 'scenario.js');", MOD, S],
  ['문자열 + 연결 경로 문자열', "const p = '../sim/' + `demandModel.js`;", STR, D],
  ['역슬래시 경로', "import '..\\\\sim\\\\scenario.js';", MOD, S],
  ['중복 슬래시와 점 경로', "import '../sim//./scenario.js';", MOD, S],
  ['함수 안 require (CommonJS)', "function load() { return require('../sim/seed.js'); }\nmodule.exports = load;", MOD, SEED],
  // 5차: 같은 프로젝트 URL·프로토콜 상대 URL, 실제 파일이 없는 경로의 끝부분 비교
  ['프로토콜 상대 Pages URL', "import '//example.github.io/autonomous-cafe-operations-agent/src/sim/random.js';", MOD, R],
  ['존재하지 않는 경로의 끝부분 일치 (fail-closed)', "import '../missing/sim/scenario.js';", MOD, S],
];

test('위반 사례 입력은 모두 문법상 올바르다 (구문 오류로 통과하는 테스트 방지)', () => {
  for (const [label, code] of VIOLATION_CASES) {
    assert.deepEqual(extractModuleSpecifiers(`${code}\nexport const y = 1;\n`).errors, [], label);
  }
});

for (const [label, code, kind, target] of VIOLATION_CASES) {
  test(`검사기: ${label} 위반을 정확한 사유로 탐지한다`, () => {
    const violations = scanFixture({ 'src/agent/bad.js': `${code}\nexport const y = 1;\n` });
    assertSingleViolation(violations, { kind, target, startsAt: 'src/agent/bad.js' });
  });
}

test('검사기: 구문 분석 실패는 별도 사유(parse-error)로 위반 처리한다', () => {
  const broken = {
    '닫히지 않은 문자열': "const broken = 'abc;\nimport '../sim/observation.js';",
    "공백 없이 붙은 한글 별칭과 from (4차 테스트의 오류 입력)": "import*as 수요from '../sim/demandModel.js';",
  };
  for (const [label, code] of Object.entries(broken)) {
    const violations = scanFixture({ 'src/agent/broken.js': code });
    assertSingleViolation(violations, { kind: 'parse-error', target: null, startsAt: 'src/agent/broken.js' });
    assert.match(violations[0].message, /구문 분석 실패/, label);
  }
});

const HELPER_TO_PRIVATE = { 'src/lib/helper.js': "export * from '../sim/scenario.js';\n" };

test('회귀: GitHub Pages 경로로 불러온 중간 모듈을 거친 비공개 접근을 탐지한다', () => {
  const entries = {
    '프로젝트 절대 경로': "import '/autonomous-cafe-operations-agent/src/lib/helper.js';",
    '같은 사이트 전체 URL': "import 'https://example.github.io/autonomous-cafe-operations-agent/src/lib/helper.js?v=1';",
    '프로토콜 상대 URL': "export * from '//example.github.io/autonomous-cafe-operations-agent/src/lib/helper.js';",
    '확장자 생략 + 동적 import': "await import('/autonomous-cafe-operations-agent/src/lib/helper');",
    '사이트 루트 경로': "import '/src/lib/helper.js';",
  };
  for (const [label, code] of Object.entries(entries)) {
    const violations = scanFixture({ ...HELPER_TO_PRIVATE, 'src/agent/a.js': code });
    assertSingleViolation(violations, { kind: MOD, target: S, startsAt: 'src/agent/a.js', via: 'src/lib/helper.js' });
    assert.ok(violations[0].message, label);
  }
});

test('검사 시작점을 파일 하나로 주어도 실제 비공개 접근을 탐지한다 (직접·간접)', () => {
  const start = 'src/sim/inventory.js';
  const direct = scanFixture({ [start]: "import { createRng } from './random.js';\nexport const x = 1;\n" }, [start]);
  assertSingleViolation(direct, { kind: MOD, target: R, startsAt: start });
  const indirect = scanFixture(
    { ...HELPER_TO_PRIVATE, [start]: "import '../lib/helper.js';\nexport const x = 1;\n" },
    [start],
  );
  assertSingleViolation(indirect, { kind: MOD, target: S, startsAt: start, via: 'src/lib/helper.js' });
  // 공개 모듈만 쓰면 통과하고, 시작점이 아닌 파일의 비공개 접근은 검사 대상이 아니다.
  const clean = scanFixture(
    {
      [start]: "import { DAY_NAMES } from '../config/simulation.js';\nexport const x = 1;\n",
      'src/sim/other.js': "import './random.js';\n",
    },
    [start],
  );
  assert.deepEqual(clean, []);
  // 소스 파일이 아닌 시작점이나 없는 경로는 아무것도 검사하지 않는다.
  assert.deepEqual(scanFixture({ 'docs/a.md': "import '../src/sim/random.js'" }, ['docs/a.md', 'src/none.js']), []);
});

test('회귀: 문자열 경로(Worker 등)로 지정한 로컬 모듈도 이어서 검사한다', () => {
  const violations = scanFixture({
    ...HELPER_TO_PRIVATE,
    'src/agent/w.js': "const w = new Worker(new URL('/autonomous-cafe-operations-agent/src/lib/helper.js', import.meta.url));",
  });
  assertSingleViolation(violations, { kind: MOD, target: S, startsAt: 'src/agent/w.js', via: 'src/lib/helper.js' });
});

test('회귀: 이름이 같은 공개 모듈은 실제 파일 경로로 판단해 허용한다', () => {
  const publicFiles = {
    'src/public/sim/scenario.js': 'export const publicScenario = 1;\n',
    'src/public/sim/demandModel.js': 'export const publicDemand = 1;\n',
  };
  const allowed = scanFixture({
    ...publicFiles,
    'src/agent/a.js': [
      "import '../public/sim/scenario.js';",
      "export * from '../public/sim/demandModel';",
      "const u = new URL('../public/sim/scenario.js', import.meta.url);",
      "await import('/autonomous-cafe-operations-agent/src/public/sim/scenario.js');",
    ].join('\n'),
  });
  assert.deepEqual(allowed.map(String), []);
  // 같은 조건에서 실제 비공개 모듈은 여전히 차단한다.
  const blocked = scanFixture({ ...publicFiles, 'src/agent/b.js': "import '../sim/scenario.js';" });
  assertSingleViolation(blocked, { kind: MOD, target: S, startsAt: 'src/agent/b.js' });
  // 이름이 같은 공개 모듈이 비공개 모듈을 불러오면 그 경로로 탐지한다.
  const indirect = scanFixture({
    'src/public/sim/scenario.js': "export * from '../../sim/scenario.js';\n",
    'src/agent/c.js': "import '../public/sim/scenario.js';",
  });
  assertSingleViolation(indirect, { kind: MOD, target: S, startsAt: 'src/agent/c.js', via: 'src/public/sim/scenario.js' });
});

test('검사기: .mjs 파일도 검사한다', () => {
  const violations = scanFixture({ 'src/agent/extra.mjs': "export * from '../sim/scenario.js';\n" });
  assertSingleViolation(violations, { kind: MOD, target: S, startsAt: 'src/agent/extra.mjs' });
});

test('회귀: 조건문 뒤 정규식과 증감 연산자 뒤 나눗셈을 오탐하지 않는다', () => {
  const violations = scanFixture({
    'src/agent/regexAfterIf.js': [
      "import { getObservation } from '../sim/observation.js';",
      'const s = "a";',
      'const ok = true;',
      "if (ok) /'/.test(s);",
      'while (false) /"/g.exec(s);',
      'export const f = getObservation;',
    ].join('\n'),
    'src/agent/divideAfterIncrement.js': [
      "import { DAY_NAMES } from '../config/simulation.js';",
      'let i = 4;',
      'let j = 2;',
      'export const a = i++ / 2;',
      "export const b = j-- / 2 + '/'.length;",
      'export const c = DAY_NAMES.length / 7;',
    ].join('\n'),
  });
  assert.deepEqual(violations, []);
});

test('검사기: 실행되지 않는 텍스트는 위반으로 보지 않는다 (오탐 방지)', () => {
  const violations = scanFixture({
    'src/agent/clean.js': [
      "// import '../sim/scenario.js';",
      "/* export * from '../sim/demandModel.js'; */",
      'const doc = "import x from \'../sim/scenario.js\' 는 금지";',
      "const url = 'https://example.com/docs#import'; // import 설명",
      'const ratio = total / count / 2;',
      'const meta = import.meta.url;',
      "import { getObservation } from '../sim/observation.js';",
      'export const value = 1;',
    ].join('\n'),
  });
  assert.deepEqual(violations, []);
});

test('검사기: 중간 모듈을 거친 간접 접근(전이적 의존)도 탐지한다', () => {
  const violations = scanFixture({
    'src/strategies/movingAverage.js': "import { helper } from '../lib/helper.js';\nexport const z = helper;\n",
    'src/lib/helper.js': "export * from './bridge.js';\n",
    'src/lib/bridge.js': "import '../sim/scenario.js';\nexport const helper = 1;\n",
  });
  assertSingleViolation(violations, { kind: MOD, target: S, startsAt: 'src/strategies/movingAverage.js', via: 'src/lib/bridge.js' });
  assert.equal(
    violations[0].message,
    "src/strategies/movingAverage.js → src/lib/helper.js → src/lib/bridge.js → src/sim/scenario.js (비공개 모듈, '../sim/scenario.js')",
  );
});

test('검사기: 하위 폴더의 파일과 순환 import도 처리한다', () => {
  const violations = scanFixture({
    'src/agent/parts/a.js': "import './b.js';\n",
    'src/agent/parts/b.js': "import './a.js';\nimport '../../sim/random.js';\n",
  });
  assert.ok(violations.length >= 1);
  assert.ok(violations.every((v) => v.kind === MOD && v.target === R), JSON.stringify(violations.map(String)));
});

test('실제 저장소: 운영 엔진, 결정 검증, 지표, 공개 운영·마감 할인 설정 모듈은 비공개 모듈에 접근하지 않는다', () => {
  // 엔진은 시나리오 객체를 인자로 받을 뿐 비공개 모듈을 import하지 않는다.
  // 그래서 전략이 엔진·지표 모듈을 import해도 실제 수요 공식이나 시드에 닿을 수 없다.
  const starts = ['src/sim/engine.js', 'src/sim/decision.js', 'src/sim/metrics.js', 'src/config/operations.js', 'src/config/discount.js'];
  for (const p of starts) assert.ok(existsSync(join(REPO_ROOT, p)), p);
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: starts,
    privateModules: PRIVATE_MODULES,
    projectBasePaths: PROJECT_BASE_PATHS,
  });
  assert.deepEqual(violations.map(String), []);
});

test('실제 저장소: 발주 전략과 에이전트 코드는 비공개 모듈에 직접·간접으로 접근하지 않는다', () => {
  for (const p of PRIVATE_MODULES) assert.ok(existsSync(join(REPO_ROOT, p)), `${p} 경로가 실제로 있어야 한다`);
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: RESTRICTED_DIRS,
    privateModules: PRIVATE_MODULES,
    projectBasePaths: PROJECT_BASE_PATHS,
  });
  assert.deepEqual(violations.map(String), []);
});
