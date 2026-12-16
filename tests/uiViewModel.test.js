/**
 * 웹 UI 화면 데이터 테스트: 누적 이익, 개업 전·마지막 날 처리, MAE 집계, 할인 차이, null과 0 구분, 표시 형식, 차트 명세
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { UI_DEFAULT_SETTINGS, runUiSimulation } from '../src/ui/simulationRunner.js';
import {
  PRE_OPENING,
  buildDashboard,
  conditionSummary,
  cumulativeProfitSeries,
  dayRange,
  dayView,
  decisionView,
  discountDayView,
  discountEffect,
  forecastSeries,
  improvement,
  learningSummary,
  productRows,
  ratioDifference,
} from '../src/ui/viewModel.js';
import {
  MISSING,
  formatCount,
  formatDay,
  formatDecimal,
  formatPercent,
  formatPointDiff,
  formatSignedPercent,
  formatSignedWon,
  formatWon,
  formatWonShort,
} from '../src/ui/format.js';
import { layoutBarChart, layoutIntervalChart, layoutLineChart, niceTicks } from '../src/ui/charts.js';
import { PRODUCT_IDS } from '../src/config/products.js';
import { actualTotalDemand, compareForecastPeriods } from '../src/sim/forecastAccuracy.js';

const run60 = runUiSimulation({ ...UI_DEFAULT_SETTINGS, closingDiscount: true, stockoutComparison: true });
const run30 = runUiSimulation({ ...UI_DEFAULT_SETTINGS, durationDays: 30, scenario: '9' });
const byKey = (run) => Object.fromEntries(run.conditions.map((c) => [c.key, c]));
const c60 = byKey(run60);

test('개선율 계약: 기준값이 0 이하면 null (0과 구분), 같으면 0', () => {
  assert.equal(improvement(110, 100), 0.1);
  assert.equal(improvement(100, 100), 0);
  assert.equal(improvement(90, 100), -0.1);
  assert.equal(improvement(100, 0), null);
  assert.equal(improvement(100, -5), null);
  assert.equal(improvement(null, 100), null);
  assert.equal(improvement(NaN, 100), null);
  assert.equal(ratioDifference(0.2, null), null);
  assert.equal(ratioDifference(0.2, 0.2), 0);
});

test('누적 운영이익: 첫 점은 개업 전(−1일차) −개업 전 매입비, 마지막 값 = 전체 운영이익', () => {
  for (const run of [run60, run30]) {
    for (const c of run.conditions) {
      const pts = cumulativeProfitSeries(c);
      assert.equal(pts.length, run.durationDays + 1);
      assert.deepEqual({ ...pts[0] }, { day: PRE_OPENING, value: -c.result.preOpening.decision.totalPurchaseCost });
      assert.equal(pts.at(-1).value, c.result.metrics.total.operatingProfit, c.key);
      assert.deepEqual(pts.map((p) => p.day), [PRE_OPENING, ...Array.from({ length: run.durationDays }, (_, i) => i)]);
      // 일별 운영이익을 개업 전부터 더하면 누적값과 같다
      let acc = -c.result.preOpening.decision.totalPurchaseCost;
      for (let d = 0; d < run.durationDays; d++) {
        acc += dayView(c, d).finance.operatingProfit;
        assert.equal(pts[d + 1].value, acc);
      }
    }
  }
});

test('요약 행은 엔진 지표를 그대로 옮기고, 대시보드 KPI는 같은 계약으로 계산한다 (에이전트 우위를 가정하지 않음)', () => {
  const d = buildDashboard(run60);
  for (const row of d.rows) {
    const m = c60[row.key].result.metrics.total;
    assert.equal(row.operatingProfit, m.operatingProfit);
    assert.equal(row.revenue, m.revenue);
    assert.equal(row.purchaseCost, m.purchaseCost);
    assert.equal(row.wasteRate, m.wasteRate);
    assert.equal(row.fillRate, m.fillRate);
    assert.equal(row.groupFillRate, m.groupFillRate);
    assert.equal(row.stockoutDays, m.stockoutDays);
    assert.equal(row.endingStock, m.endingStock);
  }
  const rows = Object.fromEntries(d.rows.map((r) => [r.key, r]));
  assert.equal(d.kpis.improvementVsMovingAverage, (rows.adaptiveAgent.operatingProfit - rows.movingAverage.operatingProfit) / rows.movingAverage.operatingProfit);
  const base = ['fixedOrder', 'targetStock', 'movingAverage', 'adaptiveAgent'].map((k) => rows[k].operatingProfit);
  assert.equal(d.kpis.agentRank, 1 + base.filter((v) => v > rows.adaptiveAgent.operatingProfit).length);
  assert.equal(d.kpis.agentIsTop, d.kpis.agentRank === 1);
  // 할인 켠 에이전트와 품절 보정 끈 에이전트는 기본 4전략 순위에 넣지 않는다
  assert.ok(!['adaptiveAgentDiscount', 'adaptiveAgentNoCorrection'].includes(d.kpis.strongestBaselineKey));
  assert.ok(!d.kpis.leaders.includes('adaptiveAgentDiscount'));
});

test('순위 계산은 에이전트가 1위가 아닌 경우도 그대로 표시한다 (가상의 결과로 확인)', () => {
  const fake = {
    ...run30,
    conditions: run30.conditions.map((c) =>
      c.key === 'fixedOrder'
        ? { ...c, result: { ...c.result, metrics: { ...c.result.metrics, total: { ...c.result.metrics.total, operatingProfit: 10 ** 9 } } } }
        : c,
    ),
  };
  const d = buildDashboard(fake);
  assert.equal(d.kpis.agentIsTop, false);
  assert.equal(d.kpis.agentRank, 2);
  assert.deepEqual([...d.kpis.leaders], ['fixedOrder']);
  assert.equal(d.kpis.strongestBaselineKey, 'fixedOrder');
  assert.ok(d.kpis.improvementVsStrongestBaseline < 0);
});

test('MAE: 화면 값은 기존 예측 정확도 계산(초기 7일·후기 30일)과 같고, 직접 다시 계산해도 같다', () => {
  for (const c of run60.conditions) {
    const s = conditionSummary(c);
    const f = compareForecastPeriods(c.result);
    assert.equal(s.earlyMae, f.early.overall.mae);
    assert.equal(s.lateMae, f.late.overall.mae);
    assert.equal(s.maeImprovement, f.improvement.overall);
    // 예측 시계열로 직접 계산
    const errs = (from, to) => {
      let sum = 0;
      let n = 0;
      for (const id of PRODUCT_IDS) {
        for (const p of forecastSeries(c, id)) {
          if (p.day >= from && p.day <= to && p.forecast !== null) {
            sum += Math.abs(p.forecast - p.actual);
            n += 1;
          }
        }
      }
      return sum / n;
    };
    assert.ok(Math.abs(errs(0, 6) - s.earlyMae) < 1e-9, c.key);
    assert.ok(Math.abs(errs(30, 59) - s.lateMae) < 1e-9, c.key);
    const rows = productRows(c);
    for (const r of rows) assert.equal(r.lateMae, f.late.byProduct[r.id].mae);
  }
  assert.equal(buildDashboard(run30).forecastOverlapping, true); // 30일 운영: 초기 7일과 후기 30일 구간이 겹친다
  assert.equal(buildDashboard(run60).forecastOverlapping, false);
});

test('날짜 범위와 개업 전 화면: −1일차에는 판매 기록 없이 개업 전 발주만 있다', () => {
  assert.deepEqual({ ...dayRange(run60) }, { min: -1, max: 59 });
  const c = c60.adaptiveAgent;
  const pre = dayView(c, PRE_OPENING);
  assert.equal(pre.kind, 'pre-opening');
  assert.equal(pre.products, null);
  assert.equal(pre.finance.revenue, 0);
  assert.equal(pre.finance.cumulative, -c.result.preOpening.decision.totalPurchaseCost);
  const dec = decisionView(c, PRE_OPENING);
  assert.equal(dec.arrivalDay, 0);
  assert.equal(dec.phase, 'pre-opening');
  assert.throws(() => dayView(c, -2), RangeError);
  assert.throws(() => dayView(c, 60), RangeError);
  assert.throws(() => dayView(c, 1.5), RangeError);
});

test('마지막 날: 발주 결정이 없고(null), 다른 날은 다음 날 입고 발주가 기록되어 있다', () => {
  for (const c of run60.conditions) {
    assert.equal(decisionView(c, 59), null);
    assert.equal(dayView(c, 59).orderPlaced, false);
    assert.equal(dayView(c, 59).isLastDay, true);
    assert.equal(decisionView(c, 58).arrivalDay, 59);
    assert.equal(dayView(c, 58).orderPlaced, true);
  }
});

test('일별 화면: 재고 흐름(개점 + 입고 − 판매 − 할인 − 폐기 = 마감)과 실제 수요(평가용)가 운영 기록과 같다', () => {
  for (const c of [c60.adaptiveAgent, c60.adaptiveAgentDiscount, c60.movingAverage]) {
    for (let day = 0; day < 60; day++) {
      const v = dayView(c, day);
      const log = c.result.dailyLog[day];
      for (const p of v.products) {
        assert.equal(p.opening + p.received - p.groupDelivered - p.walkInSold - p.discountSold - p.disposed, p.closing);
        assert.equal(p.totalDemand, actualTotalDemand(log, p.id));
      }
      assert.equal(v.finance.cumulative, log.finance.cumulative.operatingProfit);
    }
  }
});

test('발주 결정 화면: 기록에 있는 값만 쓰며, 에이전트 기록의 판매 가능 재고와 결정 기록의 재고 묶음 합계가 같다', () => {
  const c = c60.adaptiveAgent;
  for (const day of [PRE_OPENING, 0, 5, 20, 58]) {
    const v = decisionView(c, day);
    const rec = day === PRE_OPENING ? c.result.preOpening.decision : c.result.dailyLog[day].decision;
    for (const p of v.products) {
      assert.equal(p.quantity, rec.orders[p.id].quantity);
      assert.equal(p.reason, rec.orders[p.id].reason);
      assert.equal(p.forecast, rec.orders[p.id].forecast);
      assert.ok(p.agent);
      assert.equal(p.agent.sellableStock, p.sellableOnArrival, `${day} ${p.id}`);
      assert.equal(p.agent.groupDemand, p.knownGroupDemand, `${day} ${p.id}`);
    }
  }
  const ma = decisionView(c60.movingAverage, 5);
  assert.ok(ma.products.every((p) => p.agent === null));
  assert.equal(ma.learnedRecords, null);
});

test('마감 할인 효과: 켬 − 끔 차이를 엔진 지표로 계산하고, 발주와 정가 판매는 같다', () => {
  const e = discountEffect(c60.adaptiveAgent, c60.adaptiveAgentDiscount);
  const off = c60.adaptiveAgent.result.metrics;
  const on = c60.adaptiveAgentDiscount.result.metrics;
  assert.equal(e.profitChange, on.total.operatingProfit - off.total.operatingProfit);
  assert.equal(e.disposedReduction, off.total.disposedQuantity - on.total.disposedQuantity);
  assert.equal(e.discountRevenue, on.discount.total.discountRevenue);
  assert.equal(e.wasteRateChange, on.total.wasteRate - off.total.wasteRate);
  assert.equal(e.ordersIdentical, true);
  assert.equal(e.fullPriceSalesIdentical, true);
  // 할인 가정(별도 고객, 잠식 없음)에서는 이익 증가 = 할인 매출, 폐기 감소 = 할인 판매 수량
  assert.equal(e.profitChange, e.discountRevenue);
  assert.equal(e.disposedReduction, e.discountSoldQuantity);
  assert.equal(e.byProduct.reduce((s, p) => s + p.profitChange, 0), e.profitChange);
  assert.deepEqual(buildDashboard(run60).discount, e);
  assert.equal(buildDashboard(run30).discount, null);
  assert.equal(buildDashboard(run30).stockout, null);
});

test('할인 결정 화면: 할인 켠 조건만 있고, 만료 예정 재고 = 할인 판매 + 할인 후 폐기', () => {
  const c = c60.adaptiveAgentDiscount;
  let checked = 0;
  for (let day = 0; day < 60; day++) {
    const v = discountDayView(c, day);
    assert.ok(v);
    for (const p of v.products) {
      assert.equal(p.expiring, p.sold + p.disposedAfter);
      if (p.expiring > 0) {
        assert.ok(Array.isArray(p.candidates));
        assert.ok(p.candidates.some((x) => x.rate === p.rate));
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0);
  assert.equal(discountDayView(c60.adaptiveAgent, 5), null);
  assert.equal(dayView(c60.adaptiveAgent, 5).discount, null);
});

test('예측 시계열: 예측은 전날 결정 기록, 실제는 평가용 총수요이며 개업 전 결정이 0일차 예측이 된다', () => {
  const c = c60.adaptiveAgent;
  const s = forecastSeries(c, 'sandwich');
  assert.equal(s.length, 60);
  assert.equal(s[0].forecast, c.result.preOpening.decision.orders.sandwich.forecast);
  assert.equal(s[10].forecast, c.result.dailyLog[9].decision.orders.sandwich.forecast);
  assert.ok(s.every((p) => Number.isFinite(p.actual)));
  assert.throws(() => forecastSeries(c, 'coffee'), RangeError);
  const learn = learningSummary(c);
  assert.equal(learn.length, 5);
  assert.equal(learn[0].decisionDay, 58);
  assert.equal(learningSummary(c60.fixedOrder), null);
});

test('표시 형식: 정의되지 않은 값은 –로, 0은 0으로 표시하며 NaN·undefined·Infinity를 내보내지 않는다', () => {
  const fns = [formatWon, formatSignedWon, formatWonShort, formatPercent, formatSignedPercent, formatPointDiff, formatDecimal, formatCount];
  for (const f of fns) {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, '12']) assert.equal(f(bad), MISSING, `${f.name}(${String(bad)})`);
    assert.notEqual(f(0), MISSING);
  }
  assert.equal(formatWon(0), '0원');
  assert.equal(formatWon(9761712), '9,761,712원');
  assert.equal(formatSignedWon(-1500), '−1,500원');
  assert.equal(formatPercent(0), '0.00%');
  assert.equal(formatPercent(0.029458, 4), '2.9458%');
  assert.equal(formatSignedPercent(0.1031), '+10.31%');
  assert.equal(formatDay(-1), '개업 전');
  assert.equal(formatDay(5), '5일차');
});

test('차트 명세에 NaN·undefined·Infinity가 없고, 누락 값은 선을 끊어 그린다', () => {
  const walk = (spec, out = []) => {
    for (const v of Object.values(spec.attrs ?? {})) out.push(String(v));
    if (spec.text !== undefined) out.push(String(spec.text));
    for (const ch of spec.children ?? []) walk(ch, out);
    return out;
  };
  const clean = (spec) => walk(spec).every((s) => !/NaN|undefined|Infinity/.test(s));
  const bar = layoutBarChart({ items: [{ key: 'adaptiveAgent', label: 'A', value: null, valueLabel: MISSING }, { key: 'fixedOrder', label: 'B', value: -5, valueLabel: '-5' }], ariaLabel: 't' });
  assert.ok(clean(bar));
  const line = layoutLineChart({
    series: [{ key: 'forecast', points: [{ x: 0, y: 1 }, { x: 1, y: null }, { x: 2, y: 3 }, { x: 3, y: 4 }] }],
    ariaLabel: 't',
  });
  assert.ok(clean(line));
  const polylines = walk({ children: line.children.filter((c) => c.tag === 'polyline') });
  assert.equal(line.children.filter((c) => c.tag === 'polyline').length, 2, polylines.join());
  assert.ok(clean(layoutIntervalChart({ rows: [{ key: 'adaptiveAgent', label: 'x', estimate: 5, lower: 1, upper: 9, valueLabel: '5' }], ariaLabel: 't' })));
  assert.deepEqual(niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(niceTicks(NaN, 1), [0]);
});
