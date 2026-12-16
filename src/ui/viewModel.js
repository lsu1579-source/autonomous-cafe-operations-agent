/**
 * 단일 시뮬레이션 결과 → 화면 데이터 변환 (DOM 비의존, 순수 함수)
 *
 * 모든 수치는 운영 엔진의 결과(result.metrics, result.dailyLog, result.preOpening)와
 * 기존 평가 도구(compareForecastPeriods), 에이전트가 남긴 결정 기록(getTrace, getDiscountTrace)에서 그대로 읽는다.
 * 운영이익·비율·MAE를 다시 정의하지 않으며, 기록에 없는 값은 만들지 않고 null로 둔다.
 *
 * 개선율 규칙: 기준값 > 0일 때만 (값 − 기준) / 기준, 아니면 null (src/experiment/paired.js와 같은 계약).
 */
import { PRODUCTS, PRODUCT_IDS, getProduct } from '../config/products.js';
import { DAY_NAMES, getDayOfWeek, getExamPeriod } from '../config/simulation.js';
import { DISCOUNT_RATE_OPTIONS } from '../config/discount.js';
import { actualTotalDemand } from '../sim/forecastAccuracy.js';

export const PRE_OPENING = -1;

/** 개선율: 기준 > 0일 때만 계산 */
export function improvement(value, base) {
  if (typeof value !== 'number' || typeof base !== 'number' || !Number.isFinite(value) || !Number.isFinite(base)) return null;
  return base > 0 ? (value - base) / base : null;
}

/** 두 비율의 차이 (둘 중 하나라도 null이면 null) */
export function ratioDifference(a, b) {
  return a === null || b === null || a === undefined || b === undefined ? null : a - b;
}

const sumProducts = (obj) => PRODUCT_IDS.reduce((s, id) => s + obj[id], 0);

/** 비교 조건 하나의 전체 기간 요약 */
export function conditionSummary(cond) {
  const m = cond.result.metrics;
  const t = m.total;
  const f = cond.forecast;
  return Object.freeze({
    key: cond.key,
    label: cond.label,
    shortLabel: cond.shortLabel,
    role: cond.role,
    closingDiscount: cond.closingDiscount,
    operatingProfit: t.operatingProfit,
    revenue: t.revenue,
    purchaseCost: t.purchaseCost,
    receivedQuantity: t.receivedQuantity,
    disposedQuantity: t.disposedQuantity,
    wasteRate: t.wasteRate,
    totalDemand: t.totalDemand,
    fullPriceSoldQuantity: t.fullPriceSoldQuantity,
    fillRate: t.fillRate,
    groupOrderedQuantity: t.groupOrderedQuantity,
    groupDeliveredQuantity: t.groupDeliveredQuantity,
    groupFillRate: t.groupFillRate,
    stockoutDays: t.stockoutDays,
    endingStock: t.endingStock,
    discountSoldQuantity: m.discount.total.discountSoldQuantity,
    discountRevenue: m.discount.total.discountRevenue,
    earlyMae: f.early.overall.mae,
    lateMae: f.late.overall.mae,
    maeImprovement: f.improvement.overall,
    forecastOverlapping: f.overlapping,
  });
}

/** 누적 운영이익 추이: 개업 전(−1일차, 개업 전 매입비만) → 각 운영일 마감 후 누적. 마지막 값 = 전체 운영이익 */
export function cumulativeProfitSeries(cond) {
  const r = cond.result;
  const points = [{ day: PRE_OPENING, value: -r.preOpening.decision.totalPurchaseCost }];
  for (const d of r.dailyLog) points.push({ day: d.day, value: d.finance.cumulative.operatingProfit });
  return Object.freeze(points.map(Object.freeze));
}

/** 상품별 성과 */
export function productRows(cond) {
  const m = cond.result.metrics;
  return Object.freeze(
    PRODUCTS.map((p) => {
      const x = m.byProduct[p.id];
      return Object.freeze({
        id: p.id,
        name: p.name,
        operatingProfit: x.operatingProfit,
        revenue: x.revenue,
        purchaseCost: x.purchaseCost,
        soldQuantity: x.soldQuantity,
        fullPriceSoldQuantity: x.fullPriceSoldQuantity,
        discountSoldQuantity: x.discountSoldQuantity,
        receivedQuantity: x.receivedQuantity,
        disposedQuantity: x.disposedQuantity,
        wasteRate: x.wasteRate,
        totalDemand: x.totalDemand,
        fillRate: x.fillRate,
        stockoutDays: x.stockoutDays,
        earlyMae: cond.forecast.early.byProduct[p.id].mae,
        lateMae: cond.forecast.late.byProduct[p.id].mae,
        maeImprovement: cond.forecast.improvement.byProduct[p.id],
      });
    }),
  );
}

/** 발주 수량이 모든 결정에서 같은가 (마감 할인 켬/끔 비교용) */
export function ordersIdentical(a, b) {
  const decisions = (r) => [r.preOpening.decision, ...r.dailyLog.map((d) => d.decision)];
  const da = decisions(a.result);
  const db = decisions(b.result);
  if (da.length !== db.length) return false;
  for (let i = 0; i < da.length; i++) {
    if ((da[i] === null) !== (db[i] === null)) return false;
    if (da[i] === null) continue;
    for (const id of PRODUCT_IDS) if (da[i].orders[id].quantity !== db[i].orders[id].quantity) return false;
  }
  return true;
}

/** 발주 결정에 기록된 다음 날 수요 예측이 모든 결정·상품에서 같은가 (마감 할인 켬/끔 비교용) */
export function forecastsIdentical(a, b) {
  const decisions = (r) => [r.preOpening.decision, ...r.dailyLog.map((d) => d.decision)];
  const da = decisions(a.result);
  const db = decisions(b.result);
  if (da.length !== db.length) return false;
  for (let i = 0; i < da.length; i++) {
    if ((da[i] === null) !== (db[i] === null)) return false;
    if (da[i] === null) continue;
    for (const id of PRODUCT_IDS) if (!Object.is(da[i].orders[id].forecast, db[i].orders[id].forecast)) return false;
  }
  return true;
}

/**
 * 지표 비교 방향: 값이 기준보다 좋은지 나쁜지 (색·문구 표시용).
 * direction: 'higher' (클수록 좋음: 운영이익, 충족률, 오차 감소율) | 'lower' (작을수록 좋음: 폐기율)
 * @returns {'better' | 'worse' | 'same' | null} 둘 중 하나라도 계산할 수 없으면 null
 */
export function compareMetric(value, base, direction) {
  if (typeof value !== 'number' || typeof base !== 'number' || !Number.isFinite(value) || !Number.isFinite(base)) return null;
  if (value === base) return 'same';
  const higherIsBetter = direction === 'higher';
  return (value > base) === higherIsBetter ? 'better' : 'worse';
}

/** 정가 판매(단체 납품 + 매장 판매)가 모든 날·상품에서 같은가 */
export function fullPriceSalesIdentical(a, b) {
  const la = a.result.dailyLog;
  const lb = b.result.dailyLog;
  if (la.length !== lb.length) return false;
  return la.every((d, i) =>
    PRODUCT_IDS.every((id) => d.stock.walkInSold[id] === lb[i].stock.walkInSold[id] && d.stock.groupDelivered[id] === lb[i].stock.groupDelivered[id]),
  );
}

/** 마감 할인 효과 (같은 선정 파라미터 에이전트, 할인 켬 − 끔) */
export function discountEffect(off, on) {
  const a = off.result.metrics;
  const b = on.result.metrics;
  return Object.freeze({
    profitOff: a.total.operatingProfit,
    profitOn: b.total.operatingProfit,
    profitChange: b.total.operatingProfit - a.total.operatingProfit,
    discountSoldQuantity: b.discount.total.discountSoldQuantity,
    discountRevenue: b.discount.total.discountRevenue,
    expiringQuantity: b.discount.total.expiringQuantity,
    discountSellThroughRate: b.discount.total.discountSellThroughRate,
    disposedOff: a.total.disposedQuantity,
    disposedOn: b.total.disposedQuantity,
    disposedReduction: a.total.disposedQuantity - b.total.disposedQuantity,
    wasteRateOff: a.total.wasteRate,
    wasteRateOn: b.total.wasteRate,
    wasteRateChange: ratioDifference(b.total.wasteRate, a.total.wasteRate),
    fillRateOff: a.total.fillRate,
    fillRateOn: b.total.fillRate,
    rateCounts: b.discount.total.rateCounts,
    discountDecisionDays: b.discount.total.discountDecisionDays,
    ordersIdentical: ordersIdentical(off, on),
    fullPriceSalesIdentical: fullPriceSalesIdentical(off, on),
    byProduct: Object.freeze(
      PRODUCTS.map((p) =>
        Object.freeze({
          id: p.id,
          name: p.name,
          profitChange: b.byProduct[p.id].operatingProfit - a.byProduct[p.id].operatingProfit,
          discountSoldQuantity: b.discount.byProduct[p.id].discountSoldQuantity,
          discountRevenue: b.discount.byProduct[p.id].discountRevenue,
          disposedReduction: a.byProduct[p.id].disposedQuantity - b.byProduct[p.id].disposedQuantity,
          wasteRateOff: a.byProduct[p.id].wasteRate,
          wasteRateOn: b.byProduct[p.id].wasteRate,
          rateCounts: b.discount.byProduct[p.id].rateCounts,
        }),
      ),
    ),
  });
}

/** 품절 보정 효과 (켬 − 끔) */
export function stockoutEffect(on, off) {
  const a = conditionSummary(on);
  const b = conditionSummary(off);
  return Object.freeze({
    profitChange: a.operatingProfit - b.operatingProfit,
    improvement: improvement(a.operatingProfit, b.operatingProfit),
    wasteRateChange: ratioDifference(a.wasteRate, b.wasteRate),
    fillRateChange: ratioDifference(a.fillRate, b.fillRate),
    stockoutDaysChange: a.stockoutDays - b.stockoutDays,
    lateMaeChange: a.lateMae === null || b.lateMae === null ? null : a.lateMae - b.lateMae,
    on: a,
    off: b,
  });
}

/**
 * 결과 대시보드 데이터
 * @param {object} run runUiSimulation(…) 결과
 */
export function buildDashboard(run) {
  const byKey = Object.fromEntries(run.conditions.map((c) => [c.key, c]));
  const rows = run.conditions.map(conditionSummary);
  const rowByKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  const agent = rowByKey.adaptiveAgent;
  const ma = rowByKey.movingAverage;
  // 발주 전략 비교는 할인 끈 기본 4전략만으로 한다(할인 켠 에이전트는 별도 비교).
  const baseRows = rows.filter((r) => r.role === 'base');
  const bestBase = baseRows.reduce((best, r) => (best === null || r.operatingProfit > best.operatingProfit ? r : best), null);
  const topProfit = bestBase.operatingProfit;
  const leaders = baseRows.filter((r) => r.operatingProfit === topProfit).map((r) => r.key);
  const baselines = baseRows.filter((r) => r.key !== 'adaptiveAgent');
  const strongestBaseline = baselines.reduce((best, r) => (best === null || r.operatingProfit > best.operatingProfit ? r : best), null);
  return Object.freeze({
    seed: run.seed,
    durationDays: run.durationDays,
    settings: run.settings,
    rows: Object.freeze(rows),
    kpis: Object.freeze({
      agentProfit: agent.operatingProfit,
      improvementVsMovingAverage: improvement(agent.operatingProfit, ma.operatingProfit),
      improvementVsStrongestBaseline: improvement(agent.operatingProfit, strongestBaseline.operatingProfit),
      strongestBaselineKey: strongestBaseline.key,
      strongestBaselineLabel: strongestBaseline.label,
      agentWasteRate: agent.wasteRate,
      agentFillRate: agent.fillRate,
      agentMaeImprovement: agent.maeImprovement,
      agentEarlyMae: agent.earlyMae,
      agentLateMae: agent.lateMae,
      leaders: Object.freeze(leaders),
      agentIsTop: leaders.includes('adaptiveAgent'),
      agentRank: 1 + baseRows.filter((r) => r.operatingProfit > agent.operatingProfit).length,
    }),
    cumulative: Object.freeze(run.conditions.map((c) => Object.freeze({ key: c.key, label: c.label, points: cumulativeProfitSeries(c) }))),
    discount: byKey.adaptiveAgentDiscount ? discountEffect(byKey.adaptiveAgent, byKey.adaptiveAgentDiscount) : null,
    stockout: byKey.adaptiveAgentNoCorrection ? stockoutEffect(byKey.adaptiveAgent, byKey.adaptiveAgentNoCorrection) : null,
    forecastOverlapping: agent.forecastOverlapping,
  });
}

/** 단체 주문 하나를 표시용으로 */
const groupOrderView = (o) =>
  Object.freeze({
    id: o.id,
    productId: o.productId,
    productName: getProduct(o.productId).name,
    quantity: o.quantity,
    dueDay: o.dueDay ?? null,
    announcedDay: o.announcedDay ?? null,
    delivered: o.delivered ?? null,
  });

/** 날짜의 공개 달력 정보(요일, 시험기간) — 공개 설정에서 계산 */
function calendarOf(day) {
  const dow = getDayOfWeek(day);
  const exam = getExamPeriod(day);
  return { dayOfWeek: dow, dayName: DAY_NAMES[dow], isExamPeriod: exam !== null, examPeriodName: exam ? exam.name : null };
}

/** 재생 가능한 날짜 범위: −1(개업 전) ~ 마지막 운영일 */
export function dayRange(run) {
  return Object.freeze({ min: PRE_OPENING, max: run.durationDays - 1 });
}

/**
 * 선택한 날짜의 운영 기록 (전략 하나)
 * 처리 순서: 아침 입고 → 단체 주문 납품 → 정가 판매 → (마감 할인) → 마감 폐기 → 다음 날을 위한 발주
 */
export function dayView(cond, day) {
  const r = cond.result;
  const lastDay = r.dailyLog.length - 1;
  if (!Number.isInteger(day) || day < PRE_OPENING || day > lastDay) throw new RangeError(`날짜 범위를 벗어났습니다: ${String(day)}`);
  if (day === PRE_OPENING) {
    const d = r.preOpening.decision;
    const obs = r.preOpening.observation;
    return Object.freeze({
      day,
      kind: 'pre-opening',
      isLastDay: false,
      environment: Object.freeze({ dayName: obs.dayName, weather: null, isExamPeriod: obs.isExamPeriod, examPeriodName: obs.examPeriodName }),
      groupOrdersDue: Object.freeze([]),
      products: null,
      finance: Object.freeze({
        revenue: 0,
        purchaseCost: d.totalPurchaseCost,
        operatingProfit: -d.totalPurchaseCost,
        cumulative: -d.totalPurchaseCost,
      }),
      discount: null,
      orderPlaced: true,
    });
  }
  const log = r.dailyLog[day];
  const disc = log.discount;
  const products = PRODUCTS.map((p) => {
    const id = p.id;
    return Object.freeze({
      id,
      name: p.name,
      opening: log.stock.opening[id],
      received: log.stock.received[id],
      groupDelivered: log.stock.groupDelivered[id],
      walkInSold: log.stock.walkInSold[id],
      discountSold: log.stock.discountSold[id],
      disposed: log.stock.disposed[id],
      closing: log.stock.closing[id],
      stockout: log.stockoutObserved[id],
      revenue: log.finance.revenue[id],
      orderQuantity: log.decision ? log.decision.orders[id].quantity : null,
      // 평가 전용(운영 중 전략·에이전트는 모름): 실제 매장 수요, 실제 총수요, 미충족 수요
      walkInDemand: log.walkIn.demand[id],
      totalDemand: actualTotalDemand(log, id),
      walkInUnmet: log.walkIn.unmet[id],
    });
  });
  return Object.freeze({
    day,
    kind: 'operating',
    isLastDay: day === lastDay,
    environment: Object.freeze({
      dayName: log.environment.dayName,
      weather: log.environment.weather,
      isExamPeriod: log.environment.isExamPeriod,
      examPeriodName: log.environment.examPeriodName,
    }),
    groupOrdersDue: Object.freeze(log.groupOrders.map(groupOrderView)),
    products: Object.freeze(products),
    totals: Object.freeze({
      received: sumProducts(log.stock.received),
      groupDelivered: sumProducts(log.stock.groupDelivered),
      walkInSold: sumProducts(log.stock.walkInSold),
      discountSold: sumProducts(log.stock.discountSold),
      disposed: sumProducts(log.stock.disposed),
      closing: sumProducts(log.stock.closing),
      stockoutProducts: PRODUCT_IDS.filter((id) => log.stockoutObserved[id]).length,
    }),
    finance: Object.freeze({
      revenue: log.finance.day.revenue,
      purchaseCost: log.finance.day.purchaseCost,
      operatingProfit: log.finance.day.operatingProfit,
      cumulative: log.finance.cumulative.operatingProfit,
    }),
    discount: disc.enabled ? discountDayView(cond, day) : null,
    orderPlaced: log.decision !== null,
  });
}

/** 결정 기록(trace)에서 결정일이 day인 항목 */
function traceAt(trace, day) {
  return trace ? trace.find((t) => t.day === day) ?? null : null;
}

/**
 * 선택한 날짜 마감 후(또는 개업 전)에 내린 발주 결정. 마지막 운영일에는 null(다음 날 입고가 없으므로 발주하지 않음).
 */
export function decisionView(cond, day) {
  const r = cond.result;
  const lastDay = r.dailyLog.length - 1;
  if (!Number.isInteger(day) || day < PRE_OPENING || day > lastDay) throw new RangeError(`날짜 범위를 벗어났습니다: ${String(day)}`);
  const decision = day === PRE_OPENING ? r.preOpening.decision : r.dailyLog[day].decision;
  if (!decision) return null;
  const { arrivalDay } = decision;
  const obs = decision.basis.observation;
  const forecastWeather = obs.weatherForecast.find((w) => w.day === arrivalDay)?.weather ?? null;
  const trace = traceAt(cond.trace, day);
  const products = PRODUCTS.map((p) => {
    const id = p.id;
    const order = decision.orders[id];
    // 기록된 결정 시점의 입고 묶음 중 입고 예정일(arrivalDay)에도 팔 수 있는 수량 (기록에서 합산만 한다)
    const sellableOnArrival = decision.basis.lots
      .filter((l) => l.productId === id && l.expiryDay >= arrivalDay && l.receivedDay <= arrivalDay)
      .reduce((s, l) => s + l.quantity, 0);
    const expiringOnArrival = decision.basis.lots
      .filter((l) => l.productId === id && l.expiryDay === arrivalDay)
      .reduce((s, l) => s + l.quantity, 0);
    const knownGroup = obs.knownGroupOrders.filter((o) => o.productId === id && o.dueDay === arrivalDay).reduce((s, o) => s + o.quantity, 0);
    const t = trace?.products?.[id] ?? null;
    return Object.freeze({
      id,
      name: p.name,
      quantity: order.quantity,
      purchaseCost: decision.purchaseCost[id],
      forecast: order.forecast,
      reason: order.reason,
      stockAtDecision: decision.basis.stock[id],
      sellableOnArrival,
      expiringOnArrival,
      knownGroupDemand: knownGroup,
      shelfLifeDays: p.shelfLifeDays,
      newLotExpiryDay: arrivalDay + p.shelfLifeDays - 1,
      agent: t
        ? Object.freeze({
            forecastWalkIn: t.forecastWalkIn,
            forecastSd: t.forecastSd,
            multipliers: t.multipliers,
            groupDemand: t.groupDemand,
            sellableStock: t.sellableStock,
            expiringOnArrival: t.expiringOnArrival,
            futureSaleDays: t.futureSaleDays,
            candidateMax: t.candidateMax,
            expectedProfit: t.expectedProfit,
            expectedSoldOnArrival: t.expectedSoldOnArrival,
            expectedSoldLater: t.expectedSoldLater,
            expectedWaste: t.expectedWaste,
            expectedEndingStock: t.expectedEndingStock,
            learning: t.learning,
          })
        : null,
    });
  });
  return Object.freeze({
    decisionDay: day,
    arrivalDay,
    phase: decision.phase,
    totalPurchaseCost: decision.totalPurchaseCost,
    arrival: Object.freeze({ ...calendarOf(arrivalDay), forecastWeather }),
    weatherForecast: obs.weatherForecast,
    knownGroupOrders: Object.freeze(obs.knownGroupOrders.map(groupOrderView)),
    learnedRecords: trace ? trace.learnedRecords : null,
    products: Object.freeze(products),
  });
}

/** 선택한 날짜의 마감 할인 결정과 결과 (할인을 켠 조건만) */
export function discountDayView(cond, day) {
  const log = cond.result.dailyLog[day];
  const disc = log?.discount;
  if (!disc || !disc.enabled) return null;
  const t = cond.discountTrace ? cond.discountTrace.find((x) => x.day === day) ?? null : null;
  return Object.freeze({
    day,
    supported: disc.supported,
    products: Object.freeze(
      PRODUCTS.map((p) => {
        const id = p.id;
        const tp = t?.products?.[id] ?? null;
        return Object.freeze({
          id,
          name: p.name,
          unitPrice: p.unitPrice,
          expiring: disc.expiring[id],
          rate: disc.decision[id].rate,
          price: disc.decision[id].price,
          reason: disc.decision[id].reason,
          sold: disc.sold[id],
          revenue: disc.revenue[id],
          disposedAfter: log.stock.disposed[id],
          // 평가 전용: 고른 할인율에서의 실제 할인 수요
          evaluationDemand: disc.evaluation.demand[id],
          candidates: tp ? tp.candidates : null,
        });
      }),
    ),
  });
}

/**
 * 상품 하나의 일별 예측과 실제 (평가용 비교). 예측은 전날(개업 전 포함) 발주 결정에 기록된 다음 날 정가 총수요 예측이다.
 * 실제 총수요는 운영이 끝난 뒤 평가에만 쓰는 값이며 결정 당시에는 알 수 없었다.
 */
export function forecastSeries(cond, productId) {
  const r = cond.result;
  if (!PRODUCT_IDS.includes(productId)) throw new RangeError(`알 수 없는 상품: ${String(productId)}`);
  const decisions = [r.preOpening.decision, ...r.dailyLog.map((d) => d.decision)].filter(Boolean);
  const byArrival = new Map(decisions.map((d) => [d.arrivalDay, d]));
  const trace = cond.trace ? new Map(cond.trace.map((t) => [t.arrivalDay, t])) : null;
  return Object.freeze(
    r.dailyLog.map((log) => {
      const d = byArrival.get(log.day);
      const t = trace?.get(log.day)?.products?.[productId] ?? null;
      return Object.freeze({
        day: log.day,
        forecast: d ? d.orders[productId].forecast : null,
        forecastSd: t ? t.forecastSd : null,
        actual: actualTotalDemand(log, productId),
        fullPriceSold: log.stock.walkInSold[productId] + log.stock.groupDelivered[productId],
        stockout: log.stockoutObserved[productId],
      });
    }),
  );
}

/** 에이전트 학습 기록 요약(상품별 관측 상태 일수) — 마지막 결정 기록의 learning 값 */
export function learningSummary(cond) {
  if (!cond.trace || cond.trace.length === 0) return null;
  const last = cond.trace[cond.trace.length - 1];
  return Object.freeze(
    PRODUCTS.map((p) => Object.freeze({ id: p.id, name: p.name, decisionDay: last.day, ...last.products[p.id].learning })),
  );
}

/**
 * 수요 학습 화면에 둘 조건. 할인 켠 조건은 이 실행에서 모든 결정의 예측값이 할인 끈 에이전트와 실제로 같을 때만 생략한다.
 * 같지 않으면(현재 모형에서는 나오지 않음) 숨기지 않고 따로 보여 준다.
 * @returns {{ conds: object[], discountCond: object | null, sameForecasts: boolean | null }}
 */
export function learningConditions(run) {
  const discountCond = run.conditions.find((c) => c.closingDiscount) ?? null;
  const offAgent = run.conditions.find((c) => c.key === 'adaptiveAgent');
  const sameForecasts = discountCond && offAgent ? forecastsIdentical(offAgent, discountCond) : null;
  const conds = run.conditions.filter((c) => !(c.closingDiscount && sameForecasts === true));
  return Object.freeze({ conds: Object.freeze(conds), discountCond, sameForecasts });
}

/**
 * 선택한 전략이 판매 기록(특히 품절된 날)을 예측에 어떻게 쓰는지 설명한다. 실제 코드 동작과 파라미터에 맞춘다.
 * - 적응형 에이전트(demandLearner.js): 품절 아님 → 판매량 = 수요, 품절 + 판매량 > 0 → 보정 켬이면 수요의 하한으로 보고 보정,
 *   보정 끔이면 판매량 그대로, 품절 관측 + 매장 판매량 0 → 보정 설정과 관계없이 학습 제외
 * - 이동평균(movingAverage.js): 최근 windowDays일의 매장 정가 판매량 평균 + 입고일 단체 주문(기록된 예측). 품절일도 판매량 그대로(보정·제외 없음)
 * - 고정 발주·목표 재고 보충: 판매 기록으로 수요를 학습하지 않음(예측 = 참고 판매량 + 다음 날 단체 주문)
 * @returns {{ kind: 'agent-corrected' | 'agent-raw' | 'moving-average' | 'no-learning', text: string }}
 */
export function learningMethodNote(cond) {
  if (cond.strategyKey === 'adaptiveAgent') {
    const noStock = '매장 판매량이 0이고 품절이 관측된 날은 매장 수요에 대한 유효한 관측 정보가 없어 품절 보정 설정과 관계없이 학습에서 제외합니다.';
    if (cond.params.stockoutCorrection === true) {
      const cap = cond.params.maxStockoutUplift;
      return Object.freeze({
        kind: 'agent-corrected',
        text:
          `${cond.label} (품절 보정 켬): 품절된 날의 판매량을 "수요의 하한"으로 보고, 그날 예측 분포로 보정한 값(판매량 × ${(1 + cap).toFixed(2)} 이하)으로 학습합니다. ` +
          noStock,
      });
    }
    return Object.freeze({
      kind: 'agent-raw',
      text: `${cond.label.includes('품절 보정 끔') ? cond.label : `${cond.label} (품절 보정 끔)`}: 품절된 날에도 판매량을 별도 보정 없이 그대로 수요로 학습합니다. ` + noStock,
    });
  }
  if (cond.strategyKey === 'movingAverage') {
    return Object.freeze({
      kind: 'moving-average',
      text:
        `${cond.label}: 수요 모형을 학습하지 않고, 최근 ${cond.params.windowDays}일의 매장 정가 판매량 평균(기록이 모자라면 개업 전 참고 판매량으로 채움)을 매장 수요 예측으로 씁니다. ` +
        '기록된 다음 날 정가 총수요 예측은 이 평균에 입고일에 납품할, 이미 접수된 단체 주문 수량을 더한 값입니다. ' +
        '품절된 날과 판매량이 0인 날도 판매량을 그대로 평균에 넣으며 품절 보정을 하지 않습니다.',
    });
  }
  return Object.freeze({
    kind: 'no-learning',
    text: `${cond.label}: 판매 기록으로 수요를 학습하지 않습니다. 기록된 예측은 개업 전 참고 판매량에 다음 날 납품 단체 주문을 더한 값이며, 품절 여부와 관계없이 같습니다.`,
  });
}

/** 할인율 선택지 (표 머리글용) */
export const RATE_OPTIONS = DISCOUNT_RATE_OPTIONS;
