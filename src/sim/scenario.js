/**
 * 수요 시나리오 생성기 (비공개: 시뮬레이터와 평가 시스템 전용)
 *
 * 시뮬레이션을 시작하기 전에 운영 기간 전체의 날씨, 단체 주문, 실제 수요를 한 번에 만든다.
 * 모든 전략과 에이전트는 같은 시나리오 객체로 평가되므로, 전략의 행동이나 난수 사용 방식이
 * 고객 수요를 바꿀 수 없다.
 *
 * 난수 스트림은 용도별로 나누고 하루에 쓰는 난수 개수를 고정했다.
 * - weather: 하루 1회
 * - groupOrders: 하루 4회 (발생 여부, 상품, 수량, 접수 시점) — 발생하지 않아도 모두 소비
 * - demand: 하루 상품당 2회 (정규분포 1개)
 * 그래서 같은 시드의 30일 시나리오는 60일·90일 시나리오의 앞부분과 정확히 같다.
 *
 * 마감 할인 고객(discountDemand)은 discountDemand.js가 날짜별 전용 스트림으로 따로 만든다.
 * 기존 스트림(weather, groupOrders, demand)과 독립이라 기존 항목(days, groupOrders)의 값은 할인 기능과 무관하게 같다.
 *
 * ⚠️ 발주 전략과 에이전트는 이 모듈을 import하면 안 된다. 공개 정보는 observation.js로 얻는다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import {
  WEATHER_TYPES,
  createSimulationConfig,
  getDayOfWeek,
  getExamPeriod,
  isWeekend,
} from '../config/simulation.js';
import { deriveRng } from './random.js';
import { resolveSeed } from './seed.js';
import { generateDiscountDemand } from './discountDemand.js';
import {
  DEMAND_PROFILES,
  GROUP_ORDER_SETTINGS,
  NOISE_LIMIT,
  computeExpectedDemand,
  realizeDemand,
} from './demandModel.js';

/**
 * 난수 하나로 날씨를 고른다.
 * @param {{ weighted: Function }} rng
 * @returns {string}
 */
export function sampleWeather(rng) {
  return rng.weighted(
    WEATHER_TYPES.map((w) => w.id),
    WEATHER_TYPES.map((w) => w.probability),
  );
}

function deepFreeze(obj) {
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) deepFreeze(value);
  }
  return Object.freeze(obj);
}

/**
 * 단체 주문 ID. 공개되는 납품일만으로 만들어, ID에서 다른 주문(특히 아직 접수되지 않은 주문)에 관한
 * 정보를 알 수 없게 한다. 단체 주문은 하루 최대 1건이므로 납품일로 유일하게 구분된다.
 * @param {number} dueDay
 */
export function groupOrderId(dueDay) {
  return `G-D${String(dueDay).padStart(3, '0')}`;
}

/**
 * 운영 기간 전체의 수요 시나리오를 만든다. 결과는 깊게 고정(deep freeze)되어 변경할 수 없다.
 * 시드는 공개 환경 설정(config)이 아니라 시나리오의 비공개 항목(seed)에만 담는다.
 * @param {{ durationDays?: number, seed?: string | number }} [options]
 */
export function generateScenario(options = {}) {
  const { seed: seedOption, ...configOptions } = options;
  const seed = resolveSeed(seedOption);
  const config = createSimulationConfig(configOptions);
  const { durationDays, startDayOfWeek } = config;

  const weatherRng = deriveRng(seed, 'weather');
  const groupRng = deriveRng(seed, 'groupOrders');
  const demandRng = deriveRng(seed, 'demand');

  const groupProducts = Object.keys(GROUP_ORDER_SETTINGS.productWeights);
  const groupWeights = groupProducts.map((id) => GROUP_ORDER_SETTINGS.productWeights[id]);

  const days = [];
  const groupOrders = [];

  for (let day = 0; day < durationDays; day++) {
    const dayOfWeek = getDayOfWeek(day, startDayOfWeek);
    const examPeriod = getExamPeriod(day);
    const isExamPeriod = examPeriod !== null;
    const weather = sampleWeather(weatherRng);

    // 단체 주문: 발생 여부와 관계없이 난수 4개를 항상 소비한다.
    const uOccur = groupRng.next();
    const productId = groupRng.weighted(groupProducts, groupWeights);
    const uQty = groupRng.next();
    const uLead = groupRng.next();
    const probability = isWeekend(dayOfWeek)
      ? GROUP_ORDER_SETTINGS.weekendProbability
      : GROUP_ORDER_SETTINGS.weekdayProbability;
    const dayGroupOrders = [];
    if (uOccur < probability) {
      const range = GROUP_ORDER_SETTINGS.quantityRanges[productId];
      const { min: leadMin, max: leadMax } = GROUP_ORDER_SETTINGS.leadDays;
      const quantity = range.min + Math.floor(uQty * (range.max - range.min + 1));
      const leadDays = leadMin + Math.floor(uLead * (leadMax - leadMin + 1));
      const order = {
        id: groupOrderId(day),
        productId,
        quantity,
        dueDay: day,
        // 접수일은 음수일 수 있다 (-1 = 개업 하루 전 접수). 개업 전 접수와 0일차 접수를 구분하기 위해
        // 0으로 올리지 않고 그대로 둔다. 관측 정보는 '접수일 ≤ 관측 시점'인 주문만 공개한다.
        announcedDay: day - leadDays,
      };
      groupOrders.push(order);
      dayGroupOrders.push(order);
    }

    const expectedWalkIn = {};
    const walkInDemand = {};
    const groupDemand = {};
    const totalDemand = {};
    for (const id of PRODUCT_IDS) {
      const expected = computeExpectedDemand(id, { dayOfWeek, weather, isExamPeriod });
      const z = demandRng.normal(NOISE_LIMIT);
      expectedWalkIn[id] = expected;
      walkInDemand[id] = realizeDemand(expected, DEMAND_PROFILES[id].cv, z);
      groupDemand[id] = dayGroupOrders
        .filter((o) => o.productId === id)
        .reduce((sum, o) => sum + o.quantity, 0);
      totalDemand[id] = walkInDemand[id] + groupDemand[id];
    }

    days.push({
      day,
      dayOfWeek,
      isExamPeriod,
      examPeriodName: examPeriod ? examPeriod.name : null,
      weather,
      expectedWalkIn,
      walkInDemand,
      groupDemand,
      totalDemand,
      groupOrderIds: dayGroupOrders.map((o) => o.id),
    });
  }

  // 마감 할인 잠재 고객 (비공개). 기존 항목을 만든 뒤 독립 스트림으로 생성한다.
  const discountDemand = generateDiscountDemand(seed, durationDays);

  return deepFreeze({ seed, config, days, groupOrders, discountDemand });
}
