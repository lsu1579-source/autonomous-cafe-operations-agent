/**
 * 파라미터 후보와 선정 규칙 (평가 도구 전용, 순수 함수)
 *
 * 전략마다 후보 25개를 실행 결과와 무관하게 미리 정한 순서로 둔다(후보 순서 = 동점 처리 순서).
 * 모든 후보에 기존 기본 파라미터가 들어 있다.
 *
 * - 고정 발주·목표 재고: 발주 계수 0.55 ~ 1.75, 0.05 간격 25개 (오름차순). 기본 1.15는 13번째.
 *   부동소수점 누적 덧셈 대신 1/1000 단위 정수(550, 600, …, 1750)를 1000으로 나눠 만든다.
 *   그래서 모든 값이 orderFactorUnits의 "소수점 셋째 자리까지" 검사를 통과한다.
 * - 이동평균: 발주 계수 {0.85, 1.00, 1.15, 1.30, 1.45} × 기간 {3, 5, 7, 10, 14}일, 25개 조합.
 *   순서는 계수 오름차순, 같은 계수 안에서 기간 오름차순. 기본(1.15, 7일)은 13번째.
 * - 적응형 에이전트: 기본 파라미터 1개(첫 번째) + 기본값에서 파라미터 하나만 바꾼 24개.
 *   순서: 기본 → maxStockoutUplift(오름차순 6개) → baseLevelPriorSd → effectPriorSd → initialCv.
 *   stockoutCorrection은 바꾸지 않는다(true). 파라미터 간 상호작용이나 전역 최적값을 찾는 완전 탐색이 아니다.
 *
 * 선정 규칙 (selectCandidate)
 * - 같은 시드 목록에서 후보별 운영이익 합계(정수)를 계산해 가장 큰 후보를 고른다.
 *   모든 후보의 시드 수가 같으므로 평균 운영이익 기준과 같다.
 * - 동점: 기본 파라미터 후보가 공동 최고이면 기본 파라미터, 아니면 후보 순서가 앞선 후보.
 * - 폐기율, 수요 충족률, 예측 오차는 기록만 하고 선정 조건으로 쓰지 않는다.
 */
import { ORDER_FACTOR_SCALE } from '../strategies/common.js';
import { FIXED_ORDER_DEFAULTS, createFixedOrderStrategy } from '../strategies/fixedOrder.js';
import { TARGET_STOCK_DEFAULTS, createTargetStockStrategy } from '../strategies/targetStock.js';
import { MOVING_AVERAGE_DEFAULTS, createMovingAverageStrategy } from '../strategies/movingAverage.js';
import { ADAPTIVE_AGENT_DEFAULTS, createAdaptiveAgent } from '../agent/adaptiveAgent.js';

/** 전략 키 (후보 선정 단위). 순서 고정 */
export const STRATEGY_KEYS = Object.freeze(['fixedOrder', 'targetStock', 'movingAverage', 'adaptiveAgent']);

export const STRATEGY_LABELS = Object.freeze({
  fixedOrder: '고정 발주',
  targetStock: '목표 재고 보충',
  movingAverage: '이동평균 발주',
  adaptiveAgent: '적응형 에이전트',
});

/** 전략별 기본 파라미터 (기존 코드의 기본값 그대로) */
export const DEFAULT_PARAMS = Object.freeze({
  fixedOrder: FIXED_ORDER_DEFAULTS,
  targetStock: TARGET_STOCK_DEFAULTS,
  movingAverage: MOVING_AVERAGE_DEFAULTS,
  adaptiveAgent: ADAPTIVE_AGENT_DEFAULTS,
});

/** 전략별 후보 수 */
export const CANDIDATES_PER_STRATEGY = 25;

/** 고정 발주·목표 재고의 발주 계수 후보 (1/1000 단위 정수): 550, 600, …, 1750 */
export const ORDER_FACTOR_UNIT_CANDIDATES = Object.freeze(Array.from({ length: 25 }, (_, i) => 550 + 50 * i));

/** 이동평균 후보 축 */
export const MOVING_AVERAGE_FACTOR_UNITS = Object.freeze([850, 1000, 1150, 1300, 1450]);
export const MOVING_AVERAGE_WINDOWS = Object.freeze([3, 5, 7, 10, 14]);

/** 적응형 에이전트: 기본값에서 하나만 바꾸는 후보 값 (순서 고정) */
export const ADAPTIVE_AGENT_VARIATIONS = Object.freeze({
  maxStockoutUplift: Object.freeze([0.1, 0.25, 0.35, 0.75, 1, 1.5]),
  baseLevelPriorSd: Object.freeze([0.1, 0.15, 0.2, 0.4, 0.5, 0.75]),
  effectPriorSd: Object.freeze([0.05, 0.1, 0.15, 0.3, 0.4, 0.6]),
  initialCv: Object.freeze([0.1, 0.15, 0.2, 0.4, 0.5, 0.75]),
});

const factorOf = (units) => units / ORDER_FACTOR_SCALE;
const pad = (n) => String(n).padStart(2, '0');

/** 파라미터 객체를 키 순서와 무관한 비교용 문자열로 */
export function paramsKey(params) {
  return JSON.stringify(Object.keys(params).sort().map((k) => [k, params[k]]));
}

function freezeCandidate(strategyKey, index, params, variedParam = null) {
  const full = Object.freeze({ ...DEFAULT_PARAMS[strategyKey], ...params });
  return Object.freeze({
    id: `${strategyKey}-c${pad(index + 1)}`,
    strategyKey,
    index,
    params: full,
    isDefault: paramsKey(full) === paramsKey(DEFAULT_PARAMS[strategyKey]),
    variedParam,
  });
}

function buildCandidates() {
  const fixed = ORDER_FACTOR_UNIT_CANDIDATES.map((u, i) => freezeCandidate('fixedOrder', i, { orderFactor: factorOf(u) }, 'orderFactor'));
  const target = ORDER_FACTOR_UNIT_CANDIDATES.map((u, i) => freezeCandidate('targetStock', i, { orderFactor: factorOf(u) }, 'orderFactor'));
  const moving = [];
  for (const u of MOVING_AVERAGE_FACTOR_UNITS) {
    for (const w of MOVING_AVERAGE_WINDOWS) {
      moving.push(freezeCandidate('movingAverage', moving.length, { orderFactor: factorOf(u), windowDays: w }));
    }
  }
  const agent = [freezeCandidate('adaptiveAgent', 0, {})];
  for (const [key, values] of Object.entries(ADAPTIVE_AGENT_VARIATIONS)) {
    for (const v of values) agent.push(freezeCandidate('adaptiveAgent', agent.length, { [key]: v }, key));
  }
  return Object.freeze({
    fixedOrder: Object.freeze(fixed),
    targetStock: Object.freeze(target),
    movingAverage: Object.freeze(moving),
    adaptiveAgent: Object.freeze(agent),
  });
}

/** 전략별 후보 목록 (고정 순서) */
export const PARAMETER_CANDIDATES = buildCandidates();

/**
 * 전략 키와 파라미터로 전략 정의를 만든다(기존 생성 함수 그대로, 파라미터 검사도 기존 함수가 한다).
 * @param {string} strategyKey
 * @param {object} params
 */
export function createStrategyDefinition(strategyKey, params) {
  switch (strategyKey) {
    case 'fixedOrder':
      return createFixedOrderStrategy(params);
    case 'targetStock':
      return createTargetStockStrategy(params);
    case 'movingAverage':
      return createMovingAverageStrategy(params);
    case 'adaptiveAgent':
      return createAdaptiveAgent(params);
    default:
      throw new TypeError(`알 수 없는 전략 키: ${String(strategyKey)}`);
  }
}

/**
 * 후보 선정: 운영이익 합계(정수)가 가장 큰 후보. 동점이면 기본 파라미터 후보, 그다음 후보 순서.
 * @param {ReadonlyArray<{ id: string, index: number, isDefault: boolean }>} candidates 고정 순서의 후보 목록
 * @param {Record<string, number>} profitSums 후보 id → 같은 시드 목록에서의 운영이익 합계(안전한 정수)
 */
export function selectCandidate(candidates, profitSums) {
  if (!Array.isArray(candidates) || candidates.length === 0) throw new TypeError('후보 목록이 비어 있습니다.');
  for (let i = 0; i < candidates.length; i++) {
    if (!(i in candidates)) throw new TypeError(`후보 목록 ${i}번째 항목이 비어 있습니다.`);
    const v = profitSums[candidates[i].id];
    if (!Number.isSafeInteger(v)) throw new TypeError(`후보 ${candidates[i].id}의 운영이익 합계는 안전한 정수여야 합니다: ${String(v)}`);
  }
  let best = -Infinity;
  for (const c of candidates) best = Math.max(best, profitSums[c.id]);
  const tied = candidates.filter((c) => profitSums[c.id] === best);
  const selected = tied.find((c) => c.isDefault) ?? tied[0];
  return Object.freeze({
    selected,
    bestProfitSum: best,
    tiedCandidateIds: Object.freeze(tied.map((c) => c.id)),
    tieBroken: tied.length > 1,
    tieRule: tied.length > 1 ? (tied.some((c) => c.isDefault) ? 'default' : 'candidate-order') : null,
  });
}

/**
 * 선정된 후보가 탐색 범위의 경계에 있는지. 경계에 있으면 범위 밖에 더 나은 값이 있을 수 있다.
 * @returns {{ atBoundary: boolean, details: string[] }}
 */
export function boundaryInfo(candidate) {
  const details = [];
  const { strategyKey, params } = candidate;
  if (strategyKey === 'fixedOrder' || strategyKey === 'targetStock') {
    const u = Math.round(params.orderFactor * ORDER_FACTOR_SCALE);
    if (u === ORDER_FACTOR_UNIT_CANDIDATES[0]) details.push('orderFactor 최솟값(0.55)');
    if (u === ORDER_FACTOR_UNIT_CANDIDATES.at(-1)) details.push('orderFactor 최댓값(1.75)');
  } else if (strategyKey === 'movingAverage') {
    const u = Math.round(params.orderFactor * ORDER_FACTOR_SCALE);
    if (u === MOVING_AVERAGE_FACTOR_UNITS[0]) details.push('orderFactor 최솟값(0.85)');
    if (u === MOVING_AVERAGE_FACTOR_UNITS.at(-1)) details.push('orderFactor 최댓값(1.45)');
    if (params.windowDays === MOVING_AVERAGE_WINDOWS[0]) details.push('windowDays 최솟값(3일)');
    if (params.windowDays === MOVING_AVERAGE_WINDOWS.at(-1)) details.push('windowDays 최댓값(14일)');
  } else if (strategyKey === 'adaptiveAgent' && candidate.variedParam) {
    const values = ADAPTIVE_AGENT_VARIATIONS[candidate.variedParam];
    const v = params[candidate.variedParam];
    if (v === values[0]) details.push(`${candidate.variedParam} 최솟값(${values[0]})`);
    if (v === values.at(-1)) details.push(`${candidate.variedParam} 최댓값(${values.at(-1)})`);
  }
  return Object.freeze({ atBoundary: details.length > 0, details: Object.freeze(details) });
}
