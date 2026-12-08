/**
 * 시뮬레이션 환경 설정 (공개 정보)
 *
 * 이 모듈에는 카페 운영자(전략, 에이전트)가 알아도 되는 정보만 둔다.
 * 운영 기간, 학사일정(시험기간), 요일, 날씨 종류와 발생 확률, 예보 설정이 여기에 해당한다.
 * 날씨별 수요 배율처럼 수요 생성 공식에 속하는 값은 src/sim/demandModel.js에만 둔다.
 * 시나리오를 다시 만들 수 있는 시드는 src/sim/seed.js(비공개)에만 두고, 여기서는 다루지 않는다.
 *
 * 초기 운영자금과 사용자의 직접 발주 기능은 이 시뮬레이터 범위에서 제외한다.
 */
import { PRODUCT_IDS } from './products.js';

export const CAFE_NAME = '가상의 대학가 카페';

/** 선택 가능한 운영 기간(일) */
export const DURATION_OPTIONS = Object.freeze([30, 60, 90]);
export const DEFAULT_DURATION_DAYS = 60;

/** 요일 (day 0 = 학기 첫날 월요일) */
export const DAY_NAMES = Object.freeze(['월', '화', '수', '목', '금', '토', '일']);
export const START_DAY_OF_WEEK = 0;

/**
 * 가상 학사일정의 시험기간 (0부터 세는 운영일, 양 끝 포함).
 * 4주차(중간고사)는 30일 운영에도 들어가고, 12주차(기말고사)는 90일 운영에만 들어간다.
 */
export const EXAM_PERIODS = Object.freeze([
  Object.freeze({ name: '중간고사', startDay: 21, endDay: 27 }),
  Object.freeze({ name: '기말고사', startDay: 77, endDay: 83 }),
]);

/**
 * 날씨 종류와 발생 확률 (실제 통계가 아닌 시뮬레이션용 가정)
 * 수요 배율은 수요 생성 공식에 속하므로 src/sim/demandModel.js에 있다.
 */
export const WEATHER_TYPES = Object.freeze([
  Object.freeze({ id: 'sunny', name: '맑음', probability: 0.5 }),
  Object.freeze({ id: 'cloudy', name: '흐림', probability: 0.25 }),
  Object.freeze({ id: 'rain', name: '비', probability: 0.2 }),
  Object.freeze({ id: 'storm', name: '폭우', probability: 0.05 }),
]);
export const WEATHER_IDS = Object.freeze(WEATHER_TYPES.map((w) => w.id));

/** 날씨 예보 정확도. 예보 오류는 아직 구현하지 않아 1(100%)만 허용한다. */
export const FORECAST_ACCURACY = 1;
/** 오늘 이후 며칠까지 예보를 공개하는지 */
export const FORECAST_HORIZON_DAYS = 2;

/**
 * 운영일의 요일(0=월 … 6=일)을 구한다. 개업 전 날짜(음수)도 지원한다. 예: -1일차 = 일요일(6)
 * @param {number} day 0부터 세는 운영일 (정수, 음수 가능)
 */
export function getDayOfWeek(day, startDayOfWeek = START_DAY_OF_WEEK) {
  if (!Number.isInteger(day) || !Number.isInteger(startDayOfWeek)) {
    throw new RangeError(`운영일과 시작 요일은 정수여야 합니다: ${day}, ${startDayOfWeek}`);
  }
  // JavaScript의 %는 음수에서 음수를 돌려주므로 0~6 범위로 다시 맞춘다.
  return (((startDayOfWeek + day) % 7) + 7) % 7;
}

/** @param {number} dayOfWeek */
export function isWeekend(dayOfWeek) {
  return dayOfWeek === 5 || dayOfWeek === 6;
}

/**
 * @param {number} day
 * @returns {{ name: string, startDay: number, endDay: number } | null}
 */
export function getExamPeriod(day) {
  return EXAM_PERIODS.find((p) => day >= p.startDay && day <= p.endDay) ?? null;
}

/**
 * 공개 환경 설정 객체를 만든다. 시드는 받지도, 담지도 않는다.
 * @param {{ durationDays?: number }} [options]
 */
export function createSimulationConfig(options = {}) {
  const unknown = Object.keys(options).filter((key) => key !== 'durationDays');
  if (unknown.length > 0) {
    throw new TypeError(`공개 환경 설정에서 지원하지 않는 항목입니다: ${unknown.join(', ')}`);
  }
  const { durationDays = DEFAULT_DURATION_DAYS } = options;
  if (!DURATION_OPTIONS.includes(durationDays)) {
    throw new RangeError(`운영 기간은 ${DURATION_OPTIONS.join(', ')}일 중 하나여야 합니다: ${durationDays}`);
  }
  return Object.freeze({
    cafeName: CAFE_NAME,
    durationDays,
    startDayOfWeek: START_DAY_OF_WEEK,
    initialInventory: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]))),
    forecastAccuracy: FORECAST_ACCURACY,
    forecastHorizonDays: FORECAST_HORIZON_DAYS,
  });
}
