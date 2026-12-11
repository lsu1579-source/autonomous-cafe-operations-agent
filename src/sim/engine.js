/**
 * 운영 엔진
 *
 * 수요 시나리오 하나와 전략 정의 하나로 개업 전(-1일차)부터 운영 마지막 날까지 운영하고,
 * 내부 운영 기록과 성과 지표를 돌려준다. 여러 전략을 비교할 때는 runComparison으로
 * 같은 시나리오 객체를 각 전략에 그대로 쓴다. 전략마다 재고와 운영 기록을 새로 만든다.
 *
 * 하루의 처리 순서 (0일차 ~ 마지막 날)
 *   1. 전날 발주분 입고                       inventory.receiveScheduledDeliveries(day)
 *   2. 당일 납품 단체 주문 처리(매장 고객보다 우선) inventory.sell(…)  — 부족하면 부분 이행, 미이행분은 이월하지 않음
 *   3. 일반 매장 고객 정가 판매               inventory.sell(…)
 *   4. 마감 할인 (closingDiscount 설정. 기본값 false = 비활성화: 판매 0, 할인 결정 함수를 부르지 않음)
 *      활성화하면: 당일 만료 예정 재고 확인(inventory.getExpiringStock) → strategy.decideDiscounts(context)
 *      → 모든 상품 결과 검증(validateDiscountDecision) → 할인율별 실제 할인 수요만큼 inventory.sellExpiring(…)
 *      할인 결정은 정가 판매 후·폐기 전에, 발주 결정은 폐기 후에 하므로 서로 다른 함수로 받는다.
 *      decideDiscounts가 없는 전략은 할인하지 않는다. 재고 고갈 관측(stockout)은 할인 전, 정가 판매를 마친 시점의 값이다.
 *      실제 할인 수요 = 시나리오의 비공개 할인 잠재 고객(discountDemand) 중 필요한 최소 할인율 ≤ 선택한 할인율인 고객 수.
 *   5. 마감과 만료 재고 폐기                  inventory.closeDay(day)
 *   6. 당일 운영 결과 기록                    공개 운영 기록 + 내부 운영 기록
 *   7. 다음 날 판매를 위한 발주 결정과 등록   strategy.decideOrders(context) → inventory.scheduleDelivery(…, day)
 *      마지막 날에는 발주하지 않는다.
 * 개업 전(-1일차)에는 7번만 한다. 초기 재고는 0개이고, 이 발주분은 0일차 아침에 입고된다.
 *
 * 입력 계약: assertScenario가 시나리오를 검사한 뒤에야 전략 인스턴스를 만든다(아래 assertScenario 참고).
 *
 * 정보 접근 제한
 *   이 모듈은 시나리오(실제 수요 포함)를 받지만, 비공개 모듈(scenario.js, demandModel.js, seed.js, random.js)을
 *   import하지 않는다. 전략에는 buildDecisionContext가 허용된 항목만 골라 새로 만든 고정 객체를 넘긴다.
 *   - 넘기는 것: 날짜·요일·시험기간·날씨 예보·접수된 단체 주문(getObservation), 현재 재고와 묶음별 만료일,
 *     자신의 과거 입고·판매·단체 주문 납품·폐기·마감 재고·재고 고갈 관측, 자신의 과거 발주량,
 *     공개 상품 설정, 개업 전 참고 판매량
 *   - 넘기지 않는 것: 실제 매장 수요, 미충족 수요, 재고 모듈 판매 결과의 evaluation, 시나리오 객체, 시드,
 *     다른 전략의 결과, 내부 평가 지표, 실제 할인 잠재 고객과 할인율별 실현 할인 수요(선택하지 않은 할인율 포함)
 *   - 할인 결정에는 buildDiscountContext가 만든 별도 정보를 넘긴다(당일 만료 예정 재고, 오늘 정가 판매 결과,
 *     공개 할인 가정, 자기 과거 기록과 할인율 기록). 할인 뒤에는 실제 할인 판매량만 공개 운영 기록(discountSold)에 남긴다.
 *   재고 고갈은 실제 미충족 수요가 아니라 "정가 판매를 마쳤을 때 판매 가능 재고가 0개였는가"로 기록한다.
 *   매장에서 관측할 수 있는 사실이며, 판매량이 수요와 정확히 같아도 재고가 0이면 고갈로 기록된다.
 */
import { PRODUCTS, PRODUCT_IDS, getProduct } from '../config/products.js';
import { OPENING_REFERENCE_SALES } from '../config/operations.js';
import {
  DAY_NAMES,
  DURATION_OPTIONS,
  FORECAST_ACCURACY,
  FORECAST_HORIZON_DAYS,
  START_DAY_OF_WEEK,
  WEATHER_IDS,
  getDayOfWeek,
  getExamPeriod,
} from '../config/simulation.js';
import { DISCOUNT_CUSTOMER_MODEL, DISCOUNT_RATE_OPTIONS, discountedPrice } from '../config/discount.js';
import { PRE_OPENING_DAY, MAX_QUANTITY_PER_OPERATION, createInventory } from './inventory.js';
import { getObservation, getPreOpeningObservation } from './observation.js';
import {
  StrategyDecisionError,
  discardAsyncResult,
  validateDecision,
  validateDiscountDecision,
  validateStrategyDefinition,
} from './decision.js';
import { computeMetrics } from './metrics.js';

/** 전략 decideOrders(context)가 받는 항목 (이 밖의 항목은 넘기지 않는다) */
export const DECISION_CONTEXT_KEYS = Object.freeze([
  'phase',
  'day',
  'arrivalDay',
  'observation',
  'products',
  'openingReferenceSales',
  'inventory',
  'history',
  'orderHistory',
]);

/** 전략 decideDiscounts(context)가 받는 항목 (마감 할인을 켠 경우에만 호출) */
export const DISCOUNT_CONTEXT_KEYS = Object.freeze([
  'phase',
  'day',
  'observation',
  'products',
  'discountPolicy',
  'inventory',
  'expiringStock',
  'today',
  'history',
  'orderHistory',
  'discountHistory',
]);

/** 공개 할인 정책: 할인율 후보와 할인 고객 수요의 공개 가정 */
const DISCOUNT_POLICY = Object.freeze({ rateOptions: DISCOUNT_RATE_OPTIONS, customerModel: DISCOUNT_CUSTOMER_MODEL });

/** 공개 운영 기록 하루치의 항목 */
export const PUBLIC_DAY_RECORD_KEYS = Object.freeze([
  'day',
  'dayOfWeek',
  'dayName',
  'weather',
  'isExamPeriod',
  'examPeriodName',
  'received',
  'groupOrders',
  'groupDelivered',
  'sold',
  'discountSold',
  'disposed',
  'closingStock',
  'stockout',
]);

/** 한 시뮬레이션에서 이미 쓴 전략 인스턴스 (다른 시뮬레이션에서 다시 쓰지 못하게 한다) */
const usedInstances = new WeakSet();

const byProduct = (fn) => Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, fn(id)])));
const ZERO = byProduct(() => 0);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const isCount = (v, max = MAX_QUANTITY_PER_OPERATION) => Number.isSafeInteger(v) && v >= 0 && v <= max;

/** 엔진이 실행하는 운영 기간 상한(일). 시나리오 생성기가 만드는 가장 긴 기간과 같다. */
export const MAX_ENGINE_DAYS = Math.max(...DURATION_OPTIONS);

/**
 * 시나리오 입력 계약을 검사한다. 어기면 TypeError를 던지며, 전략 인스턴스를 만들기 전에 부른다.
 *
 * - generateScenario()의 결과는 항상 통과한다.
 * - 손 계산 테스트를 위해 운영 기간은 1 ~ MAX_ENGINE_DAYS(90)일을 허용한다. 30·60·90일 제한은 생성기가 맡는다.
 * - 공개 설정은 현재 프로젝트 값만 허용한다: 예보 정확도 1(100%), 예보 기간 2일, 시작 요일 월(0), 초기 재고 0.
 * - 날짜별 환경 정보는 공개 달력과 일치해야 한다: 요일 = getDayOfWeek(day), 시험기간 여부·이름 = getExamPeriod(day),
 *   날씨는 정해진 날씨 ID 문자열. 그래서 관측 정보에는 예상한 원시 값(문자열·수·불리언·null)만 들어간다.
 * - 수요와 단체 주문: 수량은 0 이상 정수, 단체 주문은 운영 기간 안에 납품, 날짜별 단체 주문 수요·총수요가 주문 목록과 일치.
 */
export function assertScenario(scenario, { closingDiscount = false } = {}) {
  const fail = (msg) => {
    throw new TypeError(`시나리오 형식 오류: ${msg}`);
  };
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(scenario)) fail('객체가 아닙니다.');
  const { config, days, groupOrders } = scenario;
  if (!isObject(config) || !Array.isArray(days) || !Array.isArray(groupOrders)) fail('config, days, groupOrders가 필요합니다.');
  const n = days.length;
  if (!Number.isInteger(config.durationDays) || config.durationDays !== n || n < 1 || n > MAX_ENGINE_DAYS) {
    fail(`운영 기간은 1~${MAX_ENGINE_DAYS}일이고 날짜 수와 같아야 합니다: durationDays=${config.durationDays}, 날짜 수=${n}`);
  }
  if (config.forecastAccuracy !== FORECAST_ACCURACY) fail(`예보 정확도는 ${FORECAST_ACCURACY}이어야 합니다: ${config.forecastAccuracy}`);
  if (config.forecastHorizonDays !== FORECAST_HORIZON_DAYS) {
    fail(`예보 기간은 ${FORECAST_HORIZON_DAYS}일이어야 합니다: ${config.forecastHorizonDays}`);
  }
  if (config.startDayOfWeek !== START_DAY_OF_WEEK) fail(`시작 요일은 ${START_DAY_OF_WEEK}이어야 합니다: ${config.startDayOfWeek}`);
  if (!isObject(config.initialInventory) || PRODUCT_IDS.some((id) => config.initialInventory[id] !== 0)) {
    fail('초기 재고는 모든 상품 0개여야 합니다.');
  }

  const ids = new Set();
  for (const o of groupOrders) {
    if (!isObject(o) || typeof o.id !== 'string' || o.id === '' || ids.has(o.id)) {
      fail(`단체 주문 ID가 없거나 중복되었습니다: ${isObject(o) ? String(o.id) : String(o)}`);
    }
    ids.add(o.id);
    if (!PRODUCT_IDS.includes(o.productId)) fail(`${o.id}: 알 수 없는 상품 ${String(o.productId)}`);
    if (!isCount(o.quantity) || o.quantity === 0) fail(`${o.id}: 수량 오류 ${String(o.quantity)}`);
    if (!Number.isInteger(o.dueDay) || o.dueDay < 0 || o.dueDay >= n) fail(`${o.id}: 납품일 오류 ${String(o.dueDay)}`);
    if (!Number.isInteger(o.announcedDay) || o.announcedDay > o.dueDay || o.announcedDay < PRE_OPENING_DAY - MAX_ENGINE_DAYS) {
      fail(`${o.id}: 접수일 오류 ${String(o.announcedDay)}`);
    }
  }

  // forEach는 희소 배열의 빈 항목을 건너뛰므로, 모든 인덱스를 검사하도록 일반 for 반복문을 쓴다.
  for (let i = 0; i < n; i++) {
    const d = days[i];
    if (!isObject(d) || d.day !== i) fail(`${i}일차 기록의 day가 ${isObject(d) ? String(d.day) : '없습니다'}.`);
    if (d.dayOfWeek !== getDayOfWeek(i, START_DAY_OF_WEEK)) fail(`${i}일차 요일 오류: ${String(d.dayOfWeek)}`);
    if (typeof d.weather !== 'string' || !WEATHER_IDS.includes(d.weather)) {
      fail(`${i}일차 날씨는 ${WEATHER_IDS.join(', ')} 중 하나여야 합니다: ${typeof d.weather === 'string' ? d.weather : typeof d.weather}`);
    }
    const exam = getExamPeriod(i);
    if (d.isExamPeriod !== (exam !== null) || d.examPeriodName !== (exam ? exam.name : null)) {
      fail(`${i}일차 시험기간 정보가 공개 학사일정과 다릅니다: ${typeof d.isExamPeriod} ${String(d.isExamPeriod)}, ${typeof d.examPeriodName}`);
    }
    for (const key of ['walkInDemand', 'groupDemand', 'totalDemand']) if (!isObject(d[key])) fail(`${i}일차 ${key}가 없습니다.`);
    for (const id of PRODUCT_IDS) {
      const group = groupOrders.filter((o) => o.dueDay === i && o.productId === id).reduce((s, o) => s + o.quantity, 0);
      if (!isCount(d.walkInDemand[id])) fail(`${i}일차 ${id} 매장 수요 오류: ${String(d.walkInDemand[id])}`);
      if (d.groupDemand[id] !== group) fail(`${i}일차 ${id} 단체 주문 수요가 단체 주문 목록과 다릅니다.`);
      if (d.totalDemand[id] !== d.walkInDemand[id] + group) fail(`${i}일차 ${id} 총수요 = 매장 수요 + 단체 주문이 아닙니다.`);
    }
  }

  // 마감 할인을 켠 경우에만 할인 잠재 고객 데이터가 필요하다(할인을 끈 기존 시나리오·테스트 fixture는 없어도 된다).
  if (closingDiscount) {
    const dd = scenario.discountDemand;
    if (!isObject(dd) || !Array.isArray(dd.days) || dd.days.length !== n) {
      fail(`마감 할인을 켜려면 운영 기간과 같은 길이의 discountDemand.days가 필요합니다.`);
    }
    for (let i = 0; i < n; i++) {
      const d = dd.days[i];
      if (!isObject(d) || d.day !== i || !isObject(d.requiredDiscounts)) fail(`${i}일차 할인 잠재 고객 기록 오류`);
      for (const id of PRODUCT_IDS) {
        const list = d.requiredDiscounts[id];
        const listError = `${i}일차 ${id} 할인 잠재 고객의 필요 할인율은 1~100 정수 목록이어야 합니다.`;
        if (!Array.isArray(list) || list.length > MAX_QUANTITY_PER_OPERATION) fail(listError);
        // every·forEach는 희소 배열의 빈 항목을 건너뛰므로, 모든 인덱스를 일반 for 반복문으로 검사한다(빈 목록 []은 허용).
        for (let k = 0; k < list.length; k++) {
          const r = list[k];
          if (!Number.isInteger(r) || r < 1 || r > 100) fail(`${listError} (${k}번째 항목: ${k in list ? String(r) : '빈 항목'})`);
        }
      }
    }
  }
}

/** 전략에게 넘길 의사결정 정보. 허용된 항목만 골라 고정된 새 객체로 만든다. */
function buildDecisionContext({ phase, day, observation, inventory, history, orderHistory }) {
  const lots = inventory.getLots().map((lot) =>
    Object.freeze({
      productId: lot.productId,
      receivedDay: lot.receivedDay,
      expiryDay: lot.expiryDay,
      quantity: lot.remaining,
    }),
  );
  return Object.freeze({
    phase,
    day,
    arrivalDay: day + 1,
    observation,
    products: PRODUCTS,
    openingReferenceSales: OPENING_REFERENCE_SALES,
    inventory: Object.freeze({ stock: inventory.getStockByProduct(), lots: Object.freeze(lots) }),
    history: Object.freeze([...history]),
    orderHistory: Object.freeze([...orderHistory]),
  });
}

/** 마감 할인을 끈 날의 기록 (이전 단계와 같은 형태) */
const DISCOUNT_DISABLED = Object.freeze({ enabled: false, sold: ZERO, revenue: ZERO });

/** 할인 결정 정보. 허용된 항목만 골라 고정된 새 객체로 만든다. */
function buildDiscountContext({ day, observation, inventory, expiringStock, today, history, orderHistory, discountHistory }) {
  const lots = inventory.getLots().map((lot) =>
    Object.freeze({ productId: lot.productId, receivedDay: lot.receivedDay, expiryDay: lot.expiryDay, quantity: lot.remaining }),
  );
  return Object.freeze({
    phase: 'closing',
    day,
    observation,
    products: PRODUCTS,
    discountPolicy: DISCOUNT_POLICY,
    inventory: Object.freeze({ stock: inventory.getStockByProduct(), lots: Object.freeze(lots) }),
    expiringStock,
    today,
    history: Object.freeze([...history]),
    orderHistory: Object.freeze([...orderHistory]),
    discountHistory: Object.freeze([...discountHistory]),
  });
}

/** 할인율 rate(%)에서의 실제 할인 수요: 필요한 최소 할인율 ≤ rate인 잠재 고객 수 (rate 0이면 0) */
export function countDiscountDemand(requiredDiscounts, rate) {
  if (rate <= 0) return 0;
  let count = 0;
  for (const r of requiredDiscounts) if (r <= rate) count += 1;
  return count;
}

/**
 * 전략 하나로 시나리오 하나를 운영한다.
 * @param {{ scenario: object, strategy: { id: string, name: string, create: () => { decideOrders: Function } } }} options
 */
export function runSimulation({ scenario, strategy, closingDiscount = false } = {}) {
  if (typeof closingDiscount !== 'boolean') throw new TypeError(`closingDiscount는 true 또는 false여야 합니다: ${String(closingDiscount)}`);
  assertScenario(scenario, { closingDiscount });
  const def = validateStrategyDefinition(strategy);
  const strategyId = def.id;

  let instance;
  try {
    instance = def.create();
  } catch (cause) {
    throw new StrategyDecisionError(`create() 실행 중 오류: ${cause?.message ?? cause}`, { strategyId, cause });
  }
  if (discardAsyncResult(instance)) {
    throw new StrategyDecisionError('create()는 동기 함수여야 합니다. Promise를 돌려받았습니다.', { strategyId });
  }
  if (!instance || typeof instance !== 'object' || typeof instance.decideOrders !== 'function') {
    throw new StrategyDecisionError('create()는 decideOrders(context) 함수를 가진 객체를 돌려줘야 합니다.', { strategyId });
  }
  if (instance.decideDiscounts !== undefined && typeof instance.decideDiscounts !== 'function') {
    throw new StrategyDecisionError('decideDiscounts는 함수여야 합니다(할인하지 않는 전략은 생략).', { strategyId });
  }
  if (usedInstances.has(instance)) {
    throw new StrategyDecisionError(
      'create()가 이미 다른 시뮬레이션에서 쓴 인스턴스를 돌려주었습니다. 시뮬레이션마다 새 인스턴스를 만들어야 합니다.',
      { strategyId },
    );
  }
  usedInstances.add(instance);

  const { days, groupOrders } = scenario;
  const lastDay = days.length - 1;
  const inventory = createInventory();
  /** 공개 운영 기록: 전략이 볼 수 있는 자기 운영 결과 */
  const history = [];
  /** 공개 발주 기록: 자기 과거 발주량 */
  const orderHistory = [];
  /** 공개 할인 기록: 자기 과거 할인율 (마감 할인을 켠 경우) */
  const discountHistory = [];
  /** 내부 운영 기록: 평가와 화면 표시용 (실제 수요 포함) */
  const dailyLog = [];

  /** 7. 발주 결정과 등록. 결정 기록을 돌려준다. */
  const decideAndOrder = (phase, day, observation) => {
    const context = buildDecisionContext({ phase, day, observation, inventory, history, orderHistory });
    let raw;
    try {
      raw = instance.decideOrders(context);
    } catch (cause) {
      throw new StrategyDecisionError(`decideOrders 실행 중 오류: ${cause?.message ?? cause}`, { strategyId, day, cause });
    }
    const { orders } = validateDecision(raw, { strategyId, day });
    for (const id of PRODUCT_IDS) inventory.scheduleDelivery(id, orders[id].quantity, day);
    const purchaseCost = byProduct((id) => orders[id].quantity * getProduct(id).unitCost);
    orderHistory.push(Object.freeze({ day, quantities: byProduct((id) => orders[id].quantity) }));
    return Object.freeze({
      day,
      phase,
      arrivalDay: day + 1,
      orders,
      purchaseCost,
      totalPurchaseCost: PRODUCT_IDS.reduce((s, id) => s + purchaseCost[id], 0),
      // 이 결정을 내릴 때 본 공개 정보 (화면에서 '무엇을 보고 결정했는지' 설명용)
      // lots: 결정 시점의 입고 묶음별 잔여 수량과 만료일 (보관기한을 고려한 발주 이유 확인용)
      basis: Object.freeze({ observation, stock: context.inventory.stock, lots: context.inventory.lots }),
    });
  };

  /**
   * 4. 마감 할인 (정가 판매 후, 폐기 전). 끈 경우 이전 단계와 같은 빈 기록을 돌려준다.
   * 결정 시점에 안 것(decision), 실행 결과(sold, revenue), 평가 전용 실제 할인 수요(evaluation)를 나누어 기록한다.
   */
  const runClosingDiscount = (day, today) => {
    if (!closingDiscount) return DISCOUNT_DISABLED;
    const expiringStock = inventory.getExpiringStock(day).quantities;
    let decided;
    const supported = typeof instance.decideDiscounts === 'function';
    if (supported) {
      const context = buildDiscountContext({
        day,
        observation: getObservation(scenario, day),
        inventory,
        expiringStock,
        today,
        history,
        orderHistory,
        discountHistory,
      });
      let raw;
      try {
        raw = instance.decideDiscounts(context);
      } catch (cause) {
        throw new StrategyDecisionError(`decideDiscounts 실행 중 오류: ${cause?.message ?? cause}`, { strategyId, day, cause });
      }
      // 모든 상품을 먼저 검증한 뒤에 판매한다.
      decided = validateDiscountDecision(raw, { expiring: expiringStock }, { strategyId, day }).discounts;
    } else {
      decided = byProduct(() => Object.freeze({ rate: 0, reason: '이 전략은 마감 할인 결정을 하지 않아 할인하지 않음.' }));
    }
    const required = scenario.discountDemand.days[day].requiredDiscounts;
    const sold = {};
    const revenue = {};
    const demand = {};
    const decision = {};
    for (const id of PRODUCT_IDS) {
      const { rate, reason } = decided[id];
      const price = rate > 0 ? discountedPrice(getProduct(id).unitPrice, rate) : null;
      decision[id] = Object.freeze({ rate, price, reason });
      demand[id] = countDiscountDemand(required[id], rate);
      sold[id] = rate > 0 ? inventory.sellExpiring(id, demand[id], day).sold : 0;
      revenue[id] = rate > 0 ? sold[id] * price : 0;
    }
    discountHistory.push(Object.freeze({ day, rates: byProduct((id) => decision[id].rate) }));
    return Object.freeze({
      enabled: true,
      supported,
      // 결정 시점에 안 것: 당일 만료 예정 재고, 상품별 할인율·할인 가격·이유
      expiring: expiringStock,
      decision: Object.freeze(decision),
      // 실행 결과 (공개 운영 기록에는 sold만 discountSold로 남는다)
      sold: Object.freeze(sold),
      revenue: Object.freeze(revenue),
      // 평가 전용: 선택한 할인율의 실제 할인 수요와 재고 부족으로 못 판 수량 (전략에 넘기지 않음)
      evaluation: Object.freeze({
        demand: Object.freeze(demand),
        unmet: byProduct((id) => demand[id] - sold[id]),
      }),
    });
  };

  // ── 개업 전(-1일차): 초기 재고 0, 발주만 ──
  const preOpeningObservation = getPreOpeningObservation(scenario);
  const preOpeningDecision = decideAndOrder('pre-opening', PRE_OPENING_DAY, preOpeningObservation);
  const cumulative = { revenue: 0, purchaseCost: preOpeningDecision.totalPurchaseCost };

  for (let day = 0; day <= lastDay; day++) {
    const scenarioDay = days[day];
    const openingStock = inventory.getStockByProduct();

    // 1. 전날 발주분 입고
    const receivedLots = inventory.receiveScheduledDeliveries(day);
    const received = byProduct((id) => receivedLots.filter((l) => l.productId === id).reduce((s, l) => s + l.receivedQuantity, 0));

    // 2. 단체 주문 (사전 예약이므로 매장 고객보다 먼저). 접수일, ID 순으로 처리한다.
    const dueOrders = groupOrders
      .filter((o) => o.dueDay === day)
      .sort((a, b) => a.announcedDay - b.announcedDay || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const groupResults = dueOrders.map((o) => {
      const r = inventory.sell(o.productId, o.quantity, day);
      return Object.freeze({
        id: o.id,
        productId: o.productId,
        announcedDay: o.announcedDay,
        quantity: o.quantity,
        delivered: r.sold,
        unmet: r.evaluation.unmet, // 내부 평가용. 미이행분은 다음 날로 넘기지 않는다.
      });
    });
    const groupDelivered = byProduct((id) => groupResults.filter((g) => g.productId === id).reduce((s, g) => s + g.delivered, 0));

    // 3. 일반 매장 고객 정가 판매
    const walkInSold = {};
    const walkInUnmet = {};
    const stockout = {};
    for (const id of PRODUCT_IDS) {
      const r = inventory.sell(id, scenarioDay.walkInDemand[id], day);
      walkInSold[id] = r.sold;
      walkInUnmet[id] = r.evaluation.unmet;
      // 관측 가능한 사실만: 정가 판매를 마쳤을 때 판매 가능한 재고가 0개인가
      stockout[id] = inventory.getSellableQuantity(id, day) === 0;
    }

    // 4. 마감 할인 (정가 판매와 재고 고갈 관측 뒤, 폐기 전)
    const discount = runClosingDiscount(
      day,
      Object.freeze({
        day,
        received,
        groupDelivered,
        sold: Object.freeze({ ...walkInSold }),
        stockout: Object.freeze({ ...stockout }),
      }),
    );

    // 5. 마감과 만료 재고 폐기
    const closed = inventory.closeDay(day);
    const closingStock = inventory.getStockByProduct();

    // 6. 당일 운영 결과 기록
    const environment = Object.freeze({
      dayOfWeek: scenarioDay.dayOfWeek,
      dayName: DAY_NAMES[scenarioDay.dayOfWeek],
      weather: scenarioDay.weather,
      isExamPeriod: scenarioDay.isExamPeriod,
      examPeriodName: scenarioDay.examPeriodName,
    });
    history.push(
      Object.freeze({
        day,
        ...environment,
        received,
        groupOrders: Object.freeze(
          groupResults.map((g) => Object.freeze({ id: g.id, productId: g.productId, quantity: g.quantity, delivered: g.delivered })),
        ),
        groupDelivered,
        sold: Object.freeze({ ...walkInSold }),
        discountSold: discount.sold,
        disposed: closed.disposed,
        closingStock,
        stockout: Object.freeze({ ...stockout }),
      }),
    );

    // 7. 다음 날 판매를 위한 발주 (마지막 날 제외)
    const decision = day < lastDay ? decideAndOrder('daily', day, getObservation(scenario, day)) : null;

    const revenue = byProduct(
      (id) => (groupDelivered[id] + walkInSold[id]) * getProduct(id).unitPrice + discount.revenue[id],
    );
    const purchaseCost = decision ? decision.purchaseCost : ZERO;
    const dayRevenue = PRODUCT_IDS.reduce((s, id) => s + revenue[id], 0);
    const dayCost = PRODUCT_IDS.reduce((s, id) => s + purchaseCost[id], 0);
    cumulative.revenue += dayRevenue;
    cumulative.purchaseCost += dayCost;

    dailyLog.push(
      Object.freeze({
        day,
        environment,
        stock: Object.freeze({
          opening: openingStock,
          received,
          groupDelivered,
          walkInSold: Object.freeze({ ...walkInSold }),
          discountSold: discount.sold,
          disposed: closed.disposed,
          closing: closingStock,
        }),
        receivedLots,
        groupOrders: Object.freeze(groupResults),
        walkIn: Object.freeze({
          demand: byProduct((id) => scenarioDay.walkInDemand[id]),
          sold: Object.freeze({ ...walkInSold }),
          unmet: Object.freeze({ ...walkInUnmet }),
        }),
        stockoutObserved: Object.freeze({ ...stockout }),
        discount,
        disposedLots: closed.lots,
        decision,
        finance: Object.freeze({
          revenue,
          purchaseCost,
          operatingProfit: byProduct((id) => revenue[id] - purchaseCost[id]),
          day: Object.freeze({ revenue: dayRevenue, purchaseCost: dayCost, operatingProfit: dayRevenue - dayCost }),
          cumulative: Object.freeze({
            revenue: cumulative.revenue,
            purchaseCost: cumulative.purchaseCost,
            operatingProfit: cumulative.revenue - cumulative.purchaseCost,
          }),
        }),
      }),
    );
  }

  const preOpening = Object.freeze({ day: PRE_OPENING_DAY, observation: preOpeningObservation, decision: preOpeningDecision });
  return deepFreeze({
    strategy: { id: def.id, name: def.name },
    durationDays: days.length,
    ...(closingDiscount ? { closingDiscount: true } : {}),
    preOpening,
    dailyLog,
    publicLog: closingDiscount ? { history, orderHistory, discountHistory } : { history, orderHistory },
    metrics: computeMetrics({ preOpening, dailyLog }),
  });
}

/**
 * 여러 전략을 같은 시나리오로 운영한다. 전략마다 재고, 운영 기록, 인스턴스를 따로 만든다.
 * @param {{ scenario: object, strategies: object[] }} options
 */
export function runComparison({ scenario, strategies, closingDiscount = false } = {}) {
  if (!Array.isArray(strategies) || strategies.length === 0) {
    throw new TypeError('비교할 전략 정의 목록이 필요합니다.');
  }
  const ids = strategies.map((s) => validateStrategyDefinition(s).id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) throw new StrategyDecisionError(`전략 id가 중복되었습니다: ${dup}`);
  if (typeof closingDiscount !== 'boolean') throw new TypeError(`closingDiscount는 true 또는 false여야 합니다: ${String(closingDiscount)}`);
  assertScenario(scenario, { closingDiscount });
  return Object.freeze({
    durationDays: scenario.days.length,
    results: Object.freeze(strategies.map((strategy) => runSimulation({ scenario, strategy, closingDiscount }))),
  });
}
