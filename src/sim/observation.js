/**
 * 공개 관측 정보 (발주 전략과 에이전트가 사용할 수 있는 유일한 시나리오 창구)
 *
 * 시나리오에서 운영자가 현실적으로 알 수 있는 정보만 새 객체로 복사해 돌려준다.
 * - 오늘 날짜, 요일, 시험기간 여부 (학사일정은 공개 정보)
 * - 오늘부터 forecastHorizonDays일 뒤까지의 날씨 예보 (현재 정확도 100%)
 * - 오늘까지 접수된, 아직 납품하지 않은 단체 주문 (개업 전에 접수된 주문은 접수일이 음수)
 *
 * 실제 수요, 기대 수요, 수요 배율, 아직 접수되지 않은 단체 주문은 절대 포함하지 않는다.
 * 과거 판매량처럼 운영 결과로 얻는 정보는 이후 운영 엔진 단계에서 따로 제공한다.
 */
import { DAY_NAMES } from '../config/simulation.js';

/**
 * @param {{ config: any, days: any[], groupOrders: any[] }} scenario
 * @param {number} day 0부터 세는 운영일
 */
export function getObservation(scenario, day) {
  const { config, days, groupOrders } = scenario;
  if (!Number.isInteger(day) || day < 0 || day >= days.length) {
    throw new RangeError(`운영일 범위를 벗어났습니다: ${day}`);
  }
  if (config.forecastAccuracy !== 1) {
    throw new Error('예보 오류 기능은 아직 구현되지 않았습니다.');
  }
  const today = days[day];
  const lastForecastDay = Math.min(days.length - 1, day + config.forecastHorizonDays);
  const weatherForecast = [];
  for (let d = day; d <= lastForecastDay; d++) {
    weatherForecast.push(Object.freeze({ day: d, weather: days[d].weather }));
  }
  const knownGroupOrders = groupOrders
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

  return Object.freeze({
    day,
    durationDays: days.length,
    dayOfWeek: today.dayOfWeek,
    dayName: DAY_NAMES[today.dayOfWeek],
    isExamPeriod: today.isExamPeriod,
    examPeriodName: today.examPeriodName,
    weatherForecast: Object.freeze(weatherForecast),
    knownGroupOrders: Object.freeze(knownGroupOrders),
  });
}
