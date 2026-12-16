/**
 * 모델·전략 설명 화면용 정보 (DOM 비의존)
 *
 * 값을 다시 정의하지 않고 기존 설정 모듈에서 읽는다.
 * - 공개 설정: 상품(가격·보관기한), 운영 기간·요일·시험기간·날씨 확률, 개업 전 참고 판매량, 마감 할인 공개 가정
 * - 시뮬레이터 내부 수요 모형(src/sim/demandModel.js): 실제 수요를 만드는 배율. 화면에서 모형을 설명하려고 읽을 뿐이며,
 *   전략과 에이전트는 이 값을 직접 받지 않는다(운영 엔진이 관측 정보만 넘긴다).
 */
import { PRODUCTS } from '../config/products.js';
import { DAY_NAMES, DURATION_OPTIONS, EXAM_PERIODS, WEATHER_TYPES, FORECAST_HORIZON_DAYS } from '../config/simulation.js';
import { OPENING_PLAN, OPENING_REFERENCE_SALES } from '../config/operations.js';
import { DISCOUNT_CUSTOMER_MODEL, DISCOUNT_RATE_OPTIONS, discountedPrice } from '../config/discount.js';
import { DAY_OF_WEEK_MULTIPLIERS, DEMAND_PROFILES, EXAM_MULTIPLIERS, GROUP_ORDER_SETTINGS, WEATHER_MULTIPLIERS } from '../sim/demandModel.js';

export function productInfo() {
  return Object.freeze(
    PRODUCTS.map((p) =>
      Object.freeze({
        id: p.id,
        name: p.name,
        unitCost: p.unitCost,
        unitPrice: p.unitPrice,
        margin: p.unitPrice - p.unitCost,
        shelfLifeDays: p.shelfLifeDays,
        referenceSales: OPENING_REFERENCE_SALES[p.id],
        purchaseRate: OPENING_PLAN.purchaseRates[p.id],
        baseDemand: DEMAND_PROFILES[p.id].baseDemand,
        cv: DEMAND_PROFILES[p.id].cv,
        examMultiplier: EXAM_MULTIPLIERS[p.id],
        discountMeanCustomers: DISCOUNT_CUSTOMER_MODEL.meanCustomers[p.id],
        discountPrices: Object.freeze(DISCOUNT_RATE_OPTIONS.filter((r) => r > 0).map((r) => Object.freeze({ rate: r, price: discountedPrice(p.unitPrice, r) }))),
      }),
    ),
  );
}

export function environmentInfo() {
  return Object.freeze({
    durationOptions: DURATION_OPTIONS,
    expectedDailyVisitors: OPENING_PLAN.expectedDailyVisitors,
    dayOfWeek: Object.freeze(DAY_NAMES.map((name, i) => Object.freeze({ name, multiplier: DAY_OF_WEEK_MULTIPLIERS[i] }))),
    weather: Object.freeze(WEATHER_TYPES.map((w) => Object.freeze({ id: w.id, name: w.name, probability: w.probability, multiplier: WEATHER_MULTIPLIERS[w.id] }))),
    forecastHorizonDays: FORECAST_HORIZON_DAYS,
    examPeriods: EXAM_PERIODS,
    groupOrders: GROUP_ORDER_SETTINGS,
    discount: Object.freeze({ rateOptions: DISCOUNT_RATE_OPTIONS, maxRequiredDiscount: DISCOUNT_CUSTOMER_MODEL.maxRequiredDiscount }),
  });
}
