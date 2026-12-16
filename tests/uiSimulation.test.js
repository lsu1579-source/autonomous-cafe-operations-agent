/**
 * 웹 UI 실행기 테스트: 설정 검사, 시드 이름 공간, 비교 조건, 승인 파라미터, 재현성, 기존 엔진 결과와의 일치
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BASE_STRATEGY_KEYS,
  CONDITION_DEFINITIONS,
  MAX_SCENARIO_INPUT_LENGTH,
  UI_DEFAULT_SETTINGS,
  UI_SEED_PREFIX,
  UI_SELECTED_PARAMS,
  conditionKeysFor,
  createRunPlan,
  paramsFor,
  runUiSimulation,
  runUiSimulationAsync,
  sameSettings,
  toScenarioSeed,
  validateSettings,
} from '../src/ui/simulationRunner.js';
import { SEED_SETS, RESERVED_SEED_PATTERN } from '../src/experiment/seeds.js';
import { createStrategyDefinition } from '../src/experiment/candidates.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runSimulation } from '../src/sim/engine.js';
import { fingerprint } from '../src/experiment/fingerprint.js';

const settings = (over = {}) => ({ ...UI_DEFAULT_SETTINGS, ...over });
const errorFields = (r) => (r.ok ? [] : r.errors.map((e) => e.field));
const hangul = /[가-힣]/;

test('초기 설정: 60일, 시나리오 1, 마감 할인 끔, 품절 보정 비교 끔', () => {
  assert.deepEqual({ ...UI_DEFAULT_SETTINGS }, { durationDays: 60, scenario: '1', closingDiscount: false, stockoutComparison: false });
  assert.equal(validateSettings(UI_DEFAULT_SETTINGS).ok, true);
});

test('운영 기간은 30·60·90일만 허용하고, 숫자 문자열은 숫자로 바꾼다', () => {
  for (const d of [30, 60, 90]) assert.equal(validateSettings(settings({ durationDays: d })).settings.durationDays, d);
  assert.equal(validateSettings(settings({ durationDays: '90' })).settings.durationDays, 90);
  for (const bad of [45, 0, -30, 61, 30.5, '45', '', null, undefined, NaN, Infinity, '60일', [60]]) {
    assert.deepEqual(errorFields(validateSettings(settings({ durationDays: bad }))), ['durationDays'], `거부해야 함: ${String(bad)}`);
  }
});

test('시나리오 입력: 빈 값·너무 긴 값·허용하지 않는 문자·demo- 중복 접두사를 거부하고 한국어로 안내한다', () => {
  const cases = ['', '   ', 'a'.repeat(MAX_SCENARIO_INPUT_LENGTH + 1), '1 2', '한글', '<b>', '1;2', 'demo-3', 'DEMO-3', null, 7];
  for (const scenario of cases) {
    const r = validateSettings(settings({ scenario }));
    assert.equal(r.ok, false, `거부해야 함: ${String(scenario)}`);
    assert.deepEqual(errorFields(r), ['scenario']);
    assert.match(r.errors[0].message, hangul);
  }
  assert.equal(validateSettings(settings({ scenario: 'a'.repeat(MAX_SCENARIO_INPUT_LENGTH) })).ok, true);
  assert.equal(validateSettings(settings({ scenario: '  42  ' })).settings.scenario, '42');
  assert.equal(validateSettings(settings({ scenario: 'class_A-2' })).ok, true);
});

test('개발용·선정용·평가용 시드는 입력할 수 없고, 웹 시드는 항상 demo- 이름 공간이다', () => {
  const reserved = [SEED_SETS.development[0], SEED_SETS.tuning[0], SEED_SETS.tuning.at(-1), SEED_SETS.evaluation[0], SEED_SETS.evaluation.at(-1)];
  for (const seed of reserved) {
    for (const variant of [seed, seed.toUpperCase(), ` ${seed} `]) {
      const r = validateSettings(settings({ scenario: variant }));
      assert.equal(r.ok, false, `거부해야 함: ${variant}`);
      assert.match(r.errors[0].message, /공식 평가용/);
    }
  }
  assert.equal(toScenarioSeed('1'), `${UI_SEED_PREFIX}1`);
  assert.equal(RESERVED_SEED_PATTERN.test(toScenarioSeed('1')), false);
  const all = new Set([...SEED_SETS.development, ...SEED_SETS.tuning, ...SEED_SETS.evaluation]);
  for (const n of ['1', '2', '42', '100']) assert.equal(all.has(toScenarioSeed(n)), false);
  // 실행 계획도 검사를 다시 거친다(검사를 건너뛴 호출 차단)
  assert.throws(() => createRunPlan(settings({ scenario: SEED_SETS.evaluation[0] })), RangeError);
});

test('비교 옵션은 true/false만 허용한다', () => {
  for (const field of ['closingDiscount', 'stockoutComparison']) {
    for (const bad of ['true', 1, null, undefined]) assert.deepEqual(errorFields(validateSettings(settings({ [field]: bad }))), [field]);
  }
  assert.equal(validateSettings(null).ok, false);
  assert.equal(validateSettings([]).ok, false);
});

test('비교 조건: 기본 4전략(할인 끔) + 마감 할인 켠 에이전트(끈 에이전트 유지) + 품절 보정 끈 에이전트', () => {
  assert.deepEqual(conditionKeysFor(settings()), [...BASE_STRATEGY_KEYS]);
  assert.deepEqual(conditionKeysFor(settings({ closingDiscount: true })), [...BASE_STRATEGY_KEYS, 'adaptiveAgentDiscount']);
  assert.deepEqual(conditionKeysFor(settings({ stockoutComparison: true })), [...BASE_STRATEGY_KEYS, 'adaptiveAgentNoCorrection']);
  assert.deepEqual(conditionKeysFor(settings({ closingDiscount: true, stockoutComparison: true })), [
    ...BASE_STRATEGY_KEYS,
    'adaptiveAgentDiscount',
    'adaptiveAgentNoCorrection',
  ]);
  for (const k of BASE_STRATEGY_KEYS) assert.equal(CONDITION_DEFINITIONS[k].closingDiscount, false);
  assert.equal(CONDITION_DEFINITIONS.adaptiveAgentDiscount.closingDiscount, true);
  assert.equal(CONDITION_DEFINITIONS.adaptiveAgentNoCorrection.closingDiscount, false);
});

test('파라미터: 승인된 선정값을 그대로 쓰고, 품절 보정 비교 조건만 stockoutCorrection을 끈다', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(UI_SELECTED_PARAMS)), {
    fixedOrder: { orderFactor: 1.05 },
    targetStock: { orderFactor: 1.2 },
    movingAverage: { orderFactor: 1.3, windowDays: 14 },
    adaptiveAgent: { stockoutCorrection: true, maxStockoutUplift: 0.25, baseLevelPriorSd: 0.3, effectPriorSd: 0.2, initialCv: 0.3 },
  });
  assert.deepEqual({ ...paramsFor('adaptiveAgentDiscount') }, { ...UI_SELECTED_PARAMS.adaptiveAgent });
  assert.deepEqual({ ...paramsFor('adaptiveAgentNoCorrection') }, { ...UI_SELECTED_PARAMS.adaptiveAgent, stockoutCorrection: false });
  assert.throws(() => paramsFor('unknown'), TypeError);
});

// 실행 결과는 여러 테스트가 함께 쓴다(같은 설정 → 같은 결과이므로 한 번만 계산).
const full = runUiSimulation(settings({ durationDays: 30, scenario: '3', closingDiscount: true, stockoutComparison: true }));

test('실행 결과는 기존 엔진을 같은 시나리오·파라미터로 직접 돌린 결과와 같다 (UI는 소비자)', () => {
  assert.equal(full.kind, 'web-single-simulation');
  assert.equal(full.seed, `${UI_SEED_PREFIX}3`);
  const scenario = generateScenario({ seed: full.seed, durationDays: 30 });
  for (const c of full.conditions) {
    const def = CONDITION_DEFINITIONS[c.key];
    const direct = runSimulation({ scenario, strategy: createStrategyDefinition(def.strategyKey, paramsFor(c.key)), closingDiscount: def.closingDiscount });
    assert.equal(fingerprint(c.result), fingerprint(direct), c.key);
  }
});

test('같은 시드·설정이면 같은 결과 (재현성), 다른 시나리오 번호면 다른 시나리오', () => {
  const again = runUiSimulation(settings({ durationDays: 30, scenario: '3', closingDiscount: true, stockoutComparison: true }));
  assert.deepEqual(
    again.conditions.map((c) => fingerprint(c.result)),
    full.conditions.map((c) => fingerprint(c.result)),
  );
  const other = runUiSimulation(settings({ durationDays: 30, scenario: '4' }));
  assert.notEqual(fingerprint(other.conditions[0].result), fingerprint(full.conditions[0].result));
});

test('에이전트 조건에는 결정 기록(trace)이 있고, 할인 기록은 할인 켠 조건에만 있다', () => {
  const byKey = Object.fromEntries(full.conditions.map((c) => [c.key, c]));
  for (const k of ['fixedOrder', 'targetStock', 'movingAverage']) {
    assert.equal(byKey[k].trace, null);
    assert.equal(byKey[k].discountTrace, null);
  }
  for (const k of ['adaptiveAgent', 'adaptiveAgentDiscount', 'adaptiveAgentNoCorrection']) {
    assert.ok(Array.isArray(byKey[k].trace));
    assert.equal(byKey[k].trace.length, 30); // 개업 전 1회 + 0~28일차 29회 (마지막 날 발주 없음)
  }
  assert.ok(Array.isArray(byKey.adaptiveAgentDiscount.discountTrace));
  assert.equal(byKey.adaptiveAgent.discountTrace, null);
  assert.equal(byKey.adaptiveAgent.result.dailyLog.at(-1).decision, null);
});

test('비동기 실행은 동기 실행과 같은 결과이고, 조건마다 진행 상황을 알린다', async () => {
  const progress = [];
  let yields = 0;
  const run = await runUiSimulationAsync(settings({ durationDays: 30, scenario: '3', closingDiscount: true, stockoutComparison: true }), {
    onProgress: (p) => progress.push(p),
    yieldFn: async () => {
      yields += 1;
    },
  });
  assert.deepEqual(
    run.conditions.map((c) => fingerprint(c.result)),
    full.conditions.map((c) => fingerprint(c.result)),
  );
  assert.deepEqual(progress.map((p) => p.done), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(progress.every((p) => p.total === 6));
  assert.equal(yields, 7);
  await assert.rejects(runUiSimulationAsync(settings({ durationDays: 45 })), RangeError);
});

test('설정 비교(sameSettings): 결과에 쓴 설정과 현재 입력이 다르면 재실행 필요로 판단할 수 있다', () => {
  const a = validateSettings(settings()).settings;
  assert.equal(sameSettings(a, validateSettings(settings()).settings), true);
  for (const over of [{ durationDays: 30 }, { scenario: '2' }, { closingDiscount: true }, { stockoutComparison: true }]) {
    assert.equal(sameSettings(a, validateSettings(settings(over)).settings), false);
  }
  assert.equal(sameSettings(null, a), false);
});
