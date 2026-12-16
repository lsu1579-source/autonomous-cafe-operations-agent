/**
 * 웹 시뮬레이션 실행기 (DOM 비의존: 브라우저와 Node 테스트에서 같은 코드)
 *
 * UI는 기존 운영 알고리즘의 "소비자"다. 이 모듈은
 *   - 기존 시나리오 생성기(src/sim/scenario.js generateScenario)로 수요 시나리오를 한 번 만들고,
 *   - 기존 전략 생성 함수(src/experiment/candidates.js createStrategyDefinition → strategies/·agent/의 생성 함수)로
 *     승인된 선정 파라미터의 전략 정의를 만들어,
 *   - 기존 운영 엔진(src/sim/engine.js runSimulation)으로 같은 시나리오를 전략마다 따로 운영한다.
 * 발주 알고리즘, 수요 생성 공식, 운영이익 계산을 여기서 다시 구현하지 않는다.
 *
 * 시드 이름 공간
 *   사용자가 입력한 시나리오 번호(또는 짧은 문자열) 앞에 'demo-'를 붙여 실제 시드로 쓴다(예: '7' → 'demo-7').
 *   그래서 웹 화면에서 만든 시나리오는 개발(dev-)·파라미터 선정(tune-)·공식 평가(eval-) 시드와 겹칠 수 없다.
 *   입력 자체가 예약 접두사(dev-, tune-, eval-)나 'demo-'로 시작하면 혼동을 막기 위해 실행 전에 거부한다.
 *
 * 비교 조건
 *   기본: 고정 발주, 목표 재고 보충, 이동평균 발주, 적응형 에이전트 (모두 마감 할인 끔)
 *   선택: 마감 할인 켠 적응형 에이전트(같은 선정 파라미터) — 할인 끈 에이전트도 그대로 함께 둔다
 *   선택: 품절 보정 끈 적응형 에이전트(선정 파라미터에서 stockoutCorrection만 false, 할인 끔) — 보조 비교
 *
 * 결정 기록 화면을 위해 에이전트 정의의 create()를 감싸 인스턴스를 받아 두고, 운영이 끝난 뒤
 * 인스턴스가 이미 제공하는 getTrace()/getDiscountTrace()(화면 설명용 기록)를 읽는다. 에이전트 코드는 바꾸지 않는다.
 */
import { DURATION_OPTIONS, DEFAULT_DURATION_DAYS } from '../config/simulation.js';
import { generateScenario } from '../sim/scenario.js';
import { runSimulation } from '../sim/engine.js';
import { compareForecastPeriods } from '../sim/forecastAccuracy.js';
import { createStrategyDefinition } from '../experiment/candidates.js';
import { RESERVED_SEED_PATTERN } from '../experiment/seeds.js';
import { OFFICIAL_RESULTS } from './officialData.js';

/** 웹 시뮬레이션 전용 시드 접두사 */
export const UI_SEED_PREFIX = 'demo-';
/** 시나리오 번호 입력 최대 길이 */
export const MAX_SCENARIO_INPUT_LENGTH = 24;
/** 허용 문자: 영문, 숫자, 밑줄, 하이픈 */
const SCENARIO_INPUT_PATTERN = /^[0-9A-Za-z_-]+$/;
const DEMO_PREFIX_PATTERN = /^demo-/i;

/** 초기 화면 설정 */
export const UI_DEFAULT_SETTINGS = Object.freeze({
  durationDays: DEFAULT_DURATION_DAYS,
  scenario: '1',
  closingDiscount: false,
  stockoutComparison: false,
});

/** 승인된 선정 파라미터 (공식 평가에서 쓴 값, 공식 결과 데이터에서 읽는다) */
export const UI_SELECTED_PARAMS = OFFICIAL_RESULTS.selectedParams;

/** 기본 비교 전략 (화면 표시 순서) */
export const BASE_STRATEGY_KEYS = Object.freeze(['fixedOrder', 'targetStock', 'movingAverage', 'adaptiveAgent']);

/** 비교 조건 정의 */
export const CONDITION_DEFINITIONS = Object.freeze({
  fixedOrder: Object.freeze({ label: '고정 발주', shortLabel: '고정 발주', strategyKey: 'fixedOrder', closingDiscount: false, role: 'base' }),
  targetStock: Object.freeze({ label: '목표 재고 보충', shortLabel: '목표 재고', strategyKey: 'targetStock', closingDiscount: false, role: 'base' }),
  movingAverage: Object.freeze({ label: '이동평균 발주', shortLabel: '이동평균', strategyKey: 'movingAverage', closingDiscount: false, role: 'base' }),
  adaptiveAgent: Object.freeze({ label: '적응형 에이전트', shortLabel: '에이전트', strategyKey: 'adaptiveAgent', closingDiscount: false, role: 'base' }),
  adaptiveAgentDiscount: Object.freeze({
    label: '적응형 에이전트 + 마감 할인',
    shortLabel: '에이전트+할인',
    strategyKey: 'adaptiveAgent',
    closingDiscount: true,
    role: 'discount',
  }),
  adaptiveAgentNoCorrection: Object.freeze({
    label: '적응형 에이전트 (품절 보정 끔)',
    shortLabel: '에이전트·보정 끔',
    strategyKey: 'adaptiveAgent',
    closingDiscount: false,
    role: 'stockout',
    paramOverrides: Object.freeze({ stockoutCorrection: false }),
  }),
});

/**
 * 화면 입력을 검사한다. 실행 전에 부른다.
 * @param {unknown} raw { durationDays, scenario, closingDiscount, stockoutComparison }
 * @returns {{ ok: true, settings: object } | { ok: false, errors: { field: string, message: string }[] }}
 */
export function validateSettings(raw) {
  const errors = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [{ field: 'form', message: '설정 값을 읽을 수 없습니다. 페이지를 새로 고친 뒤 다시 시도해 주세요.' }] };
  }
  const duration = typeof raw.durationDays === 'string' && /^\d+$/.test(raw.durationDays) ? Number(raw.durationDays) : raw.durationDays;
  if (!DURATION_OPTIONS.includes(duration)) {
    errors.push({ field: 'durationDays', message: `운영 기간은 ${DURATION_OPTIONS.join('일, ')}일 중에서 골라 주세요.` });
  }
  const scenario = typeof raw.scenario === 'string' ? raw.scenario.trim() : raw.scenario;
  if (typeof scenario !== 'string' || scenario === '') {
    errors.push({ field: 'scenario', message: '시나리오 번호를 입력해 주세요. 예: 1, 2, 42' });
  } else if (scenario.length > MAX_SCENARIO_INPUT_LENGTH) {
    errors.push({ field: 'scenario', message: `시나리오 번호는 ${MAX_SCENARIO_INPUT_LENGTH}자 이하로 입력해 주세요.` });
  } else if (RESERVED_SEED_PATTERN.test(scenario)) {
    errors.push({
      field: 'scenario',
      message: '개발용(dev-)·파라미터 선정용(tune-)·공식 평가용(eval-) 시드는 웹에서 실행할 수 없습니다. 다른 번호를 입력해 주세요.',
    });
  } else if (DEMO_PREFIX_PATTERN.test(scenario)) {
    errors.push({ field: 'scenario', message: "'demo-'는 자동으로 붙습니다. 번호만 입력해 주세요. 예: demo-7 → 7" });
  } else if (!SCENARIO_INPUT_PATTERN.test(scenario)) {
    errors.push({ field: 'scenario', message: '시나리오 번호에는 영문, 숫자, 밑줄(_), 하이픈(-)만 쓸 수 있습니다.' });
  }
  for (const field of ['closingDiscount', 'stockoutComparison']) {
    if (typeof raw[field] !== 'boolean') errors.push({ field, message: '비교 옵션 값이 올바르지 않습니다. 페이지를 새로 고친 뒤 다시 시도해 주세요.' });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    settings: Object.freeze({
      durationDays: duration,
      scenario,
      closingDiscount: raw.closingDiscount,
      stockoutComparison: raw.stockoutComparison,
    }),
  };
}

/** 검사를 통과한 시나리오 입력 → 실제 시드 ('demo-' 이름 공간) */
export function toScenarioSeed(scenario) {
  const seed = `${UI_SEED_PREFIX}${scenario}`;
  if (!seed.startsWith(UI_SEED_PREFIX) || RESERVED_SEED_PATTERN.test(seed)) throw new RangeError(`웹 시뮬레이션 시드가 아닙니다: ${seed}`);
  return seed;
}

/** 설정에 따라 실행할 비교 조건 키 목록 */
export function conditionKeysFor(settings) {
  const keys = [...BASE_STRATEGY_KEYS];
  if (settings.closingDiscount) keys.push('adaptiveAgentDiscount');
  if (settings.stockoutComparison) keys.push('adaptiveAgentNoCorrection');
  return keys;
}

/** 비교 조건의 파라미터 (선정 파라미터 + 조건별 변경) */
export function paramsFor(conditionKey) {
  const def = CONDITION_DEFINITIONS[conditionKey];
  if (!def) throw new TypeError(`알 수 없는 비교 조건: ${String(conditionKey)}`);
  return Object.freeze({ ...UI_SELECTED_PARAMS[def.strategyKey], ...(def.paramOverrides ?? {}) });
}

/**
 * 실행 계획을 만든다(시나리오 생성까지). 조건별 실행은 steps의 함수를 차례로 부른다.
 * @param {object} settings validateSettings를 통과한 설정
 */
export function createRunPlan(settings) {
  const checked = validateSettings(settings);
  if (!checked.ok) throw new RangeError(checked.errors.map((e) => e.message).join(' '));
  const s = checked.settings;
  const seed = toScenarioSeed(s.scenario);
  const scenario = generateScenario({ seed, durationDays: s.durationDays });
  const keys = conditionKeysFor(s);
  const steps = keys.map((key) => () => runCondition(scenario, key));
  return Object.freeze({ settings: s, seed, durationDays: s.durationDays, conditionKeys: Object.freeze(keys), steps: Object.freeze(steps) });
}

/** 비교 조건 하나를 운영한다(기존 엔진 그대로). */
export function runCondition(scenario, key) {
  const def = CONDITION_DEFINITIONS[key];
  const params = paramsFor(key);
  const base = createStrategyDefinition(def.strategyKey, params);
  let instance = null;
  // 결정 기록(trace)을 읽기 위해 create()만 감싼다. id·name·params는 원래 정의 그대로다.
  const strategy = Object.freeze({
    ...base,
    create() {
      instance = base.create();
      return instance;
    },
  });
  const result = runSimulation({ scenario, strategy, closingDiscount: def.closingDiscount });
  const trace = typeof instance?.getTrace === 'function' ? instance.getTrace() : null;
  const discountTrace = def.closingDiscount && typeof instance?.getDiscountTrace === 'function' ? instance.getDiscountTrace() : null;
  return Object.freeze({
    key,
    label: def.label,
    shortLabel: def.shortLabel,
    role: def.role,
    strategyKey: def.strategyKey,
    params,
    closingDiscount: def.closingDiscount,
    result,
    trace,
    discountTrace,
    forecast: compareForecastPeriods(result),
  });
}

function finishRun(plan, conditions) {
  return Object.freeze({
    kind: 'web-single-simulation',
    settings: plan.settings,
    seed: plan.seed,
    durationDays: plan.durationDays,
    conditions: Object.freeze(conditions),
  });
}

/** 동기 실행 (테스트·Node용) */
export function runUiSimulation(settings) {
  const plan = createRunPlan(settings);
  return finishRun(
    plan,
    plan.steps.map((step) => step()),
  );
}

/**
 * 브라우저용 실행: 조건 하나를 운영할 때마다 이벤트 루프에 한 번 양보한다(진행 표시 갱신).
 * 계산 자체는 메인 스레드에서 하며 백그라운드 스레드가 아니다. 조건 하나를 운영하는 동안(수십~수백 ms)은 화면이 멈출 수 있다.
 * @param {object} settings
 * @param {{ onProgress?: (info: { done: number, total: number, key: string | null }) => void, yieldFn?: () => Promise<void> }} [options]
 */
export async function runUiSimulationAsync(settings, { onProgress, yieldFn = defaultYield } = {}) {
  const plan = createRunPlan(settings);
  const total = plan.steps.length;
  const conditions = [];
  onProgress?.({ done: 0, total, key: plan.conditionKeys[0] ?? null });
  await yieldFn();
  for (let i = 0; i < total; i++) {
    conditions.push(plan.steps[i]());
    onProgress?.({ done: i + 1, total, key: plan.conditionKeys[i + 1] ?? null });
    await yieldFn();
  }
  return finishRun(plan, conditions);
}

function defaultYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 두 설정이 같은가 (화면에 표시된 결과와 현재 입력 비교용) */
export function sameSettings(a, b) {
  if (!a || !b) return false;
  return (
    a.durationDays === b.durationDays &&
    a.scenario === b.scenario &&
    a.closingDiscount === b.closingDiscount &&
    a.stockoutComparison === b.stockoutComparison
  );
}
