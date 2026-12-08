import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS } from '../src/config/products.js';
import { WEATHER_TYPES, isWeekend } from '../src/config/simulation.js';
import { createRng } from '../src/sim/random.js';
import {
  DEMAND_PROFILES,
  DAY_OF_WEEK_MULTIPLIERS,
  WEATHER_MULTIPLIERS,
  EXAM_MULTIPLIERS,
  GROUP_ORDER_SETTINGS,
  NOISE_LIMIT,
  computeExpectedDemand,
  realizeDemand,
} from '../src/sim/demandModel.js';
import { generateScenario, sampleWeather } from '../src/sim/scenario.js';

// 여러 시드의 90일 시나리오를 한 번만 만들어 통계 테스트에 재사용한다.
const SEEDS = Array.from({ length: 300 }, (_, i) => `stat-${i}`);
const MANY = SEEDS.map((seed) => generateScenario({ seed, durationDays: 90 }));
const ALL_DAYS = MANY.flatMap((s) => s.days);
const BASE = { dayOfWeek: 0, weather: 'sunny', isExamPeriod: false };

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// ── 재현성과 변동 ──────────────────────────────────────────

test('같은 시드는 같은 날씨, 단체 주문, 수요를 만든다', () => {
  for (const durationDays of [30, 60, 90]) {
    assert.deepEqual(generateScenario({ seed: 42, durationDays }), generateScenario({ seed: 42, durationDays }));
  }
  assert.deepEqual(generateScenario({ seed: 'abc' }), generateScenario({ seed: 'abc' }));
});

test('다른 시드는 다른 시나리오를 만든다', () => {
  const a = generateScenario({ seed: 1 });
  const b = generateScenario({ seed: 2 });
  assert.notDeepEqual(a.days.map((d) => d.weather), b.days.map((d) => d.weather));
  assert.notDeepEqual(a.days.map((d) => d.totalDemand), b.days.map((d) => d.totalDemand));
  const distinct = new Set(MANY.slice(0, 50).map((s) => JSON.stringify(s.days.map((d) => d.totalDemand))));
  assert.equal(distinct.size, 50);
});

test('같은 시드의 짧은 운영 기간은 긴 운영 기간의 앞부분과 같다', () => {
  const s30 = generateScenario({ seed: 7, durationDays: 30 });
  const s60 = generateScenario({ seed: 7, durationDays: 60 });
  const s90 = generateScenario({ seed: 7, durationDays: 90 });
  assert.deepEqual(s30.days, s90.days.slice(0, 30));
  assert.deepEqual(s60.days, s90.days.slice(0, 60));
});

test('시나리오 밖의 난수 사용은 시나리오에 영향을 주지 않는다', () => {
  const before = generateScenario({ seed: 99 });
  // 전략이 난수를 많이 쓰는 상황을 흉내 낸다.
  const other = createRng(99);
  for (let i = 0; i < 10000; i++) other.next();
  Math.random();
  assert.deepEqual(generateScenario({ seed: 99 }), before);
});

test('시나리오는 변경할 수 없다 (깊은 고정)', () => {
  const s = generateScenario({ seed: 5 });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.days) && Object.isFrozen(s.days[0]));
  assert.ok(Object.isFrozen(s.days[0].totalDemand));
  assert.throws(() => {
    s.days[0].totalDemand.sandwich = 999;
  }, TypeError);
});

// ── 날씨 ────────────────────────────────────────────────

test('날씨 수요 배율은 요구사항 표와 같다', () => {
  assert.deepEqual({ ...WEATHER_MULTIPLIERS }, { sunny: 1.0, cloudy: 0.95, rain: 0.8, storm: 0.65 });
  for (const id of PRODUCT_IDS) {
    const sunny = computeExpectedDemand(id, BASE);
    for (const [w, m] of Object.entries(WEATHER_MULTIPLIERS)) {
      const v = computeExpectedDemand(id, { ...BASE, weather: w });
      assert.ok(Math.abs(v / sunny - m) < 1e-12, `${id} ${w}`);
    }
  }
});

test('날씨 발생 확률: 표본 빈도가 설정 확률과 일치한다', () => {
  const rng = createRng('weather-freq');
  const N = 200000;
  const counts = Object.fromEntries(WEATHER_TYPES.map((w) => [w.id, 0]));
  for (let i = 0; i < N; i++) counts[sampleWeather(rng)]++;
  for (const w of WEATHER_TYPES) {
    assert.ok(Math.abs(counts[w.id] / N - w.probability) < 0.005, `${w.id}: ${counts[w.id] / N}`);
  }
  // 실제 시나리오(300개 × 90일)에서도 같은 빈도가 나온다.
  for (const w of WEATHER_TYPES) {
    const freq = ALL_DAYS.filter((d) => d.weather === w.id).length / ALL_DAYS.length;
    assert.ok(Math.abs(freq - w.probability) < 0.012, `${w.id}: ${freq}`);
  }
});

// ── 요일, 시험기간 ────────────────────────────────────────

test('요일 배율: 평일 수요가 주말보다 많고, 기대 수요에 정확히 반영된다', () => {
  for (const id of PRODUCT_IDS) {
    for (let dow = 0; dow < 7; dow++) {
      const v = computeExpectedDemand(id, { ...BASE, dayOfWeek: dow });
      assert.ok(Math.abs(v - DEMAND_PROFILES[id].baseDemand * DAY_OF_WEEK_MULTIPLIERS[dow]) < 1e-9);
    }
  }
  const weekdayMin = Math.min(...DAY_OF_WEEK_MULTIPLIERS.slice(0, 5));
  const weekendMax = Math.max(...DAY_OF_WEEK_MULTIPLIERS.slice(5));
  assert.ok(weekdayMin > weekendMax);
  // 실현 수요에서도 화요일 / 일요일 비율이 배율 비율(1.1 / 0.6)에 가깝다.
  const nonExam = ALL_DAYS.filter((d) => !d.isExamPeriod);
  for (const id of PRODUCT_IDS) {
    const tue = mean(nonExam.filter((d) => d.dayOfWeek === 1).map((d) => d.walkInDemand[id]));
    const sun = mean(nonExam.filter((d) => d.dayOfWeek === 6).map((d) => d.walkInDemand[id]));
    assert.ok(Math.abs(tue / sun - 1.1 / 0.6) < 0.1, `${id}: ${tue / sun}`);
  }
});

test('시험기간 배율: 상품별 기대 수요와 실현 수요에 반영된다', () => {
  for (const id of PRODUCT_IDS) {
    const normal = computeExpectedDemand(id, BASE);
    const exam = computeExpectedDemand(id, { ...BASE, isExamPeriod: true });
    assert.ok(Math.abs(exam / normal - EXAM_MULTIPLIERS[id]) < 1e-12);
  }
  // 시험기간 표시는 학사일정과 일치한다.
  const s = generateScenario({ seed: 1, durationDays: 90 });
  assert.deepEqual(
    s.days.filter((d) => d.isExamPeriod).map((d) => d.day),
    [21, 22, 23, 24, 25, 26, 27, 77, 78, 79, 80, 81, 82, 83],
  );
  // 같은 요일·날씨에서 시험기간과 평소의 실현 수요 비율이 배율에 가깝다.
  const pick = (exam) => ALL_DAYS.filter((d) => d.isExamPeriod === exam && d.dayOfWeek <= 4 && d.weather === 'sunny');
  for (const id of PRODUCT_IDS) {
    const ratio = mean(pick(true).map((d) => d.walkInDemand[id])) / mean(pick(false).map((d) => d.walkInDemand[id]));
    assert.ok(Math.abs(ratio - EXAM_MULTIPLIERS[id]) < 0.06, `${id}: ${ratio}`);
  }
});

// ── 단체 주문 ────────────────────────────────────────────

test('단체 주문: 납품일 총 수요에 더해지고, 수량과 접수 시점이 규칙을 따른다', () => {
  const orders = MANY.flatMap((s) => s.groupOrders.map((o) => ({ o, s })));
  assert.ok(orders.length > 500, `orders=${orders.length}`);
  for (const { o, s } of orders) {
    const range = GROUP_ORDER_SETTINGS.quantityRanges[o.productId];
    assert.ok(Number.isInteger(o.quantity) && o.quantity >= range.min && o.quantity <= range.max);
    const lead = o.dueDay - o.announcedDay;
    assert.ok(lead >= GROUP_ORDER_SETTINGS.leadDays.min && lead <= GROUP_ORDER_SETTINGS.leadDays.max, `${o.id}: ${lead}`);
    const dayRec = s.days[o.dueDay];
    assert.ok(dayRec.groupOrderIds.includes(o.id));
  }
  for (const d of ALL_DAYS) {
    assert.ok(d.groupOrderIds.length <= 1);
    for (const id of PRODUCT_IDS) assert.equal(d.totalDemand[id], d.walkInDemand[id] + d.groupDemand[id]);
  }
  // 하루 발생 확률: 평일 10%, 주말 4%
  const rate = (weekend) => {
    const ds = ALL_DAYS.filter((d) => isWeekend(d.dayOfWeek) === weekend);
    return ds.filter((d) => d.groupOrderIds.length > 0).length / ds.length;
  };
  assert.ok(Math.abs(rate(false) - 0.1) < 0.012, `weekday ${rate(false)}`);
  assert.ok(Math.abs(rate(true) - 0.04) < 0.01, `weekend ${rate(true)}`);
});

test('개업 전 접수 단체 주문은 음수 접수일을 그대로 유지한다', () => {
  const { min, max } = GROUP_ORDER_SETTINGS.leadDays;
  const orders = MANY.flatMap((s) => s.groupOrders);
  const preOpening = orders.filter((o) => o.announcedDay < 0);
  assert.ok(preOpening.length > 0, '개업 전 접수 주문이 표본에 있어야 한다');
  for (const o of preOpening) {
    // 납품일이 리드타임 최대값보다 이른 주문에서만 생기고, 접수일은 -max 이상이다.
    assert.ok(o.dueDay < max && o.announcedDay >= -max, JSON.stringify(o));
  }
  // 0일차에 실제로 접수된 주문도 존재하며, 접수일 0으로 개업 전 주문과 구분된다.
  assert.ok(orders.some((o) => o.announcedDay === 0));
  // 0일차와 1일차 납품 주문은 리드타임이 최소 2일이므로 반드시 개업 전에 접수된 것이다.
  for (const o of orders.filter((x) => x.dueDay < min)) assert.ok(o.announcedDay < 0, JSON.stringify(o));
});

// ── 비정상 수요 방지 ─────────────────────────────────────

test('모든 수요는 0 이상의 유한한 정수이고 상한을 넘지 않는다', () => {
  for (const d of ALL_DAYS) {
    for (const id of PRODUCT_IDS) {
      const { cv } = DEMAND_PROFILES[id];
      for (const v of [d.walkInDemand[id], d.groupDemand[id], d.totalDemand[id]]) {
        assert.ok(Number.isInteger(v) && v >= 0, `${id} day ${d.day}: ${v}`);
      }
      assert.ok(d.walkInDemand[id] <= Math.round(d.expectedWalkIn[id] * (1 + cv * NOISE_LIMIT)));
    }
  }
});

test('realizeDemand: 극단적인 변동값도 0 이상 상한 이하로 제한된다', () => {
  assert.equal(realizeDemand(10, 0.3, -1e9), Math.round(10 * (1 - 0.3 * NOISE_LIMIT)));
  assert.equal(realizeDemand(10, 0.3, 1e9), Math.round(10 * (1 + 0.3 * NOISE_LIMIT)));
  assert.equal(realizeDemand(0, 0.3, 2), 0);
  assert.ok(realizeDemand(1, 1 / NOISE_LIMIT, -Infinity) >= 0);
});

test('무작위 변동은 평균을 바꾸지 않는다 (실현 수요 평균 ≈ 기대 수요 평균)', () => {
  for (const id of PRODUCT_IDS) {
    const real = mean(ALL_DAYS.map((d) => d.walkInDemand[id]));
    const exp = mean(ALL_DAYS.map((d) => d.expectedWalkIn[id]));
    assert.ok(Math.abs(real / exp - 1) < 0.01, `${id}: ${real} vs ${exp}`);
  }
});

test('상품별 기본 수요와 변동계수는 서로 다르고 변동계수는 상한(1/3) 이하다', () => {
  const bases = PRODUCT_IDS.map((id) => DEMAND_PROFILES[id].baseDemand);
  assert.equal(new Set(bases).size, PRODUCT_IDS.length);
  for (const id of PRODUCT_IDS) assert.ok(DEMAND_PROFILES[id].cv * NOISE_LIMIT <= 1);
  assert.throws(() => computeExpectedDemand('coffee', BASE));
  assert.throws(() => computeExpectedDemand('cake', { ...BASE, weather: 'snow' }));
  assert.throws(() => computeExpectedDemand('cake', { ...BASE, dayOfWeek: 7 }));
});
