/**
 * 공정한 파라미터 선정 (평가 도구 전용)
 *
 * 정식 설계(TUNING_DESIGN): 60일, 파라미터 선정용 시드 tune-1 ~ tune-20, 마감 할인 끔, 기본 개업 전 참고 판매량,
 * 네 전략 × 후보 25개 = 100개 조건 × 20개 시드 = 2,000회 운영.
 * - 모든 후보가 같은 20개 시나리오를 쓴다(시드마다 한 번 만들어 재사용). 실행마다 전략 인스턴스는 새로 만든다.
 * - 선정: 후보별 운영이익 합계(정수)가 가장 큰 후보. 동점이면 기본 파라미터, 그다음 후보 순서(candidates.selectCandidate).
 * - 폐기율·수요 충족률·예측 오차는 함께 기록하지만 선정 조건으로 쓰지 않는다.
 * - 결과를 보고 후보를 추가하거나 범위를 넓히지 않는다. 선정 후보가 탐색 범위의 경계이면 boundary에 기록한다.
 *
 * runTuning은 테스트를 위해 시드·기간·전략 일부만 지정할 수 있다. 그때 결과의 official은 false다.
 */
import {
  CANDIDATES_PER_STRATEGY,
  DEFAULT_PARAMS,
  PARAMETER_CANDIDATES,
  STRATEGY_KEYS,
  STRATEGY_LABELS,
  boundaryInfo,
  createStrategyDefinition,
  selectCandidate,
} from './candidates.js';
import { runExperiment } from './runner.js';
import { SEED_SETS } from './seeds.js';
import { summarizeCondition } from './summary.js';
import { comparePaired } from './paired.js';

export const TUNING_DESIGN = Object.freeze({
  purpose: 'tuning',
  durationDays: 60,
  seeds: SEED_SETS.tuning,
  closingDiscount: false,
  openingReferenceSales: 'default (src/config/operations.js OPENING_REFERENCE_SALES)',
  strategyKeys: STRATEGY_KEYS,
  candidatesPerStrategy: CANDIDATES_PER_STRATEGY,
  selectionRule:
    '후보별 운영이익 합계(정수, 같은 시드 목록)가 가장 큰 후보. 동점이면 기본 파라미터 후보, 그다음 고정된 후보 순서. ' +
    '폐기율·수요 충족률·예측 오차는 기록만 하고 선정 조건으로 쓰지 않는다.',
});

/** 후보마다 실행 조건 하나 (조건 키 = 후보 id) */
export function buildTuningConditions(strategyKeys = STRATEGY_KEYS) {
  return strategyKeys.flatMap((key) => {
    if (!STRATEGY_KEYS.includes(key)) throw new TypeError(`알 수 없는 전략 키: ${String(key)}`);
    return PARAMETER_CANDIDATES[key].map((c) => ({ key: c.id, strategy: createStrategyDefinition(key, c.params), closingDiscount: false }));
  });
}

/**
 * 실험 결과(runExperiment)에서 전략별 후보 성과와 선정 결과를 만든다.
 * @param {object} experiment runExperiment 결과
 * @param {string[]} strategyKeys
 */
export function selectFromExperiment(experiment, strategyKeys = STRATEGY_KEYS) {
  const strategies = {};
  for (const key of strategyKeys) {
    const candidates = PARAMETER_CANDIDATES[key];
    const summaries = Object.fromEntries(candidates.map((c) => [c.id, summarizeCondition(experiment.runs[c.id])]));
    const profitSums = Object.fromEntries(candidates.map((c) => [c.id, summaries[c.id].profit.sum]));
    const selection = selectCandidate(candidates, profitSums);
    const def = candidates.find((c) => c.isDefault);
    const ranking = [...candidates]
      .sort((a, b) => profitSums[b.id] - profitSums[a.id] || (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0) || a.index - b.index)
      .map((c, rank) =>
        Object.freeze({
          rank: rank + 1,
          id: c.id,
          meanProfit: summaries[c.id].profit.mean,
          differenceFromBestMean: summaries[c.id].profit.mean - summaries[selection.selected.id].profit.mean,
        }),
      );
    strategies[key] = Object.freeze({
      label: STRATEGY_LABELS[key],
      defaultParams: DEFAULT_PARAMS[key],
      defaultCandidateId: def.id,
      candidates: Object.freeze(
        candidates.map((c) =>
          Object.freeze({
            id: c.id,
            index: c.index,
            params: c.params,
            isDefault: c.isDefault,
            variedParam: c.variedParam,
            summary: summaries[c.id],
            /** 실행별 운영 결과 전체의 지문 (재현성 독립 확인용) */
            runFingerprints: Object.freeze(experiment.runs[c.id].map((r) => Object.freeze({ seed: r.seed, result: r.fingerprints.result }))),
          }),
        ),
      ),
      ranking: Object.freeze(ranking),
      selection: Object.freeze({
        candidateId: selection.selected.id,
        params: selection.selected.params,
        isDefault: selection.selected.isDefault,
        bestProfitSum: selection.bestProfitSum,
        tiedCandidateIds: selection.tiedCandidateIds,
        tieBroken: selection.tieBroken,
        tieRule: selection.tieRule,
        boundary: boundaryInfo(selection.selected),
      }),
      selectedVsDefault: comparePaired(experiment.runs[selection.selected.id], experiment.runs[def.id], { stream: `tuning:${key}:selected-vs-default` }),
    });
  }
  return Object.freeze(strategies);
}

/**
 * 파라미터 선정 실험 실행.
 * @param {{ seeds?: string[], durationDays?: number, strategyKeys?: string[], purpose?: string,
 *           generate?: Function, onProgress?: Function }} [options]
 */
export function runTuning({
  seeds = TUNING_DESIGN.seeds,
  durationDays = TUNING_DESIGN.durationDays,
  strategyKeys = STRATEGY_KEYS,
  purpose = TUNING_DESIGN.purpose,
  generate,
  onProgress,
} = {}) {
  if (purpose === 'evaluation') throw new RangeError('파라미터 선정에는 최종 평가용 시드를 쓸 수 없습니다.');
  const conditions = buildTuningConditions(strategyKeys);
  const experiment = runExperiment({
    durationDays,
    seeds,
    purpose,
    conditions,
    allowEvaluationSeeds: false,
    ...(generate ? { generate } : {}),
    ...(onProgress ? { onProgress } : {}),
  });
  return buildTuningResult({ experiment, strategyKeys });
}

/**
 * 반복 실행 결과(runExperiment 형태)에서 파라미터 선정 결과 객체를 만든다(runTuning의 마지막 단계).
 * official은 정식 설계(용도 tuning, 60일, 공식 선정 시드 20개 순서대로, 전략 4종)와 같을 때만 true다.
 * 정식 여부는 실행 조건만 보고 정하므로, 최종 평가에는 별도로 승인한 결과 해시가 필요하다(selectionVerification.js).
 * @param {{ experiment: object, strategyKeys?: string[] }} options
 */
export function buildTuningResult({ experiment, strategyKeys = STRATEGY_KEYS }) {
  const { seeds, durationDays, purpose } = experiment;
  const official =
    purpose === 'tuning' &&
    durationDays === TUNING_DESIGN.durationDays &&
    seeds.length === TUNING_DESIGN.seeds.length &&
    TUNING_DESIGN.seeds.every((s, i) => seeds[i] === s) &&
    strategyKeys.length === STRATEGY_KEYS.length &&
    STRATEGY_KEYS.every((k, i) => strategyKeys[i] === k);
  const strategies = selectFromExperiment(experiment, strategyKeys);
  return Object.freeze({
    kind: 'parameter-tuning',
    official,
    design: Object.freeze({ ...TUNING_DESIGN, seeds: experiment.seeds, durationDays, purpose, strategyKeys: Object.freeze([...strategyKeys]) }),
    executionCount: experiment.executionCount,
    scenarioCount: experiment.scenarioCount,
    conditionCount: experiment.conditions.length,
    /** 시드별 시나리오 전체의 지문 */
    scenarioFingerprints: experiment.scenarioFingerprints,
    strategies,
    /** 최종 평가 계획에 넘길 선정 파라미터 (승인 전 '제안' 상태) */
    selectedParams: Object.freeze(Object.fromEntries(strategyKeys.map((k) => [k, strategies[k].selection.params]))),
  });
}
