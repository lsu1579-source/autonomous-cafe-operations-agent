/**
 * 공식 평가 결과 화면 (브라우저 전용). 확정된 결과 데이터만 표시하며 브라우저에서 다시 실행하지 않는다.
 */
import { h, replaceChildren } from '../dom.js';
import { PRODUCTS } from '../../config/products.js';
import {
  OFFICIAL,
  CONDITION_LABELS,
  STRATEGY_NAMES,
  adverseProductFindings,
  comparisonRows,
  conditionRows,
  criteriaRows,
  nonWinningSeeds,
  officialHeadline,
  officialOverview,
  productComparisonRows,
  productMaeRows,
  selectedVsDefaultRows,
  sensitivityRows,
  worsenedForecastSeeds,
} from '../officialViewModel.js';
import { layoutBarChart, layoutIntervalChart } from '../charts.js';
import { environmentInfo } from '../modelInfo.js';
import {
  formatCount,
  formatDecimal,
  formatMaeChange,
  formatManWon,
  formatNumber,
  formatPercent,
  formatPointDiff,
  formatSignedDecimal,
  formatSignedPercent,
  formatSignedWon,
  formatWon,
  formatWonShort,
} from '../format.js';
import { callout, chartCard, kpiCard, statusBadge, strategyName, table } from './common.js';

function actualValue(item) {
  switch (item.type) {
    case 'won':
      return formatWon(item.value);
    case 'signedPercent':
      return formatSignedPercent(item.value);
    case 'percent':
      return formatPercent(item.value, 0);
    case 'percent3':
      return formatPercent(item.value, 3);
    case 'percent4':
      return formatPercent(item.value, 4);
    case 'mae5':
      return formatDecimal(item.value, 5);
    case 'percentPair':
      return `${formatPercent(item.value[0], 4)} → ${formatPercent(item.value[1], 4)}`;
    case 'wonPair':
      return `${formatWon(item.value[0])} → ${formatWon(item.value[1])}`;
    default:
      return String(item.value);
  }
}

const METRIC_LABEL = { fillRate: '정가 수요 충족률', wasteRate: '폐기율', profit: '평균 운영이익' };

export function renderOfficialView(root) {
  const o = officialOverview();
  const hl = officialHeadline();
  const crit = criteriaRows();
  const conds = conditionRows();
  const cmps = comparisonRows();
  const svd = selectedVsDefaultRows();
  const maeRows = productMaeRows();
  const prodRows = productComparisonRows();
  const adverse = adverseProductFindings();
  const worseSeeds = worsenedForecastSeeds();
  const sens = sensitivityRows();
  const so = OFFICIAL.stockoutCorrection;
  const ac4 = OFFICIAL.closingDiscountDetail;
  const stockoutLoss = nonWinningSeeds('stockoutCorrectionOnVsOff');
  const env = environmentInfo();

  const header = h(
    'div',
    { class: 'result-header' },
    h(
      'div',
      null,
      h('p', { class: 'eyebrow' }, '공식 최종 평가 · 확정 결과'),
      h('h2', { class: 'panel-title' }, `평가용 시나리오 ${o.seedCount}개 × ${o.durationDays}일 운영`),
      h('p', { class: 'muted small' }, '이 화면의 값은 확정된 결과 파일에서 옮긴 것이며, 브라우저에서 다시 계산하지 않습니다.'),
    ),
    h('div', { class: 'overall' }, h('span', { class: 'muted small' }, '평가 기준 종합'), statusBadge(o.overallStatus)),
  );

  const overview = h(
    'div',
    { class: 'overview-grid' },
    ovItem('평가용 시나리오', `${o.seedCount}개`, `${o.firstSeed} ~ ${o.lastSeed}`),
    ovItem('운영 기간', `${o.durationDays}일`, '시나리오마다'),
    ovItem('비교 조건', `${o.mainConditionCount} + ${o.supplementaryConditionCount}개`, '주요 조건 + 기본 파라미터 추가 비교'),
    ovItem('공식 실행', `${formatNumber(o.executionCount)}회`, `${o.logicalConditionCount}개 조건 × ${o.seedCount}개 시나리오`),
    ovItem('재현성 재실행', `${formatNumber(o.reproducibilityExecutionCount)}회`, o.reproducibilityPassed && o.differingRuns === 0 ? '모든 실행 결과 지문 일치' : '불일치 있음'),
    ovItem('시드 분리', '개발 · 선정 · 평가', '파라미터는 선정용 시나리오에서만 고름'),
  );

  const wins = hl.winsVs;
  const hero = h(
    'div',
    { class: 'card kpi-hero' },
    h(
      'div',
      { class: 'kpi-hero-main' },
      h('p', { class: 'kpi-label' }, '적응형 에이전트 평균 운영이익'),
      h('p', { class: 'kpi-hero-value num' }, formatManWon(hl.agentMeanProfit)),
      h('p', { class: 'kpi-sub num' }, `${formatWon(hl.agentMeanProfit)} · 평가용 시나리오 ${o.seedCount}개 평균 (${o.durationDays}일 운영)`),
    ),
    h(
      'dl',
      { class: 'kpi-hero-facts' },
      h('div', null, h('dt', null, '이동평균 발주 대비'), h('dd', { class: 'num judge-better' }, formatSignedPercent(hl.improvementVsMovingAverage)), h('dd', { class: 'fact-sub' }, '평균 운영이익 기준')),
      h('div', null, h('dt', null, '가장 강한 기존 전략(고정 발주) 대비'), h('dd', { class: 'num judge-better' }, formatSignedPercent(hl.improvementVsFixedOrder)), h('dd', { class: 'fact-sub' }, '평균 운영이익 기준')),
      h(
        'div',
        { class: 'fact-wide' },
        h('dt', null, '같은 시나리오에서 이긴 횟수'),
        h('dd', { class: 'num' }, `${wins.fixedOrder.wins} · ${wins.targetStock.wins} · ${wins.movingAverage.wins}`),
        h('dd', { class: 'fact-sub' }, `고정 발주 · 목표 재고 보충 · 이동평균 발주를 상대로 각각 ${o.seedCount}개 시나리오 중`),
      ),
    ),
  );
  const headline = h(
    'div',
    { class: 'kpi-grid kpi-grid-4' },
    kpiCard({ label: '평가 규모', value: `${o.seedCount}개 × ${o.durationDays}일`, detail: '평가 전용 시나리오, 시나리오마다 같은 조건에서 모든 전략 운영' }),
    kpiCard({ label: '합산 폐기율 (낮을수록 좋음)', value: formatPercent(hl.wasteRate, 2), detail: '에이전트, 100개 시나리오 수량 합계 기준' }),
    kpiCard({ label: '정가 수요 충족률 (높을수록 좋음)', value: formatPercent(hl.fillRate, 2), detail: '에이전트, 100개 시나리오 수량 합계 기준' }),
    kpiCard({ label: '예측 오차(MAE) 변화', value: formatMaeChange(hl.maeImprovement), detail: `초기 7일 ${formatDecimal(hl.earlyMae, 3)}개 → 후기 30일 ${formatDecimal(hl.lateMae, 3)}개`, judge: hl.maeImprovement > 0 ? 'better' : 'worse' }),
  );

  const criteriaTable = table({
    caption: '평가 기준 AC1~AC5 판정',
    columns: [
      { label: '기준', cell: (r) => h('span', { class: 'stack' }, h('strong', null, r.id), h('span', { class: 'muted small' }, r.title)) },
      { label: '목표', cell: (r) => r.target, className: 'wrap' },
      {
        label: '실제 성과',
        cell: (r) => h('dl', { class: 'kv compact' }, r.actual.map((a) => h('div', null, h('dt', null, a.label), h('dd', { class: 'num' }, actualValue(a))))),
        className: 'wrap',
      },
      { label: '판정', cell: (r) => statusBadge(r.status) },
    ],
    rows: crit,
    className: 'criteria-table',
    cellLabels: true,
  });

  const mainConds = conds.filter((c) => c.role === 'main');
  const profitChart = chartCard({
    title: '조건별 평균 운영이익 (주요 6개 조건)',
    subtitle: '평가용 시나리오 100개 평균',
    maxWidth: 760,
    build: (width) =>
      layoutBarChart({
        items: mainConds.map((c) => ({ key: c.seriesKey, label: shortCond(c.key), value: c.mean, valueLabel: formatWonShort(c.mean) })),
        ariaLabel: '공식 평가 조건별 평균 운영이익',
        width,
        labelWidth: width < 440 ? 118 : 150,
        valueWidth: 76,
      }),
  });

  const condTable = table({
    caption: '조건별 성과 (100개 시나리오)',
    columns: [
      { label: '조건', cell: (r) => h('span', { class: 'stack' }, strategyName(r.seriesKey, r.label), h('span', { class: 'muted small' }, r.role === 'main' ? '주요 조건' : '추가 비교 (기본 파라미터)')) },
      { label: '평균 운영이익', num: true, cell: (r) => formatWon(r.mean) },
      { label: '표준편차', num: true, cell: (r) => formatWon(r.sd) },
      { label: '최소 ~ 최대', num: true, cell: (r) => `${formatWonShort(r.min)} ~ ${formatWonShort(r.max)}` },
      { label: '중앙값', num: true, cell: (r) => formatWon(r.median) },
      { label: '평균 매출', num: true, cell: (r) => formatWon(r.revenue) },
      { label: '평균 매입비', num: true, cell: (r) => formatWon(r.purchaseCost) },
      { label: '폐기율', num: true, cell: (r) => formatPercent(r.wasteRate, 2) },
      { label: '정가 수요 충족률', num: true, cell: (r) => formatPercent(r.fillRate, 2) },
      { label: '단체 충족률', num: true, cell: (r) => formatPercent(r.groupFillRate, 0) },
      { label: '평균 품절 상품·일', num: true, cell: (r) => formatDecimal(r.stockoutDays, 2) },
      { label: '평균 종료 재고', num: true, cell: (r) => formatDecimal(r.endingStock, 2) },
      { label: '초기 MAE', num: true, cell: (r) => formatDecimal(r.earlyMae) },
      { label: '후기 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
    ],
    rows: conds,
    rowClass: (r) => (r.key === 'adaptiveAgent-selected' ? 'row-highlight' : r.role === 'supplementary' ? 'row-muted' : null),
  });

  const cmpChart = chartCard({
    title: '같은 시나리오 대응 비교: 평균 운영이익 차이와 95% 부트스트랩 구간',
    subtitle: '점 = 100개 시나리오의 평균 차이, 선 = 95% 구간. 0보다 오른쪽이면 앞쪽 조건이 유리',
    maxWidth: 900,
    build: (width) =>
      layoutIntervalChart({
        rows: cmps.map((c) => ({ key: c.seriesKey, label: c.label, estimate: c.difference, lower: c.lower, upper: c.upper, valueLabel: `${formatSignedWon(c.difference)}` })),
        ariaLabel: '대응 비교 평균 차이와 부트스트랩 구간',
        tickLabel: formatWonShort,
        width,
      }),
    note: '부트스트랩 구간은 시뮬레이션 모형 안에서 시나리오가 달라질 때의 변동만 반영합니다. 수요 모형 자체의 오차나 실제 카페와의 차이는 반영하지 않으며, 실제 카페의 미래 성과를 보장하지 않습니다.',
  });
  const cmpTable = table({
    caption: '대응 비교 상세',
    columns: [
      { label: '비교 (A − B)', cell: (r) => r.label },
      { label: '평균 차이', num: true, cell: (r) => formatSignedWon(r.difference) },
      { label: '평균 기준 개선율', num: true, cell: (r) => formatSignedPercent(r.improvement) },
      { label: '승 / 무 / 패', num: true, cell: (r) => `${r.wins} / ${r.ties} / ${r.losses}` },
      { label: '시드별 개선율 최소 · 중앙 · 최대', num: true, cell: (r) => `${formatSignedPercent(r.seedImprovementMin)} · ${formatSignedPercent(r.seedImprovementMedian)} · ${formatSignedPercent(r.seedImprovementMax)}` },
      { label: '95% 구간', num: true, cell: (r) => `[${formatSignedWon(r.lower)}, ${formatSignedWon(r.upper)}]` },
      { label: '폐기율 차이', num: true, cell: (r) => formatPointDiff(r.wasteRateDifference) },
      { label: '충족률 차이', num: true, cell: (r) => formatPointDiff(r.fillRateDifference) },
    ],
    rows: cmps,
  });

  const svdTable = table({
    caption: '선정 파라미터 − 기본 파라미터 (같은 시나리오)',
    columns: [
      { label: '전략', cell: (r) => strategyName(r.key, r.label) },
      { label: '선정 평균', num: true, cell: (r) => formatWon(r.selectedMean) },
      { label: '기본 평균', num: true, cell: (r) => formatWon(r.defaultMean) },
      { label: '평균 차이', num: true, cell: (r) => formatSignedWon(r.difference) },
      { label: '개선율', num: true, cell: (r) => formatSignedPercent(r.improvement) },
      { label: '승 / 무 / 패', num: true, cell: (r) => `${r.wins} / ${r.ties} / ${r.losses}` },
      { label: '95% 구간', num: true, cell: (r) => `[${formatSignedWon(r.lower)}, ${formatSignedWon(r.upper)}]` },
      { label: '폐기율 차이', num: true, cell: (r) => formatPointDiff(r.wasteRateDifference) },
      { label: '충족률 차이', num: true, cell: (r) => formatPointDiff(r.fillRateDifference) },
    ],
    rows: svd,
  });

  const maeTable = table({
    caption: '선정 에이전트 상품별 예측 오차',
    columns: [
      { label: '상품', cell: (r) => r.name },
      { label: '초기 7일 MAE', num: true, cell: (r) => formatDecimal(r.earlyMae) },
      { label: '후기 30일 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
      { label: '감소율', num: true, cell: (r) => formatSignedPercent(r.improvement) },
      { label: '악화 여부', cell: (r) => (r.worsened ? '악화' : '감소') },
    ],
    rows: maeRows,
  });

  const productTable = table({
    caption: '상품별 성과 (주요 4조건): 평균 운영이익 / 폐기율 / 정가 수요 충족률',
    columns: [
      { label: '상품', cell: (r) => r.name },
      ...['fixedOrder-selected', 'targetStock-selected', 'movingAverage-selected', 'adaptiveAgent-selected'].map((k, i) => ({
        label: shortCond(k),
        num: true,
        cell: (r) =>
          h(
            'span',
            { class: 'stack' },
            h('span', null, formatWon(r.byCondition[i].profitMean)),
            h('span', { class: 'muted small' }, `폐기 ${formatPercent(r.byCondition[i].wasteRate)} · 충족 ${formatPercent(r.byCondition[i].fillRate)}`),
          ),
      })),
    ],
    rows: prodRows,
  });

  const soTable = h(
    'div',
    null,
    table({
      caption: '품절 보정 켬 − 끔 (같은 선정 파라미터)',
      columns: [
        { label: '항목', cell: (r) => r.label },
        { label: '값', num: true, cell: (r) => r.value },
      ],
      rows: [
        { label: '평균 운영이익 차이', value: formatSignedWon(so.meanProfitDifference) },
        { label: '개선율', value: formatSignedPercent(so.improvementOfMeanProfit) },
        { label: '승 / 무 / 패', value: `${so.wins} / ${so.ties} / ${so.losses}` },
        { label: '95% 구간', value: `[${formatSignedWon(so.bootstrap.lower)}, ${formatSignedWon(so.bootstrap.upper)}]` },
        { label: '폐기율 차이', value: formatPointDiff(so.wasteRateDifference) },
        { label: '정가 수요 충족률 차이', value: formatPointDiff(so.fillRateDifference) },
        { label: '평균 품절 상품·일 차이', value: formatSignedDecimal(so.meanStockoutDaysDifference, 2) },
        { label: '초기 MAE 차이', value: formatSignedDecimal(so.earlyMaeDifference) },
        { label: '후기 MAE 차이', value: formatSignedDecimal(so.lateMaeDifference) },
      ],
    }),
    h('p', { class: 'note' }, `켬이 이기지 못한 시나리오: ${stockoutLoss.length ? stockoutLoss.map((x) => `${x.seed} (${formatSignedWon(x.difference)})`).join(', ') : '없음'}. 나빠진 항목: ${so.worsened.join(', ') || '없음'}.`),
  );

  const ac4Box = h(
    'div',
    null,
    h(
      'div',
      { class: 'kpi-grid kpi-grid-4' },
      kpiCard({ label: '할인 켠 에이전트 평균 운영이익', value: formatWon(hl.discountMeanProfit), detail: `폐기율 ${formatPercent(hl.discountWasteRate, 4)} (할인 끔 ${formatPercent(hl.wasteRate, 4)})` }),
      kpiCard({ label: '운영이익 증가 합', value: formatWon(ac4.totals.profitIncrease), detail: `할인 매출 합 ${formatWon(ac4.totals.discountRevenue)}` }),
      kpiCard({ label: '폐기 감소', value: formatCount(ac4.totals.disposedReduction), detail: `할인 판매 ${formatCount(ac4.totals.discountSold)}` }),
      kpiCard({ label: '만료 예정 재고 중 할인 판매', value: formatPercent(ac4.totals.discountSold / ac4.totals.expiringOn), detail: `${formatCount(ac4.totals.discountSold)} / ${formatCount(ac4.totals.expiringOn)}` }),
      kpiCard({ label: '발주·정가 판매 변화', value: `${ac4.ordersIdentical.mismatches} · ${ac4.fullPriceSalesIdentical.mismatches}건`, detail: `발주 ${formatNumber(ac4.ordersIdentical.comparedSlots)}건 · 정가 판매 ${formatNumber(ac4.fullPriceSalesIdentical.comparedProductDays)} 상품·일 비교` }),
    ),
    table({
      caption: '상품별 마감 할인 효과와 할인율 선택 횟수 (100개 시나리오 합)',
      columns: [
        { label: '상품', cell: (r) => r.name },
        { label: '이익 증가', num: true, cell: (r) => formatSignedWon(r.profitIncrease) },
        { label: '할인 판매', num: true, cell: (r) => formatCount(r.discountSold) },
        { label: '폐기 감소', num: true, cell: (r) => formatCount(r.disposedReduction) },
        { label: '폐기율 끔 → 켬', num: true, cell: (r) => `${formatPercent(r.wasteRateOff)} → ${formatPercent(r.wasteRateOn)}` },
        ...[10, 20, 30, 40, 50].map((rate) => ({ label: `${rate}% 선택`, num: true, cell: (r) => formatNumber(r.rateCountsWhenExpiring[rate]) })),
      ],
      rows: PRODUCTS.map((p) => ({ name: p.name, ...ac4.byProduct[p.id] })),
    }),
    h(
      'p',
      { class: 'note' },
      '할인율 선택 횟수는 만료 예정 재고가 있던 상품·일만 셉니다(보조 재실행 결과, 공식 요약과 같음을 확인). 이 결과는 할인 고객이 정가 고객과 별개이고 정가 수요를 빼앗지 않으며 추가 할인 운영비가 없다는 모형 가정을 따릅니다.',
    ),
  );

  const sensTable = table({
    caption: '참고 판매량 민감도 (선정 파라미터 고정, 할인 끔, 같은 100개 시나리오)',
    columns: [
      { label: '참고 판매량', cell: (r) => h('span', { class: 'stack' }, h('strong', null, `${r.percent}%`), h('span', { class: 'muted small' }, PRODUCTS.map((p) => r.referenceSales[p.id]).join('·'))) },
      ...['fixedOrder', 'targetStock', 'movingAverage', 'adaptiveAgent'].map((k) => ({
        label: STRATEGY_NAMES[k],
        num: true,
        cell: (r) =>
          h(
            'span',
            { class: 'stack' },
            h('span', null, formatWon(r.strategies[k].profit.mean)),
            h('span', { class: 'muted small' }, `폐기 ${formatPercent(r.strategies[k].ratios.wasteRate)} · 충족 ${formatPercent(r.strategies[k].ratios.fillRate)}`),
          ),
      })),
      { label: '에이전트 − 이동평균', num: true, cell: (r) => `${formatSignedWon(r.agentVs.movingAverage.meanProfitDifference)} (${formatSignedPercent(r.agentVs.movingAverage.improvementOfMeanProfit)})` },
      { label: '에이전트 승 (고정·목표·이동)', num: true, cell: (r) => `${r.agentVs.fixedOrder.wins} · ${r.agentVs.targetStock.wins} · ${r.agentVs.movingAverage.wins}` },
    ],
    rows: sens,
  });

  const adverseList = h(
    'ul',
    { class: 'finding-list' },
    adverse.map((a) =>
      h('li', null, `${a.productName} ${METRIC_LABEL[a.metric]}: 에이전트 ${a.metric === 'profit' ? formatWon(a.agent) : formatPercent(a.agent)} vs ${CONDITION_LABELS[a.baselineKey]} ${a.metric === 'profit' ? formatWon(a.baseline) : formatPercent(a.baseline)}`),
    ),
  );

  const agentSvd = svd.find((r) => r.key === 'adaptiveAgent');
  const fillWorse = [...new Set(adverse.filter((a) => a.metric === 'fillRate').map((a) => a.productName))];
  const wasteWorse = [...new Set(adverse.filter((a) => a.metric === 'wasteRate').map((a) => a.productName))];
  const limitations = h(
    'ul',
    { class: 'finding-list' },
    h('li', null, `정가 수요 충족률이 일부 기존 전략보다 낮은 상품: ${fillWorse.join(', ') || '없음'} (위 목록 참고).`),
    h('li', null, `폐기율이 일부 기존 전략보다 높은 상품: ${wasteWorse.join(', ') || '없음'} (위 목록 참고).`),
    h('li', null, `품절 보정을 켜면 평균 운영이익은 ${formatSignedWon(so.meanProfitDifference)} 늘지만 폐기율도 ${formatPointDiff(so.wasteRateDifference)} 높아집니다(충족률은 ${formatPointDiff(so.fillRateDifference)}).`),
    h('li', null, `후기 MAE가 초기 MAE보다 높은 평가 시나리오: ${worseSeeds.length ? worseSeeds.map((x) => `${x.seed} (${formatDecimal(x.earlyMae)} → ${formatDecimal(x.lateMae)})`).join(', ') : '없음'}. AC3 판정은 100개 시나리오 합산 MAE로 합니다.`),
    h('li', null, `에이전트 자체의 파라미터 선정 효과는 ${formatSignedPercent(agentSvd.improvement)}(${agentSvd.wins}승 ${agentSvd.ties}무 ${agentSvd.losses}패)로 작습니다. 에이전트의 성과 대부분은 파라미터 조정이 아니라 학습·의사결정 구조에서 나옵니다.`),
    h('li', null, '실제 카페 데이터가 아닌 가상 수요 모형(요일·날씨·시험 기간 배율과 무작위 변동)으로 만든 결과입니다.'),
    h('li', null, `날씨 예보는 공개 범위(결정일부터 ${env.forecastHorizonDays}일 뒤까지) 안에서 실제 날씨와 일치한다고 가정했습니다(예보 오차 없음). 실제 예보가 틀리면 성과가 달라질 수 있습니다.`),
    h('li', null, '에이전트의 학습 모형(요일·날씨·시험 기간 효과)은 시뮬레이터 수요 모형과 구조가 비슷해 이 환경에서 유리할 수 있습니다. 실제 수요 패턴이 다르면 이점이 줄 수 있습니다.'),
    h('li', null, '이동평균 발주의 선정 기간 14일은 탐색 범위의 최댓값(경계)입니다. 범위 밖에 더 나은 값이 있을 수 있습니다.'),
    h('li', null, '마감 할인 효과는 할인 고객이 정가 고객과 별개이고, 정가 수요 잠식과 추가 할인 운영비가 없다는 가정에 따릅니다.'),
    h('li', null, '운영이익은 매출 − 상품 매입비로 계산한 모형 내부 지표이며 임대료·인건비 등을 넣은 실제 순이익이 아닙니다.'),
  );

  const hashes = h(
    'dl',
    { class: 'kv hashes' },
    h('div', null, h('dt', null, '파라미터 선정 resultSha256'), h('dd', { class: 'mono' }, o.hashes.selection)),
    h('div', null, h('dt', null, '공식 평가 resultSha256'), h('dd', { class: 'mono' }, o.hashes.evaluation)),
    h('div', null, h('dt', null, '민감도 분석 resultSha256'), h('dd', { class: 'mono' }, o.hashes.sensitivity)),
    h('div', null, h('dt', null, '마감 할인 세부 resultSha256'), h('dd', { class: 'mono' }, o.hashes.closingDiscountDetail)),
    h('div', null, h('dt', null, '공식 평가 기준 커밋'), h('dd', { class: 'mono' }, o.baseCommit)),
  );

  // 상세 분석 구획: 접이식(<details>)으로 두고, 목차 버튼으로 열고 이동한다. 주소(#)는 바꾸지 않는다(#official 탭 주소와 충돌 방지).
  const sections = [
    ['off-strategies', '전략별 성과', true, '비율(폐기율·충족률)은 100개 시나리오의 수량 합계로 계산한 합산 비율입니다.', [h('div', { class: 'chart-grid single' }, profitChart), condTable]],
    ['off-paired', '같은 시나리오 대응 비교', false, null, [h('div', { class: 'chart-grid single' }, cmpChart), cmpTable]],
    [
      'off-learning',
      '수요 학습 (예측 오차)',
      false,
      '선정 에이전트가 기록한 다음 날 정가 총수요 예측의 오차(MAE)입니다. 초기 = 처음 7일, 후기 = 마지막 30일.',
      [maeTable, h('p', { class: 'note' }, `후기 MAE가 초기보다 높은 평가 시나리오: ${worseSeeds.length ? worseSeeds.map((x) => `${x.seed} (${formatDecimal(x.earlyMae)} → ${formatDecimal(x.lateMae)})`).join(', ') : '없음'}. AC3 판정은 100개 시나리오 합산 MAE로 합니다.`)],
    ],
    ['off-products', '상품별 성과', false, null, [productTable]],
    ['off-stockout', '품절 보정 켬/끔', false, '품절 보정을 끈 에이전트는 선정 파라미터에서 품절 보정만 끈 것이며 따로 최적화하지 않았습니다.', [soTable]],
    ['off-discount', '마감 할인 켬/끔 (AC4)', false, '발주 성능 비교와 분리한 별도 비교입니다.', [ac4Box]],
    ['off-params', '파라미터 선정 효과', false, '선정 파라미터와 기본 파라미터를 같은 시나리오에서 비교했습니다. 공식 결과 파일에는 없는 보조 계산입니다(시나리오별 운영이익 차이에 같은 부트스트랩 방법 적용).', [svdTable]],
    ['off-sensitivity', '참고 판매량 민감도 (보조 분석, 공식 판정 미반영)', false, '개업 전 참고 판매량만 80% · 100% · 120%로 바꿨습니다(파라미터 재선정 없음).', [sensTable]],
    [
      'off-limits',
      '불리한 결과와 모델의 한계',
      true,
      '좋은 결과만 보여 주지 않도록, 에이전트가 기존 전략보다 불리한 지표와 해석상 한계를 함께 적습니다.',
      [h('h4', { class: 'sub-title' }, '에이전트가 기존 전략(선정)보다 불리한 상품 지표'), adverseList, h('h4', { class: 'sub-title' }, '상충관계와 한계'), limitations],
    ],
    [
      'off-verify',
      '검증 정보 및 결과 해시',
      false,
      '이 화면의 값은 확정된 결과 파일에서 옮긴 것이며, 브라우저에서 다시 계산하지 않습니다.',
      [overview, hashes, h('p', { class: 'note' }, '원본 결과 파일 전체는 저장소에 넣지 않고, 화면에 필요한 값만 추출해 src/ui/officialData.js에 두었습니다.')],
    ],
  ];
  const detailEls = sections.map(([id, title, open, intro, body]) =>
    h(
      'details',
      { class: 'section-details', id, open },
      h('summary', null, h('h3', { class: 'section-summary-title' }, title)),
      h('div', { class: 'section-details-body' }, intro ? h('p', { class: 'block-intro' }, intro) : null, body),
    ),
  );
  const toc = h(
    'nav',
    { class: 'toc', 'aria-label': '공식 평가 상세 분석 목차' },
    h('p', { class: 'toc-title' }, '상세 분석 바로가기'),
    h(
      'ul',
      null,
      h('li', null, h('button', { type: 'button', class: 'toc-link', onclick: () => goTo(criteriaBlock) }, '평가 기준 AC1~AC5')),
      sections.map(([id, title], i) => h('li', null, h('button', { type: 'button', class: 'toc-link', onclick: () => goTo(detailEls[i]) }, title))),
    ),
    h(
      'div',
      { class: 'toc-actions' },
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => detailEls.forEach((d) => (d.open = true)) }, '모두 펼치기'),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => detailEls.forEach((d) => (d.open = false)) }, '모두 접기'),
    ),
  );
  function goTo(el) {
    if (el.tagName === 'DETAILS') el.open = true;
    el.scrollIntoView({ block: 'start' });
    const focusTarget = el.tagName === 'DETAILS' ? el.querySelector('summary') : el.querySelector('h3');
    focusTarget?.focus({ preventScroll: true });
  }

  const criteriaBlock = h(
    'section',
    { class: 'block', id: 'off-criteria' },
    h('h3', { class: 'block-title', tabindex: '-1' }, '평가 기준 판정 (AC1 ~ AC5)'),
    h('p', { class: 'block-intro' }, '제안서에 정한 목표와 실제 성과입니다. 기준이나 데이터를 바꾸지 않고 자동 판정했습니다.'),
    criteriaTable,
  );

  replaceChildren(
    root,
    header,
    callout(
      'info',
      h('strong', null, '공식 평가와 단일 시뮬레이션의 차이: '),
      '이 화면은 승인된 파라미터로 평가 전용 시나리오 100개를 운영한 확정 결과입니다. 「시뮬레이션」 화면에서 직접 실행하는 결과(시나리오 하나, demo- 시드)와 섞지 않습니다.',
    ),
    h('section', { class: 'block official-top', 'aria-label': '핵심 성과' }, h('div', { class: 'summary-top' }, hero, headline)),
    h(
      'div',
      { class: 'official-grid' },
      criteriaBlock,
      h(
        'aside',
        { class: 'official-side' },
        h(
          'div',
          { class: 'card limits-card' },
          h('h3', { class: 'card-title' }, '먼저 알아 둘 한계'),
          h(
            'ul',
            { class: 'plain-list small' },
            h('li', null, '실제 카페 데이터가 아닌 가상 수요 모형의 결과입니다. 날씨 예보는 정확하다고 가정했습니다.'),
            h('li', null, `일부 상품에서는 충족률(${fillWorse.join(', ') || '없음'})이나 폐기율(${wasteWorse.join(', ') || '없음'})이 기존 전략보다 불리합니다.`),
            h('li', null, '부트스트랩 구간은 모형 안의 시나리오 변동만 반영하며 실제 카페의 미래 성과를 보장하지 않습니다.'),
          ),
          h('button', { type: 'button', class: 'btn btn-small', onclick: () => goTo(detailEls[detailEls.length - 2]) }, '불리한 결과와 한계 전체 보기'),
        ),
        toc,
      ),
    ),
    h('div', { class: 'official-details' }, detailEls),
  );
}

function ovItem(label, value, sub) {
  return h('div', { class: 'ov-item' }, h('p', { class: 'ov-label' }, label), h('p', { class: 'ov-value num' }, value), h('p', { class: 'ov-sub' }, sub));
}

function shortCond(key) {
  const map = {
    'fixedOrder-selected': '고정 발주',
    'targetStock-selected': '목표 재고',
    'movingAverage-selected': '이동평균',
    'adaptiveAgent-selected': '에이전트',
    'adaptiveAgent-selected-no-stockout-correction': '에이전트·보정 끔',
    'adaptiveAgent-selected-closing-discount': '에이전트+할인',
  };
  return map[key] ?? CONDITION_LABELS[key] ?? key;
}
