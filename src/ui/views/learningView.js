/**
 * 수요 학습 화면 (브라우저 전용): 상품별 일별 예측 수요와 실제 수요(평가용) 비교, 예측 오차 변화, 학습 기록 요약
 *
 * 세 값을 구분한다.
 *   - 예측 수요: 전략이 발주 결정 당시 기록한 다음 날 정가 총수요 예측
 *   - 실제 수요: 시뮬레이션이 끝난 뒤 평가 목적으로만 확인하는 값(운영 중에는 아무 전략도 모름)
 *   - 관측 판매량: 운영 중 전략이 확인할 수 있었던 정가 판매량(단체 납품 + 매장 판매)
 */
import { h, replaceChildren } from '../dom.js';
import { PRODUCTS } from '../../config/products.js';
import { OPENING_REFERENCE_SALES } from '../../config/operations.js';
import { forecastSeries, learningConditions, learningMethodNote, learningSummary, productRows } from '../viewModel.js';
import { layoutLineChart } from '../charts.js';
import { formatCount, formatDay, formatDecimal, formatMaeChange, formatNumber, formatSignedPercent } from '../format.js';
import { callout, chartCard, section, strategyName, table } from './common.js';

/** @param {{ strategyKey?: string, productId?: string }} [prefs] */
export function createLearningView(prefs = {}) {
  const st = { run: null, strategyKey: prefs.strategyKey ?? 'adaptiveAgent', productId: prefs.productId ?? 'sandwich' };

  function setRun(run) {
    st.run = run;
    if (!learningConditions(run).conds.some((c) => c.key === st.strategyKey)) st.strategyKey = 'adaptiveAgent';
  }

  function render(panel) {
    const { conds, discountCond, sameForecasts } = learningConditions(st.run);
    const cond = conds.find((c) => c.key === st.strategyKey) ?? conds.find((c) => c.key === 'adaptiveAgent');
    st.strategyKey = cond.key;
    const product = PRODUCTS.find((p) => p.id === st.productId);
    const series = forecastSeries(cond, product.id);
    const rows = productRows(cond);
    const learning = learningSummary(cond);
    const methodNote = learningMethodNote(cond);
    const stratChooser = h(
      'div',
      { class: 'chip-group', role: 'radiogroup', 'aria-label': '예측을 볼 전략' },
      conds.map((c) =>
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            class: 'chip',
            'aria-checked': c.key === st.strategyKey ? 'true' : 'false',
            onclick: () => {
              st.strategyKey = c.key;
              render(panel);
            },
          },
          strategyName(c.key, c.label),
        ),
      ),
    );
    const productSelect = h(
      'select',
      { id: 'learning-product', 'aria-label': '상품 선택' },
      PRODUCTS.map((p) => h('option', { value: p.id, selected: p.id === st.productId }, p.name)),
    );
    productSelect.addEventListener('change', () => {
      st.productId = productSelect.value;
      render(panel);
    });
    const stockoutDays = series.filter((p) => p.stockout).map((p) => p.day);
    const unmetStockout = series.filter((p) => p.stockout && p.actual > p.fullPriceSold).length;
    const row = rows.find((r) => r.id === product.id);
    const lastDay = st.run.durationDays - 1;
    const chart = chartCard({
      title: `${product.name}: 예측 수요와 실제 수요 (${cond.label})`,
      subtitle: `가로축: 판매일(0일차 ~ ${lastDay}일차). 개업 전 참고 판매량 ${OPENING_REFERENCE_SALES[product.id]}개에서 출발`,
      legendItems: [
        { key: 'forecast', label: '예측 수요 (발주 결정 당시 기록)' },
        { key: 'actual', label: '실제 수요 (종료 후 평가용)' },
        { key: 'sold', label: '관측 판매량 (운영 중 확인 가능)' },
        { marker: 'marker-stockout', label: `품절 관측일 (${stockoutDays.length}일)` },
      ],
      legendLine: true,
      build: (width) =>
        layoutLineChart({
          series: [
            { key: 'forecast', label: '예측 수요', points: series.map((p) => ({ x: p.day, y: p.forecast })) },
            { key: 'actual', label: '실제 수요 (평가용)', points: series.map((p) => ({ x: p.day, y: p.actual })) },
            { key: 'sold', label: '관측 판매량', points: series.map((p) => ({ x: p.day, y: p.fullPriceSold })) },
          ],
          markers: stockoutDays.map((d) => ({ x: d, label: '품절' })),
          ariaLabel: `${product.name} 일별 예측 수요, 실제 수요, 관측 판매량 비교 (품절 관측일 ${stockoutDays.length}일)`,
          xLabel: (x) => `${x}일`,
          yLabel: (y) => formatNumber(y),
          yMinZero: true,
          width,
          height: width < 520 ? 230 : 270,
        }),
      note:
        `가로축 아래의 붉은 짧은 눈금은 품절 관측일입니다. 품절 관측은 정가 판매를 마쳤을 때 남은 재고가 0개였다는 뜻으로, 그날 실제 수요를 다 채우지 못했는지와는 다릅니다` +
        `(이 상품의 품절 관측일 ${stockoutDays.length}일 중 실제 수요가 판매량보다 많았던 날 ${unmetStockout}일, 평가용). ` +
        '품절된 날의 판매량은 실제 수요보다 작거나 같습니다. 선택한 전략이 품절된 날의 판매량을 어떻게 쓰는지는 위 "판매 기록을 쓰는 방식"에 있습니다.',
    });
    const maeJudge = row.maeImprovement === null ? 'none' : row.maeImprovement > 0 ? 'better' : row.maeImprovement < 0 ? 'worse' : 'same';
    const maeBox = h(
      'div',
      { class: 'mae-strip', role: 'group', 'aria-label': `${product.name} 예측 오차 변화` },
      h('div', null, h('p', { class: 'mae-label' }, '초기 7일 MAE'), h('p', { class: 'mae-value num' }, `${formatDecimal(row.earlyMae)}개`)),
      h('span', { class: 'mae-arrow', 'aria-hidden': 'true' }, '→'),
      h('div', null, h('p', { class: 'mae-label' }, '후기 30일 MAE'), h('p', { class: 'mae-value num' }, `${formatDecimal(row.lateMae)}개`)),
      h('div', { class: `mae-change judge-${maeJudge}` }, h('p', { class: 'mae-label' }, '오차 변화'), h('p', { class: 'mae-value num' }, formatMaeChange(row.maeImprovement))),
    );
    replaceChildren(
      panel,
      section(
        '수요 학습과 예측 오차',
        '각 전략이 발주할 때 기록한 "다음 날 정가 총수요 예측"을, 운영이 끝난 뒤 실제 수요와 비교합니다. 실제 수요는 평가용이며 발주 당시에는 아무 전략도 알 수 없었습니다.',
        stratChooser,
        h('p', { class: 'note method-note', 'data-kind': methodNote.kind }, h('strong', null, '판매 기록을 쓰는 방식 — '), methodNote.text),
        discountCond && sameForecasts === true
          ? h(
              'p',
              { class: 'note' },
              `「${discountCond.label}」은 따로 표시하지 않습니다. 이 실행의 모든 발주 결정에서 예측값이 할인을 끈 에이전트와 같은 것을 확인했습니다 ` +
                '(마감 할인은 정가 판매가 끝난 뒤에만 적용되고 에이전트는 할인 판매를 학습하지 않음).',
            )
          : null,
        discountCond && sameForecasts === false
          ? callout('warn', `「${discountCond.label}」의 예측값이 할인을 끈 에이전트와 다른 결정이 있습니다. 두 조건을 따로 표시합니다.`)
          : null,
        h('div', { class: 'inline-field' }, h('label', { for: 'learning-product' }, '상품'), productSelect),
        maeBox,
        st.run.durationDays <= 30 ? callout('warn', '30일 운영에서는 후기 30일이 운영 기간 전체라 초기 7일(0~6일차)을 포함합니다. 두 구간이 겹치므로 오차 변화는 참고용입니다.') : null,
        chart,
      ),
      section(
        '상품별 예측 오차 (MAE)',
        `MAE = |예측 − 실제 정가 총수요|의 평균(개). 예측이 실제 수요와 평균적으로 몇 개 차이 났는지를 뜻하며 작을수록 정확합니다. 초기 = 0~6일차, 후기 = 마지막 30일.${
          cond.forecast.overlapping ? ' 30일 운영에서는 후기 30일이 운영 기간 전체라 초기 7일을 포함하므로, 두 구간의 비교가 겹칩니다.' : ''
        }`,
        table({
          caption: `${cond.label} 상품별 MAE`,
          columns: [
            { label: '상품', cell: (r) => r.name },
            { label: '초기 7일 MAE', num: true, cell: (r) => formatDecimal(r.earlyMae) },
            { label: '후기 30일 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
            { label: '오차 변화', num: true, cell: (r) => formatMaeChange(r.maeImprovement) },
            { label: '감소율 (부호)', num: true, cell: (r) => formatSignedPercent(r.maeImprovement) },
            { label: '품절 관측 일수', num: true, cell: (r) => formatNumber(r.stockoutDays) },
          ],
          rows,
        }),
      ),
      learning
        ? section(
            '에이전트 학습 기록 요약',
            `마지막 발주 결정(${formatDay(learning[0].decisionDay)}) 시점까지 판매 기록을 어떻게 학습했는지 상품별로 셉니다.`,
            table({
              caption: '학습 기록 요약',
              columns: [
                { label: '상품', cell: (r) => r.name },
                { label: '판매량 = 수요로 학습', num: true, cell: (r) => formatCount(r.observed, '일') },
                { label: '품절 → 보정 후 학습', num: true, cell: (r) => formatCount(r.corrected, '일') },
                { label: '품절 → 보정 없이 학습', num: true, cell: (r) => formatCount(r.censored - r.corrected, '일') },
                { label: '매장 판매 0개·품절 → 학습 제외', num: true, cell: (r) => formatCount(r.noStock, '일') },
              ],
              rows: learning,
            }),
          )
        : section('기존 전략의 예측', '고정 발주와 목표 재고 보충은 개업 전 참고 판매량을, 이동평균은 최근 판매량 평균을 예측값으로 기록합니다. 학습 기록은 적응형 에이전트에만 있습니다.'),
    );
  }

  return { setRun, render, getPreferences: () => ({ strategyKey: st.strategyKey, productId: st.productId }) };
}
