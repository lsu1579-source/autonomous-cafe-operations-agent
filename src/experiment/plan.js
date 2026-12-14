/**
 * 최종 평가 실험 계획 (순수 함수, 실행은 evaluation.js)
 *
 * 주요 비교 조건 6개 (파라미터 선정 뒤 고정):
 *   1. 선정 파라미터 고정 발주 (할인 끔)
 *   2. 선정 파라미터 목표 재고 (할인 끔)
 *   3. 선정 파라미터 이동평균 (할인 끔)
 *   4. 선정 파라미터 적응형 에이전트 (할인 끔, 품절 보정 켬)
 *   5. 4번 파라미터에서 품절 보정만 끈 에이전트 (할인 끔). 품절 보정 끈 전략은 따로 최적화하지 않는다
 *   6. 4번 파라미터에서 마감 할인만 켠 에이전트
 * 추가 비교 조건 4개: 기존 기본 파라미터의 고정 발주·목표 재고·이동평균·적응형 에이전트 (할인 끔).
 *   추가 비교는 참고용이며, 기본·선정 결과 중 유리한 쪽을 사후에 골라 주요 결과로 쓰지 않는다.
 *
 * 같은 실행 조건(전략, 전체 파라미터, 할인 설정)이 겹치면(예: 선정값 = 기본값) 한 번만 실행해 결과를 재사용한다.
 * 그래서 논리적 비교 조건 수(logicalConditionCount)와 실제 실행 조건 수(executionConditionCount)를 따로 기록한다.
 */
import { DEFAULT_PARAMS, STRATEGY_KEYS, STRATEGY_LABELS, createStrategyDefinition, paramsKey } from './candidates.js';

export const MAIN_CONDITION_KEYS = Object.freeze([
  'fixedOrder-selected',
  'targetStock-selected',
  'movingAverage-selected',
  'adaptiveAgent-selected',
  'adaptiveAgent-selected-no-stockout-correction',
  'adaptiveAgent-selected-closing-discount',
]);

export const SUPPLEMENTARY_CONDITION_KEYS = Object.freeze([
  'fixedOrder-default',
  'targetStock-default',
  'movingAverage-default',
  'adaptiveAgent-default',
]);

/** 선정 파라미터 검사: 네 전략 모두, 기존 생성 함수의 검사 통과, 에이전트는 품절 보정 켬 */
export function assertSelectedParams(selected) {
  if (selected === null || typeof selected !== 'object' || Array.isArray(selected)) throw new TypeError('선정 파라미터는 객체여야 합니다.');
  const keys = Object.keys(selected);
  const missing = STRATEGY_KEYS.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !STRATEGY_KEYS.includes(k));
  if (missing.length || extra.length) throw new TypeError(`선정 파라미터의 전략 목록 오류 (누락: ${missing.join(', ') || '없음'}, 알 수 없음: ${extra.join(', ') || '없음'})`);
  const full = {};
  for (const k of STRATEGY_KEYS) {
    full[k] = createStrategyDefinition(k, selected[k]).params; // 기본값을 채운 전체 파라미터, 범위 검사 포함
  }
  if (full.adaptiveAgent.stockoutCorrection !== true) throw new RangeError('선정된 적응형 에이전트는 품절 보정을 켠 파라미터여야 합니다.');
  return Object.freeze(full);
}

const executionKeyOf = (strategyKey, params, closingDiscount) => `${strategyKey}|${paramsKey(params)}|${closingDiscount}`;

/**
 * @param {Record<string, object>} selectedParams 전략 키 → 선정 파라미터
 */
export function buildFinalEvaluationPlan(selectedParams) {
  const sel = assertSelectedParams(selectedParams);
  const logical = [
    { key: 'fixedOrder-selected', role: 'main', strategyKey: 'fixedOrder', params: sel.fixedOrder, closingDiscount: false },
    { key: 'targetStock-selected', role: 'main', strategyKey: 'targetStock', params: sel.targetStock, closingDiscount: false },
    { key: 'movingAverage-selected', role: 'main', strategyKey: 'movingAverage', params: sel.movingAverage, closingDiscount: false },
    { key: 'adaptiveAgent-selected', role: 'main', strategyKey: 'adaptiveAgent', params: sel.adaptiveAgent, closingDiscount: false },
    {
      key: 'adaptiveAgent-selected-no-stockout-correction',
      role: 'main',
      strategyKey: 'adaptiveAgent',
      params: Object.freeze({ ...sel.adaptiveAgent, stockoutCorrection: false }),
      closingDiscount: false,
    },
    { key: 'adaptiveAgent-selected-closing-discount', role: 'main', strategyKey: 'adaptiveAgent', params: sel.adaptiveAgent, closingDiscount: true },
    ...STRATEGY_KEYS.map((k) => ({ key: `${k}-default`, role: 'supplementary', strategyKey: k, params: DEFAULT_PARAMS[k], closingDiscount: false })),
  ];
  const executionKeys = [];
  const executionIndex = new Map();
  const conditions = logical.map((c) => {
    const ek = executionKeyOf(c.strategyKey, c.params, c.closingDiscount);
    if (!executionIndex.has(ek)) {
      executionIndex.set(ek, `run-${String(executionKeys.length + 1).padStart(2, '0')}`);
      executionKeys.push(ek);
    }
    return Object.freeze({ ...c, label: `${STRATEGY_LABELS[c.strategyKey]} (${c.key})`, executionKey: executionIndex.get(ek) });
  });
  const executionConditions = executionKeys.map((ek) => {
    const first = conditions.find((c) => executionKeyOf(c.strategyKey, c.params, c.closingDiscount) === ek);
    return Object.freeze({
      key: executionIndex.get(ek),
      strategyKey: first.strategyKey,
      params: first.params,
      closingDiscount: first.closingDiscount,
      logicalConditions: Object.freeze(conditions.filter((c) => c.executionKey === executionIndex.get(ek)).map((c) => c.key)),
    });
  });
  return Object.freeze({
    kind: 'final-evaluation-plan',
    selectedParams: sel,
    logicalConditions: Object.freeze(conditions),
    executionConditions: Object.freeze(executionConditions),
    logicalConditionCount: conditions.length,
    executionConditionCount: executionConditions.length,
  });
}
