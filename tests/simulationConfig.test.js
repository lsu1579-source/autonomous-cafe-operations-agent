import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as publicConfigModule from '../src/config/simulation.js';
import {
  DURATION_OPTIONS,
  DEFAULT_DURATION_DAYS,
  WEATHER_TYPES,
  EXAM_PERIODS,
  createSimulationConfig,
  getDayOfWeek,
  getExamPeriod,
  isWeekend,
} from '../src/config/simulation.js';
import { PRODUCT_IDS } from '../src/config/products.js';

test('운영 기간은 30/60/90일 중 선택하며 기본값은 60일이다', () => {
  assert.deepEqual([...DURATION_OPTIONS], [30, 60, 90]);
  assert.equal(DEFAULT_DURATION_DAYS, 60);
  assert.equal(createSimulationConfig().durationDays, 60);
  for (const d of [30, 60, 90]) assert.equal(createSimulationConfig({ durationDays: d }).durationDays, d);
  for (const d of [0, 45, 100, '60']) {
    assert.throws(() => createSimulationConfig({ durationDays: d }), RangeError);
  }
});

test('초기 재고는 모든 상품 0개이고, 운영자금 항목은 없다', () => {
  const config = createSimulationConfig();
  assert.deepEqual(Object.keys(config.initialInventory), [...PRODUCT_IDS]);
  assert.ok(Object.values(config.initialInventory).every((q) => q === 0));
  for (const key of Object.keys(config)) assert.doesNotMatch(key, /cash|capital|fund|budget|balance/i);
  assert.ok(Object.isFrozen(config));
});

test('날씨 예보 정확도는 100%다', () => {
  assert.equal(createSimulationConfig().forecastAccuracy, 1);
});

test('공개 환경 설정에는 시드가 없고, 시드를 받지도 않는다', () => {
  // 모듈이 내보내는 이름과 설정 객체의 키 어디에도 시드가 없다.
  for (const name of Object.keys(publicConfigModule)) assert.doesNotMatch(name, /seed/i);
  const config = createSimulationConfig();
  for (const key of Object.keys(config)) assert.doesNotMatch(key, /seed/i);
  assert.ok(!JSON.stringify(config).includes('20260301'));
  // 시드나 알 수 없는 항목을 넘기면 거부한다.
  assert.throws(() => createSimulationConfig({ seed: 42 }), TypeError);
  assert.throws(() => createSimulationConfig({ durationDays: 60, seed: 'abc' }), TypeError);
  assert.throws(() => createSimulationConfig({ unknownOption: true }), TypeError);
});

test('날씨 종류와 발생 확률은 요구사항과 같고 합이 1이다', () => {
  assert.deepEqual(
    WEATHER_TYPES.map((w) => [w.id, w.name, w.probability]),
    [
      ['sunny', '맑음', 0.5],
      ['cloudy', '흐림', 0.25],
      ['rain', '비', 0.2],
      ['storm', '폭우', 0.05],
    ],
  );
  const sum = WEATHER_TYPES.reduce((a, w) => a + w.probability, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
});

test('요일: day 0은 월요일이고 7일 주기로 반복된다', () => {
  assert.equal(getDayOfWeek(0), 0);
  assert.equal(getDayOfWeek(5), 5);
  assert.equal(getDayOfWeek(7), 0);
  assert.equal(isWeekend(getDayOfWeek(5)), true);
  assert.equal(isWeekend(getDayOfWeek(6)), true);
  assert.equal(isWeekend(getDayOfWeek(4)), false);
});

test('회귀: 개업 전(음수) 날짜의 요일도 0~6으로 계산한다', () => {
  assert.equal(getDayOfWeek(-1), 6, '-1일차(개업 전날)는 일요일');
  assert.equal(getDayOfWeek(-2), 5, '-2일차는 토요일');
  assert.equal(getDayOfWeek(-7), 0);
  assert.equal(getDayOfWeek(-8), 6);
  assert.equal(getDayOfWeek(-1000), ((-1000 % 7) + 7) % 7);
  assert.equal(isWeekend(getDayOfWeek(-1)), true);
  for (let d = -30; d <= 30; d++) {
    const dow = getDayOfWeek(d);
    assert.ok(Number.isInteger(dow) && dow >= 0 && dow <= 6, `day ${d}: ${dow}`);
    assert.equal(getDayOfWeek(d + 7), dow, '7일 주기');
  }
  assert.equal(getDayOfWeek(-1, 2), 1, '시작 요일이 수요일이면 전날은 화요일');
  for (const bad of [0.5, NaN, '1']) assert.throws(() => getDayOfWeek(bad), RangeError);
});

test('시험기간은 기간 안에서만 반환되고 30일 운영에도 포함된다', () => {
  assert.equal(getExamPeriod(20), null);
  assert.equal(getExamPeriod(21).name, '중간고사');
  assert.equal(getExamPeriod(27).name, '중간고사');
  assert.equal(getExamPeriod(28), null);
  assert.equal(getExamPeriod(80).name, '기말고사');
  assert.ok(EXAM_PERIODS[0].endDay < 30);
});
