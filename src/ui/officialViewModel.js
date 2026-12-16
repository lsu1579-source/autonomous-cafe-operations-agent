/**
 * 공식 평가 결과 → 화면 데이터 (DOM 비의존, 순수 함수)
 *
 * 값은 모두 officialData.js(확정된 결과 JSON에서 추출한 경량 데이터)에서 읽는다.
 * 브라우저에서 공식 평가를 다시 실행하지 않으며, 단일 시뮬레이션 결과와 섞지 않는다.
 * 반올림은 화면 표시 단계(format.js)에서만 한다.
 */
import { PRODUCTS, PRODUCT_IDS } from '../config/products.js';
import { OFFICIAL_RESULTS } from './officialData.js';

export const OFFICIAL = OFFICIAL_RESULTS;

/** 공식 평가 시드 이름 (접두사 + 번호) */
export function officialSeedName(number, data = OFFICIAL) {
  return `${data.seeds.prefix}-${number}`;
}

export const CONDITION_LABELS = Object.freeze({
  'fixedOrder-selected': '고정 발주 (선정 1.05)',
  'targetStock-selected': '목표 재고 보충 (선정 1.20)',
  'movingAverage-selected': '이동평균 발주 (선정 1.30·14일)',
  'adaptiveAgent-selected': '적응형 에이전트 (선정)',
  'adaptiveAgent-selected-no-stockout-correction': '에이전트 · 품절 보정 끔',
  'adaptiveAgent-selected-closing-discount': '에이전트 · 마감 할인 켬',
  'fixedOrder-default': '고정 발주 (기본 1.15)',
  'targetStock-default': '목표 재고 보충 (기본 1.15)',
  'movingAverage-default': '이동평균 발주 (기본 1.15·7일)',
  'adaptiveAgent-default': '적응형 에이전트 (기본)',
});

/** 차트 색 키 (전략별 같은 색) */
export function seriesKeyOf(conditionKey) {
  if (conditionKey === 'adaptiveAgent-selected-closing-discount') return 'adaptiveAgentDiscount';
  if (conditionKey === 'adaptiveAgent-selected-no-stockout-correction') return 'adaptiveAgentNoCorrection';
  return conditionKey.split('-')[0];
}

export const STRATEGY_NAMES = Object.freeze({
  fixedOrder: '고정 발주',
  targetStock: '목표 재고 보충',
  movingAverage: '이동평균 발주',
  adaptiveAgent: '적응형 에이전트',
});

export function conditionByKey(key, data = OFFICIAL) {
  const c = data.conditions.find((x) => x.key === key);
  if (!c) throw new RangeError(`공식 평가 조건이 없습니다: ${key}`);
  return c;
}

/** 개요 */
export function officialOverview(data = OFFICIAL) {
  const main = data.conditions.filter((c) => c.role === 'main');
  const supp = data.conditions.filter((c) => c.role === 'supplementary');
  return Object.freeze({
    seedCount: data.seeds.numbers.length,
    firstSeed: officialSeedName(data.seeds.numbers[0], data),
    lastSeed: officialSeedName(data.seeds.numbers[data.seeds.numbers.length - 1], data),
    durationDays: data.durationDays,
    mainConditionCount: main.length,
    supplementaryConditionCount: supp.length,
    logicalConditionCount: data.logicalConditionCount,
    executionConditionCount: data.executionConditionCount,
    executionCount: data.executionCount,
    reproducibilityExecutionCount: data.reproducibilityExecutionCount,
    reproducibilityPassed: data.reproducibility.passed,
    differingRuns: data.reproducibility.differingRuns.length,
    scenarioCount: data.scenarioCount,
    overallStatus: data.overallStatus,
    hashes: data.meta.hashes,
    baseCommit: data.meta.baseCommit,
  });
}

/** 핵심 성과 */
export function officialHeadline(data = OFFICIAL) {
  const agent = conditionByKey('adaptiveAgent-selected', data).summary;
  const disc = conditionByKey('adaptiveAgent-selected-closing-discount', data).summary;
  const c = data.comparisons;
  const baselines = ['fixedOrder-selected', 'targetStock-selected', 'movingAverage-selected'].map((k) => ({ key: k, mean: conditionByKey(k, data).summary.profit.mean }));
  const strongest = baselines.reduce((a, b) => (b.mean > a.mean ? b : a));
  return Object.freeze({
    agentMeanProfit: agent.profit.mean,
    improvementVsMovingAverage: c.agentVsMovingAverage.improvementOfMeanProfit,
    improvementVsFixedOrder: c.agentVsFixedOrder.improvementOfMeanProfit,
    improvementVsTargetStock: c.agentVsTargetStock.improvementOfMeanProfit,
    strongestBaselineKey: strongest.key,
    winsVs: Object.freeze({
      fixedOrder: { wins: c.agentVsFixedOrder.wins, ties: c.agentVsFixedOrder.ties, losses: c.agentVsFixedOrder.losses },
      targetStock: { wins: c.agentVsTargetStock.wins, ties: c.agentVsTargetStock.ties, losses: c.agentVsTargetStock.losses },
      movingAverage: { wins: c.agentVsMovingAverage.wins, ties: c.agentVsMovingAverage.ties, losses: c.agentVsMovingAverage.losses },
    }),
    wasteRate: agent.ratios.wasteRate,
    fillRate: agent.ratios.fillRate,
    earlyMae: agent.forecast.early.mae,
    lateMae: agent.forecast.late.mae,
    maeImprovement: agent.forecast.improvement,
    discountMeanProfit: disc.profit.mean,
    discountWasteRate: disc.ratios.wasteRate,
  });
}

/** 평가 기준 AC1~AC5: 목표와 실제 */
export function criteriaRows(data = OFFICIAL) {
  const get = (id) => data.criteria.find((c) => c.id === id);
  const ac1 = get('AC1');
  const ac2 = get('AC2');
  const ac3 = get('AC3');
  const ac4 = get('AC4');
  const ac5 = get('AC5');
  return Object.freeze([
    {
      id: 'AC1',
      title: '수익성',
      status: ac1.status,
      target: '적응형 에이전트의 평균 운영이익이 이동평균 발주보다 3% 이상 높음 (규칙: 100 × Σ에이전트 ≥ 103 × Σ이동평균)',
      actual: [
        { label: '에이전트 평균 운영이익', value: ac1.measured.agentMeanProfit, type: 'won' },
        { label: '이동평균 평균 운영이익', value: ac1.measured.movingAverageMeanProfit, type: 'won' },
        { label: '개선율', value: ac1.measured.improvement, type: 'signedPercent' },
        { label: '기준', value: ac1.measured.threshold, type: 'percent' },
      ],
    },
    {
      id: 'AC2',
      title: '재고 효율',
      status: ac2.status,
      target: '합산 폐기율이 이동평균보다 낮고, 정가 수요 충족률 90% 이상',
      actual: [
        { label: '에이전트 폐기율', value: ac2.subChecks.wasteRate.agent, type: 'percent4' },
        { label: '이동평균 폐기율', value: ac2.subChecks.wasteRate.movingAverage, type: 'percent4' },
        { label: '에이전트 정가 수요 충족률', value: ac2.subChecks.fillRate.agent, type: 'percent3' },
        { label: '기준', value: ac2.subChecks.fillRate.threshold, type: 'percent' },
      ],
    },
    {
      id: 'AC3',
      title: '수요 학습',
      status: ac3.status,
      target: '마지막 30일 예측 MAE가 처음 7일 MAE보다 작음 (실제 정가 총수요 기준)',
      actual: [
        { label: '초기 7일 MAE', value: ac3.measured.earlyMae, type: 'mae5' },
        { label: '후기 30일 MAE', value: ac3.measured.lateMae, type: 'mae5' },
        { label: '예측 건수 (초기 / 후기)', value: `${ac3.measured.earlyCount.toLocaleString('en-US')} / ${ac3.measured.lateCount.toLocaleString('en-US')}`, type: 'text' },
        { label: '누락 (초기 / 후기)', value: `${ac3.measured.earlyMissing} / ${ac3.measured.lateMissing}`, type: 'text' },
      ],
    },
    {
      id: 'AC4',
      title: '마감 할인',
      status: ac4.status,
      target: '같은 에이전트에서 할인 켬이 끔보다 폐기율이 낮고, 평균 운영이익이 같거나 높음',
      actual: [
        { label: '폐기율 (끔 → 켬)', value: [ac4.subChecks.wasteRate.discountOff, ac4.subChecks.wasteRate.discountOn], type: 'percentPair' },
        { label: '평균 운영이익 (끔 → 켬)', value: [ac4.subChecks.profit.discountOffMean, ac4.subChecks.profit.discountOnMean], type: 'wonPair' },
      ],
    },
    {
      id: 'AC5',
      title: '신뢰성',
      status: ac5.status,
      target: '정보 접근 제한 테스트 통과, 같은 시드·설정의 재현성, 모든 발주·할인 결정의 이유 기록',
      actual: [
        { label: '정보 접근 테스트', value: `${data.meta.informationAccessTests.pass}/${data.meta.informationAccessTests.tests} 통과 (${ac5.subChecks.informationAccess.testFiles.length}개 파일)`, type: 'text' },
        { label: '재현성 재실행', value: `${ac5.subChecks.reproducibility.comparedRuns.toLocaleString('en-US')}회 모두 일치`, type: 'text' },
        {
          label: '발주 결정 (예상 / 기록 / 이유)',
          value: `${n(ac5.subChecks.decisionReasons.orderDecisionsExpected)} / ${n(ac5.subChecks.decisionReasons.orderDecisionsRecorded)} / ${n(ac5.subChecks.decisionReasons.ordersWithReason)}`,
          type: 'text',
        },
        {
          label: '할인 결정 (예상 / 기록 / 이유)',
          value: `${n(ac5.subChecks.decisionReasons.discountDecisionsExpected)} / ${n(ac5.subChecks.decisionReasons.discountDecisionsRecorded)} / ${n(ac5.subChecks.decisionReasons.discountsWithReason)}`,
          type: 'text',
        },
      ],
    },
  ]);
}

const n = (v) => v.toLocaleString('en-US');

/** 조건별 성과 표 */
export function conditionRows(data = OFFICIAL) {
  return Object.freeze(
    data.conditions.map((c) =>
      Object.freeze({
        key: c.key,
        label: CONDITION_LABELS[c.key] ?? c.key,
        role: c.role,
        seriesKey: seriesKeyOf(c.key),
        closingDiscount: c.closingDiscount,
        mean: c.summary.profit.mean,
        sd: c.summary.profit.standardDeviation,
        min: c.summary.profit.min,
        median: c.summary.profit.median,
        max: c.summary.profit.max,
        revenue: c.summary.means.revenue,
        purchaseCost: c.summary.means.purchaseCost,
        wasteRate: c.summary.ratios.wasteRate,
        fillRate: c.summary.ratios.fillRate,
        groupFillRate: c.summary.ratios.groupFillRate,
        stockoutDays: c.summary.means.stockoutDays,
        endingStock: c.summary.means.endingStock,
        earlyMae: c.summary.forecast.early.mae,
        lateMae: c.summary.forecast.late.mae,
      }),
    ),
  );
}

export const COMPARISON_LABELS = Object.freeze({
  agentVsFixedOrder: '에이전트 − 고정 발주',
  agentVsTargetStock: '에이전트 − 목표 재고',
  agentVsMovingAverage: '에이전트 − 이동평균',
  stockoutCorrectionOnVsOff: '품절 보정 켬 − 끔',
  closingDiscountOnVsOff: '마감 할인 켬 − 끔',
  supplementaryDefaultAgentVsDefaultMovingAverage: '(기본값) 에이전트 − 이동평균',
});

/** 같은 시드 대응 비교 */
export function comparisonRows(data = OFFICIAL) {
  return Object.freeze(
    Object.entries(data.comparisons).map(([name, c]) =>
      Object.freeze({
        name,
        label: COMPARISON_LABELS[name] ?? name,
        seriesKey: name === 'closingDiscountOnVsOff' ? 'adaptiveAgentDiscount' : 'adaptiveAgent',
        challengerMean: c.challengerMeanProfit,
        baselineMean: c.baselineMeanProfit,
        difference: c.meanProfitDifference,
        improvement: c.improvementOfMeanProfit,
        wins: c.wins,
        ties: c.ties,
        losses: c.losses,
        seedImprovementMin: c.seedImprovementDistribution.min,
        seedImprovementMedian: c.seedImprovementDistribution.median,
        seedImprovementMax: c.seedImprovementDistribution.max,
        lower: c.bootstrap.lower,
        upper: c.bootstrap.upper,
        wasteRateDifference: c.wasteRate.difference,
        fillRateDifference: c.fillRate.difference,
      }),
    ),
  );
}

/** 선정 vs 기본 파라미터 (보조 계산) */
export function selectedVsDefaultRows(data = OFFICIAL) {
  return Object.freeze(
    Object.entries(data.selectedVsDefault).map(([key, v]) => {
      const sel = conditionByKey(v.selectedKey, data).summary;
      const def = conditionByKey(v.defaultKey, data).summary;
      return Object.freeze({
        key,
        label: STRATEGY_NAMES[key],
        selectedMean: sel.profit.mean,
        defaultMean: def.profit.mean,
        difference: v.meanProfitDifference,
        improvement: v.improvementOfMeanProfit,
        wins: v.wins,
        ties: v.ties,
        losses: v.losses,
        lower: v.bootstrap.lower,
        upper: v.bootstrap.upper,
        wasteRateDifference: v.wasteRateDifference,
        fillRateDifference: v.fillRateDifference,
      });
    }),
  );
}

/** 상품별 초기·후기 MAE (선정 에이전트) */
export function productMaeRows(data = OFFICIAL) {
  const s = conditionByKey('adaptiveAgent-selected', data).summary;
  return Object.freeze(
    PRODUCTS.map((p) =>
      Object.freeze({
        id: p.id,
        name: p.name,
        earlyMae: s.byProduct[p.id].forecast.early.mae,
        lateMae: s.byProduct[p.id].forecast.late.mae,
        improvement: s.byProduct[p.id].forecast.improvement,
        worsened: s.byProduct[p.id].forecast.worsened,
      }),
    ),
  );
}

/** 상품별 성과 (주요 4조건) */
export function productComparisonRows(data = OFFICIAL) {
  const keys = ['fixedOrder-selected', 'targetStock-selected', 'movingAverage-selected', 'adaptiveAgent-selected'];
  return Object.freeze(
    PRODUCTS.map((p) =>
      Object.freeze({
        id: p.id,
        name: p.name,
        byCondition: Object.freeze(
          keys.map((k) => {
            const x = conditionByKey(k, data).summary.byProduct[p.id];
            return Object.freeze({ key: k, label: CONDITION_LABELS[k], profitMean: x.profit.mean, wasteRate: x.ratios.wasteRate, fillRate: x.ratios.fillRate, lateMae: x.forecast.late.mae });
          }),
        ),
      }),
    ),
  );
}

/**
 * 에이전트(선정)가 기존 전략(선정)보다 불리한 상품 지표 — 숨기지 않고 표시하기 위해 데이터에서 찾는다.
 */
export function adverseProductFindings(data = OFFICIAL) {
  const agent = conditionByKey('adaptiveAgent-selected', data).summary.byProduct;
  const out = [];
  for (const k of ['fixedOrder-selected', 'targetStock-selected', 'movingAverage-selected']) {
    const b = conditionByKey(k, data).summary.byProduct;
    for (const id of PRODUCT_IDS) {
      const name = PRODUCTS.find((p) => p.id === id).name;
      if (agent[id].ratios.fillRate < b[id].ratios.fillRate) out.push({ productId: id, productName: name, baselineKey: k, metric: 'fillRate', agent: agent[id].ratios.fillRate, baseline: b[id].ratios.fillRate });
      if (agent[id].ratios.wasteRate > b[id].ratios.wasteRate) out.push({ productId: id, productName: name, baselineKey: k, metric: 'wasteRate', agent: agent[id].ratios.wasteRate, baseline: b[id].ratios.wasteRate });
      if (agent[id].profit.mean < b[id].profit.mean) out.push({ productId: id, productName: name, baselineKey: k, metric: 'profit', agent: agent[id].profit.mean, baseline: b[id].profit.mean });
    }
  }
  return Object.freeze(out.map(Object.freeze));
}

/** 후기 MAE가 초기 MAE 이상인 평가 시드 (선정 에이전트) */
export function worsenedForecastSeeds(data = OFFICIAL) {
  const s = conditionByKey('adaptiveAgent-selected', data).summary.bySeed;
  return Object.freeze(
    data.seeds.numbers
      .map((num, i) => ({ seed: officialSeedName(num, data), earlyMae: s.earlyMae[i], lateMae: s.lateMae[i] }))
      .filter((x) => x.lateMae >= x.earlyMae)
      .map(Object.freeze),
  );
}

/** 대응 비교에서 비교 대상이 이기지 못한 시드 */
export function nonWinningSeeds(comparisonName, data = OFFICIAL) {
  const c = data.comparisons[comparisonName];
  const a = conditionByKey(c.challenger, data).summary.bySeed.operatingProfit;
  const b = conditionByKey(c.baseline, data).summary.bySeed.operatingProfit;
  return Object.freeze(
    data.seeds.numbers
      .map((num, i) => ({ seed: officialSeedName(num, data), difference: a[i] - b[i] }))
      .filter((x) => x.difference <= 0)
      .map(Object.freeze),
  );
}

/** 시드별 에이전트 − 비교 전략 이익 차이 (분포 표시용) */
export function seedDifferences(comparisonName, data = OFFICIAL) {
  const c = data.comparisons[comparisonName];
  const a = conditionByKey(c.challenger, data).summary.bySeed.operatingProfit;
  const b = conditionByKey(c.baseline, data).summary.bySeed.operatingProfit;
  return Object.freeze(a.map((v, i) => v - b[i]));
}

/** 민감도 분석 표 */
export function sensitivityRows(data = OFFICIAL) {
  const s = data.sensitivity;
  return Object.freeze(
    s.percents.map((p) =>
      Object.freeze({
        percent: p,
        referenceSales: s.byPercent[p].referenceSales,
        strategies: s.byPercent[p].strategies,
        agentVs: s.byPercent[p].agentVs,
      }),
    ),
  );
}
