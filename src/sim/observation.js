/**
 * 공개 관측 정보 (발주 전략과 에이전트가 사용할 수 있는 유일한 시나리오 창구)
 *
 * 시나리오에서 운영자가 현실적으로 알 수 있는 정보만 새 객체로 복사해 돌려준다.
 * - 오늘 날짜, 요일, 시험기간 여부 (학사일정은 공개 정보)
 * - 오늘부터 forecastHorizonDays일 뒤까지의 날씨 예보 (현재 정확도 100%)
 * - 오늘까지 접수된, 아직 납품하지 않은 단체 주문 (개업 전에 접수된 주문은 접수일이 음수)
 *
 * 실제 수요, 기대 수요, 수요 배율, 아직 접수되지 않은 단체 주문은 절대 포함하지 않는다.
 * 과거 판매량처럼 운영 결과로 얻는 정보는 운영 엔진(src/sim/engine.js)이 공개 운영 기록으로 따로 제공한다.
 *
 * 개업 전(-1일차) 관측은 getPreOpeningObservation으로 얻는다. 형태는 일별 관측과 같다.
 */
import { DAY_NAMES, getDayOfWeek, getExamPeriod } from '../config/simulation.js';
import { PRE_OPENING_DAY } from './inventory.js';

/** 관측 시점(day)까지 접수되었고 아직 납품일이 지나지 않은 단체 주문 (공개 필드만 복사) */
function knownGroupOrdersAt(groupOrders, day) {
  return groupOrders
    .filter((o) => o.announcedDay <= day && o.dueDay >= day)
    .map((o) =>
      Object.freeze({
        id: o.id,
        productId: o.productId,
        quantity: o.quantity,
        dueDay: o.dueDay,
        announcedDay: o.announcedDay,
      }),
    );
}

/** day부터 forecastHorizonDays일 뒤까지, 운영 기간(0 ~ 마지막 날) 안의 날씨 예보 */
function forecastFrom(config, days, day) {
  if (config.forecastAccuracy !== 1) {
    throw new Error('예보 오류 기능은 아직 구현되지 않았습니다.');
  }
  const forecast = [];
  const last = Math.min(days.length - 1, day + config.forecastHorizonDays);
  for (let d = Math.max(0, day); d <= last; d++) forecast.push(Object.freeze({ day: d, weather: days[d].weather }));
  return Object.freeze(forecast);
}

/**
 * @param {{ config: any, days: any[], groupOrders: any[] }} scenario
 * @param {number} day 0부터 세는 운영일
 */
export function getObservation(scenario, day) {
  const { config, days, groupOrders } = scenario;
  if (!Number.isInteger(day) || day < 0 || day >= days.length) {
    throw new RangeError(`운영일 범위를 벗어났습니다: ${day}`);
  }
  const today = days[day];
  const weatherForecast = forecastFrom(config, days, day);
  const knownGroupOrders = knownGroupOrdersAt(groupOrders, day);

  return Object.freeze({
    day,
    durationDays: days.length,
    dayOfWeek: today.dayOfWeek,
    dayName: DAY_NAMES[today.dayOfWeek],
    isExamPeriod: today.isExamPeriod,
    examPeriodName: today.examPeriodName,
    weatherForecast,
    knownGroupOrders: Object.freeze(knownGroupOrders),
  });
}

/**
 * 개업 전(-1일차 마감 시점) 관측 정보. 모든 전략과 에이전트가 똑같이 받는다.
 * - 날씨 예보: -1일차 기준 forecastHorizonDays일 뒤까지 중 운영 기간 안의 날(기본 설정에서는 0~1일차)
 * - 단체 주문: -1일차까지 접수된 주문만(접수일 ≤ -1). 0일차 이후 접수되는 주문은 포함하지 않는다.
 * - 판매 기록은 없다(운영 엔진이 빈 기록을 넘긴다).
 * @param {{ config: any, days: any[], groupOrders: any[] }} scenario
 */
export function getPreOpeningObservation(scenario) {
  const { config, days, groupOrders } = scenario;
  const day = PRE_OPENING_DAY;
  const dayOfWeek = getDayOfWeek(day, config.startDayOfWeek);
  const examPeriod = getExamPeriod(day);
  return Object.freeze({
    day,
    durationDays: days.length,
    dayOfWeek,
    dayName: DAY_NAMES[dayOfWeek],
    isExamPeriod: examPeriod !== null,
    examPeriodName: examPeriod ? examPeriod.name : null,
    weatherForecast: forecastFrom(config, days, day),
    knownGroupOrders: Object.freeze(knownGroupOrdersAt(groupOrders, day)),
  });
}
