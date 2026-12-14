/**
 * 최종 평가 실행과 판정 (평가 도구 전용)
 *
 * 최종 평가용 시드(eval-1 ~ eval-100)는 파라미터와 실험 방법이 승인된 뒤에만 allowEvaluationSeeds: true로 실행한다.
 * 이 모듈은 그 실행을 지원할 뿐, 저장소의 어떤 코드·테스트도 최종 평가용 시드로 실행하지 않는다.
 * (테스트는 purpose 'test'와 테스트용 시드로 같은 흐름을 확인한다. 이때 AC1 ~ AC4는 조건 불일치로 판단 불가가 된다.)
 *
 * 순서
 *   0. 사전 검증 (시나리오를 만들기 전): 최종 평가 모드(purpose 'evaluation')는
 *      - 선정 결과 문서(selectionDocument)와 별도로 확정한 승인 해시(approvedSelectionSha256)가 필수이고,
 *        selectionVerification.verifySelectionDocument로 무결성·승인·정식 선정·후보·선정 규칙을 검사한다.
 *      - 계획은 검증된 선정 파라미터로 만든다(계획을 따로 넘기면 선정 파라미터가 같아야 한다).
 *      - 시드는 공식 평가 시드 100개(순서까지), 운영 기간 60일, allowEvaluationSeeds true, 판정 요구 조건은 FINAL_REQUIREMENTS.
 *      개발용·테스트용 실행은 축소된 설정을 쓸 수 있다(선정 결과 문서를 넘기면 무결성은 같은 방법으로 검사하고 승인 해시는 선택).
 *   1. 계획(plan.js)의 실제 실행 조건만 운영한다(겹치는 조건은 한 번).
 *   2. 실행 요약을 논리적 비교 조건에 나눠 붙이고, 조건별 집계(summary.js)를 만든다.
 *   3. 같은 시드 대응 비교(paired.js): 에이전트 vs 세 전략, 품절 보정 켬 vs 끔, 마감 할인 켬 vs 끔,
 *      기본 파라미터 에이전트 vs 기본 파라미터 이동평균(참고).
 *   4. 재현성 확인: 같은 계획을 전략 정의를 새로 만들어 다시 실행하고, 실행마다 실행 요약 전체와
 *      지문(fingerprint.js: 시나리오 전체, 운영 결과 전체 = 일별 기록·발주량·발주 이유·예측값·할인율·할인 이유·공개 기록·성과 지표)이
 *      완전히 같은지 비교한다. 원시 결과는 보관하지 않는다.
 *   5. AC1 ~ AC5 판정(criteria.js). AC5의 정보 접근 근거(테스트 실행 결과)는 호출자가 넘긴다(scripts/experiment).
 */
import { PRODUCT_IDS } from '../config/products.js';
import { judgeAC1, judgeAC2, judgeAC3, judgeAC4, judgeAC5, FINAL_REQUIREMENTS, combineStatuses } from './criteria.js';
import { comparePaired } from './paired.js';
import { runExperiment } from './runner.js';
import { summarizeCondition, REASON_KEYS } from './summary.js';
import { SEED_SETS } from './seeds.js';
import { buildFinalEvaluationPlan } from './plan.js';
import { STRATEGY_KEYS, createStrategyDefinition, paramsKey } from './candidates.js';
import { verifySelectionDocument } from './selectionVerification.js';

function executionConditionsOf(plan) {
  return plan.executionConditions.map((c) => ({
    key: c.key,
    strategy: createStrategyDefinition(c.strategyKey, c.params),
    closingDiscount: c.closingDiscount,
  }));
}

/** 품절 보정 효과: 같은 파라미터에서 stockoutCorrection만 다른 두 조건의 차이 */
export function stockoutCorrectionEffect(onSummary, offSummary, paired) {
  const d = (a, b) => (a === null || b === null ? null : a - b);
  // 품절 보정을 켰을 때 나빠진 항목 (숨기지 않고 그대로 보고)
  const worsened = [];
  const flag = (label, diff, higherIsWorse) => {
    if (diff !== null && (higherIsWorse ? diff > 0 : diff < 0)) worsened.push(label);
  };
  flag('평균 운영이익', paired.meanProfitDifference, false);
  flag('폐기율', d(onSummary.ratios.wasteRate, offSummary.ratios.wasteRate), true);
  flag('수요 충족률', d(onSummary.ratios.fillRate, offSummary.ratios.fillRate), false);
  flag('평균 품절 상품·일', d(onSummary.means.stockoutDays, offSummary.means.stockoutDays), true);
  flag('초기 MAE', d(onSummary.forecast.early.mae, offSummary.forecast.early.mae), true);
  flag('후기 MAE', d(onSummary.forecast.late.mae, offSummary.forecast.late.mae), true);
  for (const id of PRODUCT_IDS) {
    flag(`${id} 후기 MAE`, d(onSummary.byProduct[id].forecast.late.mae, offSummary.byProduct[id].forecast.late.mae), true);
  }
  return Object.freeze({
    note: '품절 보정 켬 − 끔. 품절 보정 끈 에이전트는 따로 최적화하지 않았다(선정 파라미터에서 stockoutCorrection만 변경).',
    meanProfitDifference: paired.meanProfitDifference,
    improvementOfMeanProfit: paired.improvementOfMeanProfit,
    wins: paired.wins,
    ties: paired.ties,
    losses: paired.losses,
    bootstrap: paired.bootstrap,
    wasteRateDifference: d(onSummary.ratios.wasteRate, offSummary.ratios.wasteRate),
    fillRateDifference: d(onSummary.ratios.fillRate, offSummary.ratios.fillRate),
    meanStockoutDaysDifference: d(onSummary.means.stockoutDays, offSummary.means.stockoutDays),
    earlyMaeDifference: d(onSummary.forecast.early.mae, offSummary.forecast.early.mae),
    lateMaeDifference: d(onSummary.forecast.late.mae, offSummary.forecast.late.mae),
    byProductMae: Object.freeze(
      Object.fromEntries(
        PRODUCT_IDS.map((id) => {
          const on = onSummary.byProduct[id].forecast;
          const off = offSummary.byProduct[id].forecast;
          return [id, { on: { early: on.early.mae, late: on.late.mae }, off: { early: off.early.mae, late: off.late.mae }, lateDifference: d(on.late.mae, off.late.mae) }];
        }),
      ),
    ),
    perSeed: paired.perSeed,
    worsened: Object.freeze(worsened),
  });
}

/**
 * @param {{
 *   plan: object, seeds: string[], purpose?: string, durationDays?: number, allowEvaluationSeeds?: boolean,
 *   checkReproducibility?: boolean, informationAccessEvidence?: object, requirements?: object,
 *   selectionDocument?: object, approvedSelectionSha256?: string,
 *   generate?: Function, onProgress?: Function,
 * }} options
 */
export function runEvaluation({
  plan,
  seeds,
  purpose = 'evaluation',
  durationDays = FINAL_REQUIREMENTS.durationDays,
  allowEvaluationSeeds = false,
  checkReproducibility = true,
  informationAccessEvidence,
  requirements = FINAL_REQUIREMENTS,
  selectionDocument,
  approvedSelectionSha256,
  generate,
  onProgress,
} = {}) {
  // ── 0. 사전 검증 (시나리오 생성 전) ──
  const finalMode = purpose === 'evaluation';
  let selection = null;
  if (finalMode) {
    if (allowEvaluationSeeds !== true) throw new RangeError('최종 평가 시드는 allowEvaluationSeeds: true로만 실행합니다.');
    if (!Array.isArray(seeds) || seeds.length !== SEED_SETS.evaluation.length || !SEED_SETS.evaluation.every((x, i) => seeds[i] === x)) {
      throw new RangeError('최종 평가는 공식 평가 시드 목록 전체를 정해진 순서대로 써야 합니다.');
    }
    if (durationDays !== FINAL_REQUIREMENTS.durationDays) throw new RangeError(`최종 평가 운영 기간은 ${FINAL_REQUIREMENTS.durationDays}일입니다.`);
    if (requirements !== FINAL_REQUIREMENTS) throw new RangeError('최종 평가의 판정 요구 조건은 바꿀 수 없습니다(FINAL_REQUIREMENTS).');
    if (selectionDocument === undefined) throw new TypeError('최종 평가에는 승인된 파라미터 선정 결과 문서(selectionDocument)가 필요합니다.');
  }
  if (selectionDocument !== undefined) {
    const verified = verifySelectionDocument(selectionDocument, { approvedSha256: approvedSelectionSha256, requireApproval: finalMode });
    const fromSelection = buildFinalEvaluationPlan(verified.selectedParams);
    if (plan !== undefined) {
      if (!plan || plan.kind !== 'final-evaluation-plan') throw new TypeError('buildFinalEvaluationPlan으로 만든 계획이 필요합니다.');
      const same = STRATEGY_KEYS.every((k) => plan.selectedParams?.[k] && paramsKey(plan.selectedParams[k]) === paramsKey(fromSelection.selectedParams[k]));
      if (!same) {
        throw new RangeError('넘긴 계획의 선정 파라미터가 검증된 선정 결과와 다릅니다.');
      }
    }
    plan = fromSelection;
    selection = Object.freeze({
      resultSha256: verified.resultSha256,
      approvedSha256: verified.approvedSha256,
      approved: verified.approved,
      candidateIds: verified.candidateIds,
      selectedParams: verified.selectedParams,
    });
  } else if (approvedSelectionSha256 !== undefined) {
    throw new TypeError('승인 해시를 넘기려면 선정 결과 문서(selectionDocument)도 넘겨야 합니다.');
  }
  if (!plan || plan.kind !== 'final-evaluation-plan') throw new TypeError('buildFinalEvaluationPlan으로 만든 계획이 필요합니다.');
  const common = { durationDays, seeds, purpose, allowEvaluationSeeds, ...(generate ? { generate } : {}) };
  const experiment = runExperiment({ ...common, conditions: executionConditionsOf(plan), ...(onProgress ? { onProgress } : {}) });

  let reproducibility = null;
  if (checkReproducibility) {
    const again = runExperiment({ ...common, conditions: executionConditionsOf(plan) });
    const sameRuns = JSON.stringify(again.runs) === JSON.stringify(experiment.runs);
    const sameScenarios = JSON.stringify(again.scenarioFingerprints) === JSON.stringify(experiment.scenarioFingerprints);
    const differing = [];
    for (const [key, recs] of Object.entries(experiment.runs)) {
      recs.forEach((r, i) => {
        const o = again.runs[key]?.[i];
        if (!o || o.fingerprints.result !== r.fingerprints.result || o.fingerprints.scenario !== r.fingerprints.scenario) differing.push(`${key}/${r.seed}`);
      });
    }
    reproducibility = Object.freeze({
      passed: sameRuns && sameScenarios && differing.length === 0,
      comparedRuns: again.executionCount,
      comparedResultFingerprints: again.executionCount,
      comparedScenarioFingerprints: Object.keys(again.scenarioFingerprints).length,
      differingRuns: Object.freeze(differing),
      method:
        '같은 계획을 전략 정의를 새로 만들어 다시 실행. 실행마다 실행 요약 전체와 지문(SHA-256, 정규화 직렬화)을 비교: ' +
        '시나리오 전체, 운영 결과 전체(일별 운영 기록, 발주량·발주 이유·예측값, 할인율·할인 이유, 공개 기록, 성과 지표).',
    });
  }

  const conditionResults = {};
  const summaries = {};
  for (const c of plan.logicalConditions) {
    const records = experiment.runs[c.executionKey];
    conditionResults[c.key] = Object.freeze({
      purpose,
      durationDays,
      closingDiscount: c.closingDiscount,
      strategyKey: c.strategyKey,
      params: c.params,
      records,
    });
    summaries[c.key] = summarizeCondition(records);
  }
  const R = conditionResults;
  const pair = (a, b) => comparePaired(R[a].records, R[b].records, { stream: `evaluation:${a}:vs:${b}` });
  const comparisons = {
    agentVsFixedOrder: pair('adaptiveAgent-selected', 'fixedOrder-selected'),
    agentVsTargetStock: pair('adaptiveAgent-selected', 'targetStock-selected'),
    agentVsMovingAverage: pair('adaptiveAgent-selected', 'movingAverage-selected'),
    stockoutCorrectionOnVsOff: pair('adaptiveAgent-selected', 'adaptiveAgent-selected-no-stockout-correction'),
    closingDiscountOnVsOff: pair('adaptiveAgent-selected-closing-discount', 'adaptiveAgent-selected'),
    supplementaryDefaultAgentVsDefaultMovingAverage: pair('adaptiveAgent-default', 'movingAverage-default'),
  };

  const mainKeys = plan.logicalConditions.filter((c) => c.role === 'main').map((c) => c.key);
  const reasonSum = (k) => mainKeys.reduce((s, key) => s + summaries[key].reasons[k], 0);
  const decisionReasons = Object.fromEntries(REASON_KEYS.map((k) => [k, reasonSum(k)]));
  const criteria = [
    judgeAC1({ agent: R['adaptiveAgent-selected'], movingAverage: R['movingAverage-selected'] }, requirements),
    judgeAC2({ agent: R['adaptiveAgent-selected'], movingAverage: R['movingAverage-selected'] }, requirements),
    judgeAC3({ agent: R['adaptiveAgent-selected'] }, requirements),
    judgeAC4({ agentDiscountOff: R['adaptiveAgent-selected'], agentDiscountOn: R['adaptiveAgent-selected-closing-discount'] }, requirements),
    judgeAC5({
      informationAccess: informationAccessEvidence,
      reproducibility: reproducibility ?? undefined,
      decisionReasons,
    }),
  ];

  return Object.freeze({
    kind: 'final-evaluation',
    purpose,
    durationDays,
    seeds: experiment.seeds,
    logicalConditionCount: plan.logicalConditionCount,
    executionConditionCount: plan.executionConditionCount,
    executionCount: experiment.executionCount,
    reproducibilityExecutionCount: reproducibility ? reproducibility.comparedRuns : 0,
    scenarioCount: experiment.scenarioCount,
    selectedParams: plan.selectedParams,
    /** 사용한 선정 결과 (문서를 넘긴 경우): 다시 계산한 SHA-256, 승인 해시, 선정 후보 id, 선정 파라미터 */
    selection,
    conditions: Object.freeze(plan.logicalConditions.map((c) => Object.freeze({ ...c, summary: summaries[c.key] }))),
    comparisons: Object.freeze(comparisons),
    stockoutCorrection: stockoutCorrectionEffect(
      summaries['adaptiveAgent-selected'],
      summaries['adaptiveAgent-selected-no-stockout-correction'],
      comparisons.stockoutCorrectionOnVsOff,
    ),
    reproducibility,
    criteria: Object.freeze(criteria),
    overallStatus: combineStatuses(criteria.map((c) => c.status)),
  });
}
