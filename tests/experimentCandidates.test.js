import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADAPTIVE_AGENT_VARIATIONS,
  CANDIDATES_PER_STRATEGY,
  DEFAULT_PARAMS,
  PARAMETER_CANDIDATES,
  STRATEGY_KEYS,
  boundaryInfo,
  createStrategyDefinition,
  paramsKey,
  selectCandidate,
} from '../src/experiment/candidates.js';
import { SEED_SETS, assertSeedList } from '../src/experiment/seeds.js';
import { TUNING_DESIGN, buildTuningConditions, runTuning } from '../src/experiment/tuning.js';
import { findPrivateModuleAccess } from './support/importGuard.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('후보: 전략마다 25개, 기본 파라미터 정확히 1개 포함, 중복 없음, 기존 생성 함수 검사 통과', () => {
  assert.deepEqual(Object.keys(PARAMETER_CANDIDATES), STRATEGY_KEYS);
  assert.equal(CANDIDATES_PER_STRATEGY, 25);
  for (const key of STRATEGY_KEYS) {
    const list = PARAMETER_CANDIDATES[key];
    assert.equal(list.length, 25, key);
    assert.equal(new Set(list.map((c) => paramsKey(c.params))).size, 25, `${key} 중복 없음`);
    assert.equal(new Set(list.map((c) => c.id)).size, 25);
    const defaults = list.filter((c) => c.isDefault);
    assert.equal(defaults.length, 1, `${key} 기본 1개`);
    assert.equal(paramsKey(defaults[0].params), paramsKey(DEFAULT_PARAMS[key]));
    list.forEach((c, i) => {
      assert.equal(c.index, i);
      assert.equal(c.strategyKey, key);
      assert.ok(Object.isFrozen(c) && Object.isFrozen(c.params));
      // 전체 파라미터 키가 기본값과 같고, 기존 생성 함수가 받아들이며 값을 바꾸지 않는다
      assert.deepEqual(Object.keys(c.params).sort(), Object.keys(DEFAULT_PARAMS[key]).sort());
      const def = createStrategyDefinition(key, c.params);
      assert.equal(paramsKey(def.params), paramsKey(c.params), c.id);
    });
  }
  assert.throws(() => createStrategyDefinition('unknown', {}), TypeError);
});

test('후보 순서·값 스냅샷: 계수는 1/1000 단위 정수에서 만들어 부동소수점 누적 오차가 없다', () => {
  const factors = (key) => PARAMETER_CANDIDATES[key].map((c) => c.params.orderFactor);
  const expected = [0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.45, 1.5, 1.55, 1.6, 1.65, 1.7, 1.75];
  assert.deepEqual(factors('fixedOrder'), expected);
  assert.deepEqual(factors('targetStock'), expected);
  for (const f of expected) assert.ok(Number.isInteger(Math.round(f * 1000)) && Math.abs(f * 1000 - Math.round(f * 1000)) < 1e-9);
  assert.equal(PARAMETER_CANDIDATES.fixedOrder[12].isDefault, true, '기본 1.15는 13번째');
  assert.equal(PARAMETER_CANDIDATES.targetStock[12].isDefault, true);

  const ma = PARAMETER_CANDIDATES.movingAverage.map((c) => `${c.params.orderFactor}/${c.params.windowDays}`);
  const maExpected = [];
  for (const f of [0.85, 1, 1.15, 1.3, 1.45]) for (const w of [3, 5, 7, 10, 14]) maExpected.push(`${f}/${w}`);
  assert.deepEqual(ma, maExpected);
  assert.equal(PARAMETER_CANDIDATES.movingAverage[12].isDefault, true, '기본 (1.15, 7일)은 13번째');

  const agent = PARAMETER_CANDIDATES.adaptiveAgent;
  assert.equal(agent[0].isDefault, true);
  assert.equal(agent[0].variedParam, null);
  assert.deepEqual(DEFAULT_PARAMS.adaptiveAgent, { maxStockoutUplift: 0.5, baseLevelPriorSd: 0.3, effectPriorSd: 0.2, initialCv: 0.3, stockoutCorrection: true });
  assert.deepEqual(ADAPTIVE_AGENT_VARIATIONS, {
    maxStockoutUplift: [0.1, 0.25, 0.35, 0.75, 1, 1.5],
    baseLevelPriorSd: [0.1, 0.15, 0.2, 0.4, 0.5, 0.75],
    effectPriorSd: [0.05, 0.1, 0.15, 0.3, 0.4, 0.6],
    initialCv: [0.1, 0.15, 0.2, 0.4, 0.5, 0.75],
  });
  const expectedAgent = Object.entries(ADAPTIVE_AGENT_VARIATIONS).flatMap(([k, vs]) => vs.map((v) => [k, v]));
  agent.slice(1).forEach((c, i) => {
    const [k, v] = expectedAgent[i];
    assert.equal(c.variedParam, k);
    // 정확히 한 파라미터만 기본값과 다르다
    const diff = Object.keys(c.params).filter((p) => c.params[p] !== DEFAULT_PARAMS.adaptiveAgent[p]);
    assert.deepEqual(diff, [k], c.id);
    assert.equal(c.params[k], v);
    assert.equal(c.params.stockoutCorrection, true);
  });
});

test('선정 규칙: 최대 합계, 동점이면 기본 파라미터, 그다음 후보 순서. 정수가 아니거나 누락되면 거부', () => {
  const cands = [
    { id: 'a', index: 0, isDefault: false },
    { id: 'b', index: 1, isDefault: false },
    { id: 'c', index: 2, isDefault: true },
  ];
  const s1 = selectCandidate(cands, { a: 10, b: 30, c: 20 });
  assert.equal(s1.selected.id, 'b');
  assert.equal(s1.tieBroken, false);
  assert.equal(s1.tieRule, null);
  const s2 = selectCandidate(cands, { a: 30, b: 30, c: 30 });
  assert.equal(s2.selected.id, 'c', '기본 파라미터가 공동 최고이면 기본');
  assert.equal(s2.tieRule, 'default');
  assert.deepEqual(s2.tiedCandidateIds, ['a', 'b', 'c']);
  const s3 = selectCandidate(cands, { a: 5, b: 30, c: 10, d: 999 });
  assert.equal(s3.selected.id, 'b', '목록에 없는 후보의 합계는 무시');
  const s4 = selectCandidate(cands, { a: 30, b: 30, c: 29 });
  assert.equal(s4.selected.id, 'a', '기본이 동점이 아니면 후보 순서');
  assert.equal(s4.tieRule, 'candidate-order');
  const s5 = selectCandidate(cands, { a: -30, b: -10, c: -20 });
  assert.equal(s5.selected.id, 'b', '음수 이익도 최대를 고른다');
  assert.equal(s5.bestProfitSum, -10);
  assert.throws(() => selectCandidate(cands, { a: 1, b: 2 }), TypeError);
  assert.throws(() => selectCandidate(cands, { a: 1, b: 2, c: 2.5 }), TypeError);
  assert.throws(() => selectCandidate(cands, { a: 1, b: 2, c: Number.NaN }), TypeError);
  assert.throws(() => selectCandidate([], {}), TypeError);
  assert.throws(() => selectCandidate([cands[0], , cands[2]], { a: 1, c: 2 }), TypeError); // eslint-disable-line no-sparse-arrays
});

test('경계 판정: 탐색 범위 양 끝 값과 그 외', () => {
  const F = PARAMETER_CANDIDATES.fixedOrder;
  assert.deepEqual(boundaryInfo(F[0]).details, ['orderFactor 최솟값(0.55)']);
  assert.deepEqual(boundaryInfo(F[24]).details, ['orderFactor 최댓값(1.75)']);
  assert.equal(boundaryInfo(F[12]).atBoundary, false);
  assert.equal(boundaryInfo(PARAMETER_CANDIDATES.targetStock[24]).atBoundary, true);
  const M = PARAMETER_CANDIDATES.movingAverage;
  assert.deepEqual(boundaryInfo(M[0]).details, ['orderFactor 최솟값(0.85)', 'windowDays 최솟값(3일)']);
  assert.deepEqual(boundaryInfo(M[12]).details, []);
  assert.deepEqual(boundaryInfo(M[14]).details, ['windowDays 최댓값(14일)']);
  assert.deepEqual(boundaryInfo(M[22]).details, ['orderFactor 최댓값(1.45)']);
  const A = PARAMETER_CANDIDATES.adaptiveAgent;
  assert.equal(boundaryInfo(A[0]).atBoundary, false, '기본 후보는 경계 아님');
  assert.deepEqual(boundaryInfo(A[1]).details, ['maxStockoutUplift 최솟값(0.1)']);
  assert.deepEqual(boundaryInfo(A[6]).details, ['maxStockoutUplift 최댓값(1.5)']);
  assert.equal(boundaryInfo(A[3]).atBoundary, false);
  assert.deepEqual(boundaryInfo(A[24]).details, ['initialCv 최댓값(0.75)']);
});

test('파라미터 선정 설계: tune 시드 20개를 모든 후보에 같게 쓰고, 조건 100개, 60일, 할인 끔', () => {
  assert.equal(TUNING_DESIGN.purpose, 'tuning');
  assert.equal(TUNING_DESIGN.durationDays, 60);
  assert.equal(TUNING_DESIGN.closingDiscount, false);
  assert.deepEqual([...TUNING_DESIGN.seeds], [...SEED_SETS.tuning]);
  assert.equal(TUNING_DESIGN.seeds.length, 20);
  const conditions = buildTuningConditions();
  assert.equal(conditions.length, 100);
  assert.equal(new Set(conditions.map((c) => c.key)).size, 100);
  assert.ok(conditions.every((c) => c.closingDiscount === false && typeof c.strategy.create === 'function'));
  assert.throws(() => buildTuningConditions(['unknown']), TypeError);
  // 시드 집합: 크기와 서로 겹치지 않음
  assert.equal(SEED_SETS.development.length, 10);
  assert.equal(SEED_SETS.evaluation.length, 100);
  const all = [...SEED_SETS.development, ...SEED_SETS.tuning, ...SEED_SETS.evaluation];
  assert.equal(new Set(all).size, all.length);
});

test('시드 잠금: 파라미터 선정은 최종 평가 시드를 쓸 수 없고, 평가 시드는 명시적 허용 없이는 거부', () => {
  const ev = SEED_SETS.evaluation;
  let generated = 0;
  const spy = () => {
    generated += 1;
    throw new Error('호출되면 안 됨');
  };
  assert.throws(() => runTuning({ seeds: [ev[0]], purpose: 'evaluation', durationDays: 30, strategyKeys: ['fixedOrder'], generate: spy }), RangeError);
  assert.throws(() => runTuning({ seeds: [ev[0]], purpose: 'tuning', durationDays: 30, strategyKeys: ['fixedOrder'], generate: spy }), RangeError);
  assert.throws(() => runTuning({ seeds: [ev[0]], purpose: 'test', durationDays: 30, strategyKeys: ['fixedOrder'], generate: spy }), RangeError);
  assert.equal(generated, 0, '시나리오를 만들기 전에 거부');
  assert.throws(() => assertSeedList([ev[0]], { purpose: 'evaluation' }), RangeError);
  assert.deepEqual([...assertSeedList([ev[0]], { purpose: 'evaluation', allowEvaluationSeeds: true })], [ev[0]]);
  assert.throws(() => assertSeedList([SEED_SETS.tuning[0], ev[0]], { purpose: 'tuning' }), RangeError, '용도 목록에 없는 시드');
  assert.throws(() => assertSeedList([SEED_SETS.development[0]], { purpose: 'tuning' }), RangeError);
  assert.throws(() => assertSeedList(['Eval-1'], { purpose: 'test' }), RangeError, '대소문자 무시');
  assert.throws(() => assertSeedList(['x'], { purpose: 'other' }), TypeError);
  assert.throws(() => assertSeedList(['x'], { purpose: 'test', allowEvaluationSeeds: 'yes' }), TypeError);
});

/** src·tests·scripts의 모든 .js/.mjs 파일 */
function listSources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : listSources(p);
    return /\.m?js$/.test(name) ? [p] : [];
  });
}

test('파라미터 선정·최종 평가 시드는 소스와 테스트에 문자열로 직접 적지 않는다 (시드 목록은 seeds.js에서만 생성)', () => {
  const pattern = new RegExp(`['"\`](?:${['tune', 'eval'].join('|')})-\\d`);
  const hits = ['src', 'tests', 'scripts']
    .flatMap((d) => listSources(join(REPO_ROOT, d)))
    .filter((f) => pattern.test(readFileSync(f, 'utf8')))
    .map((f) => relative(REPO_ROOT, f));
  assert.deepEqual(hits, []);
});

test('의사결정 코드(전략·에이전트)와 시뮬레이터는 실험 도구(src/experiment)를 import하지 않는다', () => {
  const experimentFiles = readdirSync(join(REPO_ROOT, 'src/experiment')).map((f) => `src/experiment/${f}`);
  assert.ok(experimentFiles.length >= 10);
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/agent', 'src/strategies', 'src/sim', 'src/config'],
    privateModules: experimentFiles,
  });
  assert.deepEqual(violations, []);
});
