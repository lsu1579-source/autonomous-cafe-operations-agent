/**
 * 고객 수요 모델 (비공개: 시뮬레이터와 평가 시스템 전용)
 *
 * ⚠️ 발주 전략(src/strategies/)과 에이전트(src/agent/)는 이 모듈을 import하면 안 된다.
 *    실제 잠재 수요와 배율은 공개 관측 정보(src/sim/observation.js)로만 간접적으로 드러난다.
 *    tests/informationAccess.test.js가 이 규칙을 검사한다.
 *
 * 일일 매장 수요(개):
 *   기대 수요 = 기본 수요 × 요일 배율 × 날씨 배율 × 시험기간 배율
 *   실현 수요 = round(max(0, 기대 수요 × (1 + 변동계수 × z))),  z ~ N(0,1)을 ±3으로 자름
 * 일일 총 수요 = 실현 매장 수요 + 그날 납품하는 단체 주문 수량
 *
 * 모든 수치는 실제 통계가 아닌 시뮬레이션용 가정이다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { WEATHER_IDS } from '../config/simulation.js';

/**
 * 상품별 기본 수요(평일 평균 요일·맑음·비시험기간 기준 하루 평균 개수)와 변동계수(cv)
 * - 쿠키: 가장 싸고 음료와 함께 사는 간식이라 판매량이 가장 많다. 변동은 중간.
 * - 샌드위치: 점심 식사 대용. 수요가 많고 매일 비슷해 변동이 작다.
 * - 베이글: 아침 식사 대용. 샌드위치보다 조금 적고 변동이 작다.
 * - 푸딩: 디저트라 수요가 적고 기분에 따라 달라 변동이 크다.
 * - 조각 케이크: 가장 비싼 디저트라 수요가 가장 적고 변동이 가장 크다 (cv 상한 1/3에 가까운 0.33).
 */
export const DEMAND_PROFILES = Object.freeze({
  sandwich: Object.freeze({ baseDemand: 20, cv: 0.2 }),
  bagel: Object.freeze({ baseDemand: 16, cv: 0.2 }),
  cake: Object.freeze({ baseDemand: 8, cv: 0.33 }),
  pudding: Object.freeze({ baseDemand: 10, cv: 0.3 }),
  cookie: Object.freeze({ baseDemand: 24, cv: 0.25 }),
});

/**
 * 정규분포 변동을 자르는 한계(표준편차 배수). 비정상적인 극단 수요를 막는다.
 * 변동계수(cv)는 1/NOISE_LIMIT 이하로 제한한다. 그러면 (1 + cv × z) ≥ 0이 되어 0 아래로 잘리는 일이
 * 생기지 않고, 대칭으로 자른 변동이라 평균 수요가 기대 수요와 같게 유지된다.
 */
export const NOISE_LIMIT = 3;

/**
 * 요일 배율 (월~일). 대학가는 수업이 있는 평일에 손님이 많고 주말에 크게 줄어든다.
 * 화·수는 수업이 가장 많고, 금요일 오후와 주말은 학생이 캠퍼스를 떠난다.
 * 평일 평균은 1.05, 주 평균은 약 0.93이다.
 * 상품마다 달리 하지 않은 이유: 요일 효과는 유동 인구 자체의 변화라서 모든 상품에 같이 작용한다고 가정했다.
 */
export const DAY_OF_WEEK_MULTIPLIERS = Object.freeze([1.05, 1.1, 1.1, 1.05, 0.95, 0.7, 0.6]);

/** 날씨 배율 (요구사항 표의 가정값). 모든 상품에 같이 적용한다. */
export const WEATHER_MULTIPLIERS = Object.freeze({
  sunny: 1.0,
  cloudy: 0.95,
  rain: 0.8,
  storm: 0.65,
});

/**
 * 시험기간 배율 (상품별)
 * - 샌드위치·베이글: 도서관에 머무는 시간이 늘어 간편식 수요 증가
 * - 쿠키: 공부하며 먹는 간식이라 가장 크게 증가
 * - 푸딩: 큰 변화 없음
 * - 조각 케이크: 모임·여유 소비가 줄어 감소
 */
export const EXAM_MULTIPLIERS = Object.freeze({
  sandwich: 1.25,
  bagel: 1.2,
  cake: 0.85,
  pudding: 1.0,
  cookie: 1.3,
});

/**
 * 사전 접수 단체 주문 (학과 행사, 스터디, 동아리 모임 등)
 * - 하루 최대 1건, 평일 10% / 주말 4% 확률로 발생
 * - 납품일 2~4일 전에 접수되므로 운영자는 그 시점부터 알 수 있다.
 * - 상품은 가중치로 고르고, 수량은 상품별 범위에서 균등하게 고른다.
 */
export const GROUP_ORDER_SETTINGS = Object.freeze({
  weekdayProbability: 0.1,
  weekendProbability: 0.04,
  leadDays: Object.freeze({ min: 2, max: 4 }),
  productWeights: Object.freeze({ sandwich: 0.35, bagel: 0.25, cake: 0.1, pudding: 0.05, cookie: 0.25 }),
  quantityRanges: Object.freeze({
    sandwich: Object.freeze({ min: 10, max: 20 }),
    bagel: Object.freeze({ min: 10, max: 20 }),
    cake: Object.freeze({ min: 4, max: 8 }),
    pudding: Object.freeze({ min: 6, max: 12 }),
    cookie: Object.freeze({ min: 15, max: 30 }),
  }),
});

/**
 * 조건별 기대 매장 수요(실수)를 계산한다.
 * @param {string} productId
 * @param {{ dayOfWeek: number, weather: string, isExamPeriod: boolean }} conditions
 */
export function computeExpectedDemand(productId, { dayOfWeek, weather, isExamPeriod }) {
  const profile = DEMAND_PROFILES[productId];
  if (!profile) throw new Error(`알 수 없는 상품 id: ${productId}`);
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
    throw new RangeError(`잘못된 요일: ${dayOfWeek}`);
  }
  if (!(weather in WEATHER_MULTIPLIERS)) throw new Error(`알 수 없는 날씨: ${weather}`);
  return (
    profile.baseDemand *
    DAY_OF_WEEK_MULTIPLIERS[dayOfWeek] *
    WEATHER_MULTIPLIERS[weather] *
    (isExamPeriod ? EXAM_MULTIPLIERS[productId] : 1)
  );
}

/**
 * 기대 수요에 무작위 변동을 더해 실현 매장 수요(0 이상 정수)를 만든다.
 * @param {number} expected
 * @param {number} cv
 * @param {number} z 표준정규 난수 (이미 잘린 값)
 */
export function realizeDemand(expected, cv, z) {
  const clampedZ = Math.max(-NOISE_LIMIT, Math.min(NOISE_LIMIT, z));
  const value = Math.round(expected * (1 + cv * clampedZ));
  return Math.max(0, value);
}

/** 모듈 로드 시 설정 일관성을 검사한다. */
function assertModelConsistency() {
  const errors = [];
  for (const id of PRODUCT_IDS) {
    const p = DEMAND_PROFILES[id];
    if (!p || !(p.baseDemand > 0) || !(p.cv >= 0 && p.cv * NOISE_LIMIT <= 1)) {
      errors.push(`${id}: 수요 프로필 오류`);
    }
    if (!(EXAM_MULTIPLIERS[id] > 0)) errors.push(`${id}: 시험기간 배율 오류`);
    if (!GROUP_ORDER_SETTINGS.quantityRanges[id]) errors.push(`${id}: 단체 주문 수량 범위 없음`);
    if (!(id in GROUP_ORDER_SETTINGS.productWeights)) errors.push(`${id}: 단체 주문 가중치 없음`);
  }
  for (const w of WEATHER_IDS) {
    if (!(WEATHER_MULTIPLIERS[w] > 0)) errors.push(`${w}: 날씨 배율 오류`);
  }
  if (DAY_OF_WEEK_MULTIPLIERS.length !== 7) errors.push('요일 배율은 7개여야 합니다.');
  if (errors.length) throw new Error(`수요 모델 설정 오류:\n${errors.join('\n')}`);
}
assertModelConsistency();
