/**
 * 비공개 모듈 접근 검사기 (테스트 전용 도구)
 *
 * 발주 전략과 에이전트 코드가 실제 수요나 시드 재생성 수단에 접근하지 못하게,
 * 지정한 폴더의 파일에서 시작해 import 관계를 따라가며(전이적으로) 비공개 모듈에 닿는지 검사한다.
 *
 * 구조
 * 1. 구문 분석: 검증된 JavaScript 파서 Acorn(개발 의존성, 테스트에서만 사용)으로 소스를 구문 트리(AST)로 바꾼다.
 *    주석, 문자열, 정규식, 나눗셈, 템플릿, 유니코드 식별자, 문자열 이스케이프(e 등)를
 *    파서가 언어 규칙대로 처리하므로 직접 만든 토크나이저의 오탐·누락이 생기지 않는다.
 * 2. 모듈 참조 인식 (구문 트리 노드)
 *    - ImportDeclaration, ExportAllDeclaration, ExportNamedDeclaration(... from)
 *    - ImportExpression(import(...)), require(...) 호출
 *    - 인자가 정적 문자열(문자열, ${ } 없는 템플릿, 그 둘의 + 연결)이면 경로로 인정하고,
 *      아니면 대상을 알 수 없는 동적 로딩으로 보고 위반 처리한다.
 * 3. 안전장치 (fail-closed)
 *    - 모듈 참조가 아닌 정적 문자열이라도 비공개 모듈 경로를 가리키면 위반
 *      (new Worker('../sim/scenario.js'), new URL(...), fetch, 전체 URL 등)
 *    - 구문 분석에 실패하면 위반
 * 4. 경로 해석 (실제 파일 경로 우선)
 *    - 표기 정규화: 쿼리 문자열·fragment 제거 → URL 디코딩(%61 → a) → 역슬래시를 '/'로
 *    - 저장소 안의 실제 파일로 바꾼다: 상대 경로('./', '../'), 사이트 절대 경로('/...'),
 *      같은 프로젝트 URL('https://호스트/저장소이름/...', '//호스트/저장소이름/...').
 *      projectBasePaths(예: '/autonomous-cafe-operations-agent/')로 시작하는 경로는 그 부분을 떼고
 *      저장소 루트 기준으로 본다(GitHub Pages 프로젝트 사이트). 사이트 루트에서 서비스하는 경우도 함께 본다.
 *    - 실제 파일이 있으면 정확한 파일 경로만으로 판단한다. 이름이 같은 공개 모듈은 허용한다.
 *      비공개가 아니면 그 파일도 이어서 검사한다(전이적 의존). 정적 문자열이 가리키는 로컬 소스 파일도 따라간다.
 *    - 실제 파일을 찾을 수 없을 때만(외부 URL, 없는 경로) 경로 끝부분('sim/scenario.js', 확장자 생략형)으로
 *      비교한다(fail-closed).
 *
 * 주석과 실행되지 않는 문장 속 텍스트는 위반으로 보지 않는다.
 * 이 검사기는 실수로 비공개 모듈을 쓰는 것을 막는 개발 도구이며, 완전한 보안 장치가 아니다.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { parse } from 'acorn';

const SOURCE_EXTENSIONS = ['.js', '.mjs', '.cjs'];

/** 소스를 구문 트리로 바꾼다. ES 모듈로 먼저 시도하고, 실패하면 CommonJS 스크립트로 다시 시도한다. */
function parseSource(source) {
  const options = { ecmaVersion: 'latest', allowHashBang: true, allowAwaitOutsideFunction: true };
  try {
    return parse(source, { ...options, sourceType: 'module' });
  } catch (moduleError) {
    try {
      return parse(source, { ...options, sourceType: 'script', allowReturnOutsideFunction: true });
    } catch {
      throw moduleError;
    }
  }
}

/** 구문 트리의 모든 노드를 방문한다. */
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (Array.isArray(child)) child.forEach((c) => walk(c, visit));
    else if (child && typeof child === 'object' && typeof child.type === 'string') walk(child, visit);
  }
}

/**
 * 노드가 실행 전에 값이 정해지는 문자열이면 그 값을, 아니면 null을 돌려준다.
 * 문자열 리터럴, ${ } 없는 템플릿, 그리고 이들을 + 로 이은 식을 인정한다.
 */
function staticString(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left !== null && right !== null ? left + right : null;
  }
  return null;
}

/**
 * 소스에서 모듈 참조를 찾는다.
 * @param {string} source
 * @returns {{ specifiers: string[], unresolvable: string[], otherStrings: string[], errors: string[] }}
 *   specifiers: 모듈 경로, unresolvable: 대상을 알 수 없는 동적 로딩,
 *   otherStrings: 모듈 참조가 아닌 정적 문자열(경로 안전장치 검사용), errors: 구문 분석 오류
 */
export function extractModuleSpecifiers(source) {
  let ast;
  try {
    ast = parseSource(source);
  } catch (error) {
    return { specifiers: [], unresolvable: [], otherStrings: [], errors: [error.message] };
  }
  const specifiers = new Set();
  const unresolvable = [];
  const usedNodes = new Set();
  const strings = new Set();

  const addSpecifier = (node, label) => {
    const value = staticString(node);
    if (value === null) {
      unresolvable.push(`${label}(${source.slice(node.start, node.end)})`);
    } else {
      specifiers.add(value);
      usedNodes.add(node);
    }
  };

  walk(ast, (node) => {
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        addSpecifier(node.source, 'import');
        break;
      case 'ExportNamedDeclaration':
        if (node.source) addSpecifier(node.source, 'export');
        break;
      case 'ImportExpression':
        addSpecifier(node.source, 'import');
        break;
      case 'CallExpression':
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
          if (node.arguments.length === 0) unresolvable.push('require()');
          else addSpecifier(node.arguments[0], 'require');
        }
        break;
      default:
        break;
    }
  });

  // 모듈 참조가 아닌 정적 문자열: 리터럴, 템플릿 조각, 문자열 + 연결식의 값
  walk(ast, (node) => {
    if (usedNodes.has(node)) return;
    if (node.type === 'TemplateLiteral') {
      for (const q of node.quasis) if (q.value.cooked) strings.add(q.value.cooked);
    }
    const value = staticString(node);
    if (value !== null) strings.add(value);
  });
  for (const s of specifiers) strings.delete(s);

  return { specifiers: [...specifiers], unresolvable, otherStrings: [...strings], errors: [] };
}

/**
 * 브라우저가 같은 파일로 해석하는 표기를 하나로 정규화한다.
 * 쿼리·fragment 제거 → URL 디코딩 → 역슬래시를 '/'로.
 */
export function normalizeModulePath(value) {
  let path = value.replace(/[?#].*$/s, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // 잘못된 % 표기는 그대로 둔다.
  }
  return path.replace(/\\/g, '/');
}

/** 경로 끝에 확장자나 index.js를 붙여 실제 파일을 찾는다. 없으면 null. */
function findExistingFile(base) {
  for (const ext of ['', ...SOURCE_EXTENSIONS]) {
    const candidate = `${base}${ext}`;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  const index = join(base, 'index.js');
  return existsSync(index) && statSync(index).isFile() ? index : null;
}

/**
 * 모듈 경로 표기를 저장소 안의 후보 파일 경로(절대 경로) 목록으로 바꾼다.
 * 로컬로 해석할 수 없는 표기(패키지 이름, http/https가 아닌 URL 등)는 빈 목록.
 */
function projectCandidates(root, fromFile, raw, projectBasePaths) {
  let sitePath;
  if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) {
    try {
      sitePath = new URL(raw.startsWith('//') ? `https:${raw}` : raw).pathname;
      try {
        sitePath = decodeURIComponent(sitePath);
      } catch {
        // 잘못된 % 표기는 그대로 둔다.
      }
    } catch {
      return [];
    }
  } else {
    const normalized = normalizeModulePath(raw);
    if (/^\.\.?(\/|$)/.test(normalized)) return [resolve(dirname(fromFile), normalized)];
    if (!normalized.startsWith('/')) return [];
    sitePath = normalized;
  }
  const candidates = [];
  for (const base of projectBasePaths) {
    if (sitePath.startsWith(base)) candidates.push(resolve(root, `./${sitePath.slice(base.length)}`));
  }
  candidates.push(resolve(root, `.${sitePath}`)); // 저장소 루트를 사이트 루트로 서비스하는 경우
  return candidates;
}

function listSourceFiles(dir) {
  if (!existsSync(dir)) return [];
  // 폴더 대신 파일 하나를 검사 시작점으로 줄 수도 있다(예: 'src/sim/inventory.js').
  if (!statSync(dir).isDirectory()) return SOURCE_EXTENSIONS.some((ext) => dir.endsWith(ext)) ? [dir] : [];
  const files = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files.push(...listSourceFiles(p));
    else if (SOURCE_EXTENSIONS.some((ext) => p.endsWith(ext))) files.push(p);
  }
  return files;
}

/**
 * @typedef {{
 *   kind: 'private-module' | 'private-path-string' | 'unresolvable-dynamic' | 'parse-error',
 *   chain: string[],
 *   target: string | null,
 *   detail: string,
 *   message: string,
 * }} Violation
 * - private-module: import/export/require가 비공개 모듈을 가리킴 (target = 비공개 모듈 경로)
 * - private-path-string: 모듈 참조가 아닌 문자열이 비공개 모듈을 가리킴 (target = 비공개 모듈 경로)
 * - unresolvable-dynamic: 대상을 알 수 없는 동적 로딩
 * - parse-error: 구문 분석 실패
 * chain은 시작 파일부터 위반이 발견된 파일까지의 경로(저장소 기준 상대 경로)다.
 */

/**
 * 제한 폴더의 파일에서 출발해 import 관계를 따라가며 비공개 모듈 접근을 찾는다.
 * @param {{ root: string, restrictedDirs: string[], privateModules: string[], projectBasePaths?: string[] }} options
 *   root 기준 상대 경로. restrictedDirs에는 폴더나 개별 소스 파일을 줄 수 있다. privateModules는 'src/sim/scenario.js'처럼 파일 경로로 준다.
 *   projectBasePaths는 GitHub Pages 프로젝트 경로 접두사(예: '/autonomous-cafe-operations-agent/').
 * @returns {Violation[]} 위반 목록 (비어 있으면 통과)
 */
export function findPrivateModuleAccess({ root, restrictedDirs, privateModules, projectBasePaths = [] }) {
  const absRoot = resolve(root);
  const privateFiles = privateModules.map((p) => resolve(absRoot, p));
  const privateSet = new Set(privateFiles);
  const bases = projectBasePaths.map((b) => `/${b.replace(/^\/+|\/+$/g, '')}/`);
  // 실제 파일을 찾을 수 없을 때만 쓰는 끝부분 비교: 'sim/scenario.js', 'sim/scenario'
  const suffixes = privateModules.flatMap((p, i) => {
    const tail = p.split('/').slice(-2).join('/');
    return [
      [tail, privateFiles[i]],
      [tail.replace(/\.[cm]?js$/, ''), privateFiles[i]],
    ];
  });
  const rel = (p) => relative(absRoot, p);

  /**
   * 경로 표기를 판정한다.
   * @returns {{ privateFile: string | null, localFile: string | null }}
   *   localFile: 실제로 찾은 저장소 안 파일(있으면 정확한 경로로만 판단)
   */
  const classify = (file, raw) => {
    const existing = projectCandidates(absRoot, file, raw, bases).map(findExistingFile).filter(Boolean);
    if (existing.length > 0) {
      const hit = existing.find((f) => privateSet.has(f));
      return { privateFile: hit ?? null, localFile: hit ?? existing[0] };
    }
    const tidy = posix.normalize(normalizeModulePath(raw));
    const match = suffixes.find(([s]) => tidy === s || tidy.endsWith(`/${s}`));
    return { privateFile: match ? match[1] : null, localFile: null };
  };

  const violations = [];
  const seen = new Set();
  const add = (kind, chain, target, detail, message) => {
    if (seen.has(message)) return;
    seen.add(message);
    violations.push({ kind, chain, target, detail, message, toString: () => message });
  };

  for (const start of restrictedDirs.flatMap((d) => listSourceFiles(resolve(absRoot, d)))) {
    // 시작 파일마다 탐색해서, 위반 경로를 시작 파일 기준으로 보여준다.
    const visited = new Set();
    const queue = [[start, [start]]];
    while (queue.length) {
      const [file, path] = queue.shift();
      if (visited.has(file)) continue;
      visited.add(file);
      if (!existsSync(file)) continue;
      const chain = path.map(rel);
      const chainText = chain.join(' → ');
      const { specifiers, unresolvable, otherStrings, errors } = extractModuleSpecifiers(readFileSync(file, 'utf8'));
      for (const e of errors) add('parse-error', chain, null, e, `${chainText}: 구문 분석 실패(${e})`);
      for (const expr of unresolvable) {
        add('unresolvable-dynamic', chain, null, expr, `${chainText}: 대상을 알 수 없는 동적 로딩 ${expr}`);
      }
      const follow = (localFile) => {
        if (localFile && !visited.has(localFile) && SOURCE_EXTENSIONS.some((ext) => localFile.endsWith(ext))) {
          queue.push([localFile, [...path, localFile]]);
        }
      };
      for (const value of otherStrings) {
        const { privateFile, localFile } = classify(file, value);
        if (privateFile) {
          add('private-path-string', chain, rel(privateFile), value, `${chainText}: 비공개 모듈 경로 문자열 '${value}' → ${rel(privateFile)}`);
        } else {
          follow(localFile); // Worker, new URL 등으로 쓰이는 로컬 소스 파일도 이어서 검사
        }
      }
      for (const spec of specifiers) {
        const { privateFile, localFile } = classify(file, spec);
        if (privateFile) {
          add('private-module', [...chain, rel(privateFile)], rel(privateFile), spec, `${[...chain, rel(privateFile)].join(' → ')} (비공개 모듈, '${spec}')`);
        } else {
          follow(localFile);
        }
      }
    }
  }
  return violations;
}
