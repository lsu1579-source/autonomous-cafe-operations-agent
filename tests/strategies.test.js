import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, PRODUCT_IDS } from '../src/config/products.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { MAX_ORDER_QUANTITY, MAX_REASON_LENGTH, validateDecision } from '../src/sim/decision.js';
import {
  DEFAULT_ORDER_FACTOR,
  MAX_ORDER_FACTOR,
  MIN_ORDER_FACTOR,
  ORDER_FACTOR_SCALE,
  ceilDiv,
  nextDayGroupOrders,
  orderFactorUnits,
  sellableOnArrivalDay,
} from '../src/strategies/common.js';
import { createFixedOrderStrategy, fixedOrderStrategy } from '../src/strategies/fixedOrder.js';
import { createTargetStockStrategy, targetStockStrategy } from '../src/strategies/targetStock.js';
import {
  DEFAULT_MOVING_AVERAGE_WINDOW,
  createMovingAverageStrategy,
  movingAverageSales,
  movingAverageStrategy,
} from '../src/strategies/movingAverage.js';
import { createBaselineStrategies } from '../src/strategies/index.js';

const ALL = [fixedOrderStrategy, targetStockStrategy, movingAverageStrategy];
const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** 공개 운영 기록 하루치 (전략이 쓰는 sold 외에도 단체 납품·할인 판매를 일부러 채운다) */
function record(day, sold, { groupDelivered = {}, discountSold = {} } = {}) {
  return {
    day,
    dayOfWeek: 0,
    dayName: '월',
    weather: 'sunny',
    isExamPeriod: false,
    examPeriodName: null,
    received: zeros(),
    groupOrders: [],
    groupDelivered: { ...zeros(), ...groupDelivered },
    sold: { ...zeros(), ...sold },
    discountSold: { ...zeros(), ...discountSold },
    disposed: zeros(),
    closingStock: zeros(),
    stockout: Object.fromEntries(PRODUCT_IDS.map((id) => [id, false])),
  };
}

/** 운영 엔진이 넘기는 context와 같은 형태의 고정 객체 */
function makeContext({ day = 3, history = [], lots = [], groupOrders = [] } = {}) {
  const stock = zeros();
  for (const l of lots) stock[l.productId] += l.quantity;
  return deepFreeze({
    phase: day === -1 ? 'pre-opening' : 'daily',
    day,
    arrivalDay: day + 1,
    observation: {
      day,
      durationDays: 30,
      dayOfWeek: 0,
      dayName: '월',
      isExamPeriod: false,
      examPeriodName: null,
      weatherForecast: [{ day: Math.max(0, day), weather: 'sunny' }],
      knownGroupOrders: groupOrders.map((o, i) => ({ id: `G-${i}`, announcedDay: day - 2, ...o })),
    },
    products: PRODUCTS,
    openingReferenceSales: OPENING_REFERENCE_SALES,
    inventory: { stock, lots },
    history,
    orderHistory: [],
  });
}

const decide = (strategy, context) => validateDecision(strategy.create().decideOrders(context));
const pick = (decision, key) => Object.fromEntries(PRODUCT_IDS.map((id) => [id, decision.orders[id][key]]));

/** 단체 주문: 다음 날(4일차) 쿠키 15·샌드위치 4, 오늘(3일차) 쿠키 9, 모레(5일차) 쿠키 7 → 다음 날 분만 반영 */
const GROUPS = [
  { productId: 'cookie', quantity: 15, dueDay: 4 },
  { productId: 'cookie', quantity: 9, dueDay: 3 },
  { productId: 'cookie', quantity: 7, dueDay: 5 },
  { productId: 'sandwich', quantity: 4, dueDay: 4 },
];
/** 재고 묶음: 쿠키 10개(다음 날 판매 가능), 쿠키 5개(오늘 만료라 다음 날 판매 불가), 베이글 3개(내일 만료), 푸딩 50개 */
const LOTS = [
  { productId: 'cookie', receivedDay: 0, expiryDay: 6, quantity: 10 },
  { productId: 'cookie', receivedDay: -3, expiryDay: 3, quantity: 5 },
  { productId: 'bagel', receivedDay: 3, expiryDay: 4, quantity: 3 },
  { productId: 'pudding', receivedDay: 2, expiryDay: 6, quantity: 50 },
];

// ── 공통 도구 ─────────────────────────────────────────────

test('공통 도구: 다음 날 단체 주문만 상품별로 합산하고, 다음 날 판매 가능한 재고만 센다', () => {
  const ctx = makeContext({ groupOrders: GROUPS, lots: LOTS });
  assert.deepEqual(nextDayGroupOrders(ctx), { ...zeros(), cookie: 15, sandwich: 4 });
  assert.deepEqual(sellableOnArrivalDay(ctx), { ...zeros(), cookie: 10, bagel: 3, pudding: 50 });
  // 아직 입고되지 않은 묶음(입고일 > 다음 날)도 세지 않는다
  const future = makeContext({ lots: [{ productId: 'cake', receivedDay: 6, expiryDay: 8, quantity: 4 }] });
  assert.equal(sellableOnArrivalDay(future).cake, 0);
});

/** 검증용 정확한 올림 (BigInt, ceilDiv와 독립) */
const exactCeil = (n, d) => Number((BigInt(n) + BigInt(d) - 1n) / BigInt(d));

test('공통 도구: 정수 올림 나눗셈은 부동소수점 오차 없이 정확하다', () => {
  assert.equal(50 * 1.1, 55.00000000000001, '전제: 실수 곱셈 후 그냥 올리면 56이 되는 경우');
  assert.equal(ceilDiv(50 * 1100, 1000), 55);
  assert.equal(ceilDiv(18 * 1150, 1000), 21);
  assert.equal(ceilDiv(8 * 1150, 1000), 10);
  assert.equal(ceilDiv(0, 1000), 0);
  assert.equal(ceilDiv(20001, 1000), 21, '나머지가 1이어도 올린다');
  assert.equal(ceilDiv(22 * 1, 1000), 1, '22 × 0.001 = 0.022 → 1');
  assert.equal(ceilDiv(22 * 1001, 1000), 23, '22 × 1.001 = 22.022 → 23');
  assert.equal(ceilDiv(164 * 1150, 7 * 1000), 27, '이동평균 164/7 × 1.15 = 26.94… → 27');
  // 큰 값(30일 × 하루 100만 개 × 계수 3)에서도 정확하다
  // (2⁵³−1)/(2⁵³−2)의 실수 나눗셈 결과는 1.0000000000000002로 정수와의 차이가 아주 작다.
  // 이전 방식(소수 아홉째 자리 반올림 후 올림)은 이를 1로 만들지만, ceilDiv는 나머지로 판단하므로 정확히 2가 된다
  assert.equal((2 ** 53 - 1) / (2 ** 53 - 2), 1.0000000000000002);
  assert.equal(ceilDiv(2 ** 53 - 1, 2 ** 53 - 2), 2);
  const big = 30 * 1_000_000 * 3000 + 1;
  assert.ok(Number.isSafeInteger(big));
  assert.equal(ceilDiv(big, 30 * 1000), exactCeil(big, 30 * 1000));
});

test('발주 계수: 0.001 이상 3 이하, 소수점 셋째 자리까지의 모든 값을 받고 1/1000 단위 정수로 바꾼다', () => {
  assert.equal(MIN_ORDER_FACTOR, 0.001);
  assert.equal(MAX_ORDER_FACTOR, 3);
  assert.equal(ORDER_FACTOR_SCALE, 1000);
  assert.equal(orderFactorUnits(1.15, 't'), 1150);
  // 허용되는 계수 3,000개 전체: 소수 표기 그대로 받고, 고정 발주량이 수학적 올림과 같다
  for (let k = 1; k <= 3000; k++) {
    const factor = Number((k / 1000).toFixed(3)); // 사람이 적는 "1.15" 같은 표기와 같은 수
    assert.equal(orderFactorUnits(factor, 't'), k, String(factor));
    for (const ref of [1, 6, 7, 18, 22, 999]) {
      assert.equal(ceilDiv(ref * k, 1000), exactCeil(ref * k, 1000), `${ref} × ${factor}`);
    }
  }
  // 경계값과 넷째 자리 이하 값
  for (const ok of [0.001, 0.002, 1, 1.15, 1.125, 2.999, 3]) assert.doesNotThrow(() => orderFactorUnits(ok, 't'), String(ok));
  for (const bad of [0, 0.0009, 0.0005, 1e-12, 1.000000000001, 1.0005, 1.1501, 2.9999, 3.0001, 3.001, -0.001, -1]) {
    assert.throws(() => orderFactorUnits(bad, 't'), /0\.001 이상 3 이하, 소수점 셋째 자리까지/, String(bad));
  }
});

test('회귀: 아주 작은 소수 계수가 잘려 발주량이 틀리던 문제 (허용 범위 밖은 거부, 허용 범위 안은 정확)', () => {
  // 이전: 계수 0.000000000001 → 쿠키 0개(수학적 올림 1개), 1.000000000001 → 22개(23개)
  for (const create of [createFixedOrderStrategy, createTargetStockStrategy, createMovingAverageStrategy]) {
    assert.throws(() => create({ orderFactor: 0.000000000001 }), RangeError);
    assert.throws(() => create({ orderFactor: 1.000000000001 }), RangeError);
    // 허용 범위의 가장 작은 단위에서는 정확히 올린다: 22 × 0.001 = 0.022 → 1, 22 × 1.001 = 22.022 → 23
    assert.equal(decide(create({ orderFactor: 0.001 }), makeContext()).orders.cookie.quantity, 1, create.name);
    assert.equal(decide(create({ orderFactor: 1.001 }), makeContext()).orders.cookie.quantity, 23, create.name);
    assert.equal(decide(create({ orderFactor: 3 }), makeContext()).orders.cookie.quantity, 66, create.name);
    // 실수 곱셈이면 50 × 1.1 = 55.000…01 → 56이 되는 참고값에서도 정확히 55
    const ref50 = { ...makeContext(), openingReferenceSales: { ...OPENING_REFERENCE_SALES, cookie: 50 } };
    assert.equal(decide(create({ orderFactor: 1.1 }), ref50).orders.cookie.quantity, 55, create.name);
  }
});

// ── 고정 발주 ─────────────────────────────────────────────

test('고정 발주(손 계산): 기본 발주량 = ceil(참고 판매량 × 1.15), 다음 날 단체 주문만 더한다', () => {
  // 기본: 샌드위치 ceil(20.7)=21, 베이글 ceil(13.8)=14, 케이크 ceil(6.9)=7, 푸딩 ceil(9.2)=10, 쿠키 ceil(25.3)=26
  const base = { sandwich: 21, bagel: 14, cake: 7, pudding: 10, cookie: 26 };
  const plain = decide(fixedOrderStrategy, makeContext());
  assert.deepEqual(pick(plain, 'quantity'), base);
  assert.deepEqual(pick(plain, 'forecast'), { ...OPENING_REFERENCE_SALES });
  const withGroups = decide(fixedOrderStrategy, makeContext({ groupOrders: GROUPS, lots: LOTS }));
  assert.deepEqual(pick(withGroups, 'quantity'), { ...base, cookie: 26 + 15, sandwich: 21 + 4 });
  assert.deepEqual(pick(withGroups, 'forecast'), { ...OPENING_REFERENCE_SALES, cookie: 22 + 15, sandwich: 18 + 4 });
  assert.match(withGroups.orders.cookie.reason, /참고 판매량 22개 × 계수 1\.15 → 고정 기본 26개 \+ 다음 날\(4일차\) 단체 주문 15개 = 41개/);
});

test('고정 발주: 재고·최근 판매량·환경이 달라도 기본 발주량은 같다', () => {
  const histories = [
    [],
    [record(0, { cookie: 2, sandwich: 40 })],
    Array.from({ length: 10 }, (_, d) => record(d, { cookie: 60, bagel: 1 })),
  ];
  const results = histories.map((history, i) =>
    pick(decide(fixedOrderStrategy, makeContext({ day: history.length, history, lots: i === 2 ? LOTS : [] })), 'quantity'),
  );
  for (const r of results) assert.deepEqual(r, { sandwich: 21, bagel: 14, cake: 7, pudding: 10, cookie: 26 });
  // 개업 전에도 같다
  assert.deepEqual(pick(decide(fixedOrderStrategy, makeContext({ day: -1 })), 'quantity'), results[0]);
});

// ── 목표 재고 보충 ────────────────────────────────────────

test('목표 재고 보충(손 계산): 목표 = 기본 목표 + 다음 날 단체 주문, 발주 = 목표 − 다음 날 판매 가능 재고', () => {
  const d = decide(targetStockStrategy, makeContext({ groupOrders: GROUPS, lots: LOTS }));
  // 쿠키: 26 + 15 = 41 − 10(오늘 만료 5개 제외) = 31 / 베이글: 14 − 3 = 11 / 샌드위치: 21 + 4 = 25 / 푸딩: 10 − 50 → 0
  assert.deepEqual(pick(d, 'quantity'), { sandwich: 25, bagel: 11, cake: 7, pudding: 0, cookie: 31 });
  assert.deepEqual(pick(d, 'forecast'), { ...OPENING_REFERENCE_SALES, cookie: 37, sandwich: 22 });
  assert.match(d.orders.cookie.reason, /목표 41개 − 다음 날 판매 가능 재고 10개 → 발주 31개/);
  assert.match(d.orders.pudding.reason, /발주 0개 \(재고가 목표 이상\)/);
  // 목표 기준은 판매 기록에 따라 바뀌지 않는다
  const busy = decide(targetStockStrategy, makeContext({ day: 8, history: Array.from({ length: 8 }, (_, i) => record(i, { cookie: 60 })) }));
  assert.equal(busy.orders.cookie.quantity, 26);
});

// ── 이동평균 발주 ─────────────────────────────────────────

test('이동평균(손 계산): 최근 7일 매장 판매 평균 × 1.15 + 다음 날 단체 주문 − 다음 날 판매 가능 재고', () => {
  const sold = [20, 24, 18, 30, 22, 26, 16, 28];
  // 단체 납품·할인 판매는 평균에 넣지 않는다 (일부러 큰 값을 넣는다)
  const history = sold.map((cookie, d) => record(d, { cookie }, { groupDelivered: { cookie: 50 }, discountSold: { cookie: 40 } }));
  const ctx = makeContext({ day: 7, history, lots: [{ productId: 'cookie', receivedDay: 7, expiryDay: 13, quantity: 6 }], groupOrders: [{ productId: 'cookie', quantity: 5, dueDay: 8 }, { productId: 'cookie', quantity: 9, dueDay: 7 }] });
  const d = decide(movingAverageStrategy, ctx);
  // 최근 7일: 24+18+30+22+26+16+28 = 164 → 평균 164/7 = 23.43, × 1.15 = 26.94 → 27, + 단체 5 = 32, − 재고 6 = 26
  assert.equal(d.orders.cookie.quantity, 26);
  assert.equal(d.orders.cookie.forecast, 164 / 7 + 5);
  assert.match(d.orders.cookie.reason, /최근 7일 매장 판매 평균 23\.43개 × 계수 1\.15 → 27개 \+ 다음 날\(8일차\) 단체 주문 5개 = 목표 32개 − 다음 날 판매 가능 재고 6개 → 발주 26개/);
  // 판매가 0이던 상품: 평균 0 → 발주 0, 예측 0 (0은 유효한 예측)
  assert.deepEqual([d.orders.cake.quantity, d.orders.cake.forecast], [0, 0]);
});

test('이동평균: 판매 기록이 0일·1일·6일·7일·8일 이상일 때 모자란 날을 참고 판매량으로 채운다', () => {
  const run = (soldList) => {
    const history = soldList.map((cookie, d) => record(d, { cookie }));
    return decide(movingAverageStrategy, makeContext({ day: history.length === 0 ? -1 : history.length - 1, history })).orders.cookie;
  };
  // 0일(개업 전): 참고 판매량 22 그대로 → ceil(25.3) = 26
  assert.deepEqual([run([]).quantity, run([]).forecast], [26, 22]);
  assert.match(run([]).reason, /판매 기록 없음: 참고 판매량 22개/);
  // 1일: (30 + 6×22) / 7 = 162/7 = 23.14 → × 1.15 = 26.61 → 27
  assert.deepEqual([run([30]).quantity, run([30]).forecast], [27, 162 / 7]);
  assert.match(run([30]).reason, /기록 1일 \+ 참고 판매량 22개로 6일 보충/);
  // 6일: (10+12+14+16+18+20 + 22) / 7 = 112/7 = 16 → 18.4 → 19
  assert.deepEqual([run([10, 12, 14, 16, 18, 20]).quantity, run([10, 12, 14, 16, 18, 20]).forecast], [19, 16]);
  // 7일: (10+12+14+16+18+20+22) / 7 = 16 → 19 (보충 없음)
  assert.equal(run([10, 12, 14, 16, 18, 20, 22]).forecast, 16);
  assert.doesNotMatch(run([10, 12, 14, 16, 18, 20, 22]).reason, /보충/);
  // 8일: 가장 오래된 100은 빠진다 → 16 → 19
  assert.deepEqual([run([100, 10, 12, 14, 16, 18, 20, 22]).quantity, run([100, 10, 12, 14, 16, 18, 20, 22]).forecast], [19, 16]);
  // 20일: 마지막 7일만
  const long = [...Array(13).fill(90), 1, 2, 3, 4, 5, 6, 7];
  assert.equal(run(long).forecast, 4);
  assert.equal(run(long).quantity, 5, '4 × 1.15 = 4.6 → 5');
});

test('이동평균: 기간을 바꾸면 최근 N일만 쓰고, movingAverageSales는 평균·관측일·보충일을 돌려준다', () => {
  const history = [10, 12, 14, 16, 18, 20, 22].map((cookie, d) => record(d, { cookie }));
  assert.deepEqual(movingAverageSales(history, 'cookie', 3, 22), { total: 60, average: 20, observedDays: 3, filledDays: 0 });
  assert.deepEqual(movingAverageSales(history.slice(0, 2), 'cookie', 5, 22), { total: 88, average: (10 + 12 + 3 * 22) / 5, observedDays: 2, filledDays: 3 });
  assert.deepEqual(movingAverageSales([], 'cookie', 7, 22), { total: 154, average: 22, observedDays: 0, filledDays: 7 });
  const three = createMovingAverageStrategy({ windowDays: 3 });
  const d = decide(three, makeContext({ day: 6, history }));
  assert.equal(d.orders.cookie.forecast, 20);
  assert.equal(d.orders.cookie.quantity, 23); // ceil(20 × 1.15) = 23
  assert.match(d.orders.cookie.reason, /최근 3일 매장 판매 평균 20개/);
  assert.equal(createMovingAverageStrategy({ windowDays: 1 }).params.windowDays, 1);
  assert.equal(DEFAULT_MOVING_AVERAGE_WINDOW, 7);
});

// ── 파라미터 ─────────────────────────────────────────────

test('발주 계수를 바꿀 수 있고(기본 1.15), 부동소수점 오차 없이 올림한다', () => {
  assert.equal(DEFAULT_ORDER_FACTOR, 1.15);
  for (const s of ALL) assert.equal(s.params.orderFactor, 1.15);
  assert.equal(movingAverageStrategy.params.windowDays, 7);
  const f15 = decide(createFixedOrderStrategy({ orderFactor: 1.5 }), makeContext());
  assert.deepEqual(pick(f15, 'quantity'), { sandwich: 27, bagel: 18, cake: 9, pudding: 12, cookie: 33 });
  const t1 = decide(createTargetStockStrategy({ orderFactor: 1 }), makeContext({ lots: LOTS }));
  assert.deepEqual(pick(t1, 'quantity'), { sandwich: 18, bagel: 9, cake: 6, pudding: 0, cookie: 12 });
  // 평균 50 × 1.1 = 55.00000000000001 → 55 (56이 아니다)
  const history = Array.from({ length: 7 }, (_, d) => record(d, { cookie: 50 }));
  assert.equal(decide(createMovingAverageStrategy({ orderFactor: 1.1 }), makeContext({ day: 6, history })).orders.cookie.quantity, 55);
});

test('잘못된 설정값은 전략을 만들 때 거부한다', () => {
  const badFactors = [0, -1, NaN, Infinity, '1.15', null, 3.01, 0.0009, 1.0005];
  for (const create of [createFixedOrderStrategy, createTargetStockStrategy, createMovingAverageStrategy]) {
    for (const orderFactor of badFactors) assert.throws(() => create({ orderFactor }), /발주 계수/, String(orderFactor));
    assert.throws(() => create({ factor: 1.2 }), /지원하지 않는 설정/);
    assert.throws(() => create(null), TypeError);
    assert.throws(() => create([]), TypeError);
    assert.doesNotThrow(() => create({ orderFactor: 3 }));
  }
  for (const windowDays of [0, -7, 1.5, 31, '7', null, NaN]) {
    assert.throws(() => createMovingAverageStrategy({ windowDays }), /이동평균 기간/, String(windowDays));
  }
  assert.throws(() => createFixedOrderStrategy({ windowDays: 7 }), /지원하지 않는 설정/, '고정 발주에는 기간 설정이 없다');
  assert.throws(() => createBaselineStrategies({ agent: {} }), /지원하지 않는 설정/);
  // 회귀: 객체가 아닌 값은 기본 목록을 돌려주지 않고 거부한다
  for (const bad of [42, true, [], null, 'fixedOrder']) {
    assert.throws(() => createBaselineStrategies(bad), /기존 전략 목록: 설정은 객체여야 합니다/, JSON.stringify(bad));
  }
  assert.equal(createBaselineStrategies().length, 3);
  assert.equal(createBaselineStrategies(undefined).length, 3);
  assert.equal(createBaselineStrategies({}).length, 3);
  assert.throws(() => createBaselineStrategies({ movingAverage: { windowDays: 0 } }), RangeError);
  const custom = createBaselineStrategies({ movingAverage: { windowDays: 14 }, fixedOrder: { orderFactor: 1.3 } });
  assert.deepEqual(custom.map((s) => [s.id, { ...s.params }]), [
    ['fixed-order', { orderFactor: 1.3 }],
    ['target-stock', { orderFactor: 1.15 }],
    ['moving-average', { orderFactor: 1.15, windowDays: 14 }],
  ]);
});

// ── 공통 규칙 ─────────────────────────────────────────────

test('세 전략 모두: 당일·이후 날짜 단체 주문을 다음 날 수요에 넣지 않는다', () => {
  const onlyOther = makeContext({ groupOrders: [{ productId: 'cookie', quantity: 9, dueDay: 3 }, { productId: 'cookie', quantity: 7, dueDay: 5 }] });
  const none = makeContext();
  for (const s of ALL) {
    assert.deepEqual(decide(s, onlyOther), decide(s, none), s.id);
  }
});

test('세 전략 모두: 발주량은 상한 이하의 0 이상 정수이고, 상한을 넘으면 상한으로 줄이고 이유에 남긴다', () => {
  const huge = makeContext({ groupOrders: [{ productId: 'cookie', quantity: 990, dueDay: 4 }] });
  for (const create of [createFixedOrderStrategy, createTargetStockStrategy, createMovingAverageStrategy]) {
    const d = decide(create({ orderFactor: 3 }), huge); // 66 + 990 = 1,056 > 1,000
    assert.equal(d.orders.cookie.quantity, MAX_ORDER_QUANTITY);
    assert.equal(d.orders.cookie.forecast, 22 + 990, 'forecast는 상한과 무관');
    // 상한 적용 전 수량(1,056)과 최종 발주량(1,000)을 등식으로 잇지 않고 단계로 구분한다
    assert.match(d.orders.cookie.reason, /1056개 → 발주 상한 1000개 적용 → 최종 발주 1000개/);
    assert.doesNotMatch(d.orders.cookie.reason, /= 1000개|발주 1000개 \(/);
  }
  // 회귀: 세 전략의 상한 적용 이유 전체 문장
  assert.match(decide(createFixedOrderStrategy({ orderFactor: 3 }), huge).orders.cookie.reason,
    /× 계수 3 → 고정 기본 66개 \+ 다음 날\(4일차\) 단체 주문 990개 = 1056개 → 발주 상한 1000개 적용 → 최종 발주 1000개\. /);
  for (const create of [createTargetStockStrategy, createMovingAverageStrategy]) {
    assert.match(decide(create({ orderFactor: 3 }), huge).orders.cookie.reason,
      /66개 \+ 다음 날\(4일차\) 단체 주문 990개 = 목표 1056개 − 다음 날 판매 가능 재고 0개 → 계산 발주량 1056개 → 발주 상한 1000개 적용 → 최종 발주 1000개$/);
  }
  // 상한 이하면 기존 문장 그대로("= 41개", "→ 발주 31개")이고 상한 문구가 없다
  const normal = makeContext({ groupOrders: GROUPS, lots: LOTS });
  assert.match(decide(fixedOrderStrategy, normal).orders.cookie.reason, /= 41개\. 재고/);
  assert.match(decide(targetStockStrategy, normal).orders.cookie.reason, /→ 발주 31개$/);
  for (const s of ALL) assert.doesNotMatch(decide(s, normal).orders.cookie.reason, /상한/);
  // 가장 긴 경우(상한 적용, 큰 날짜·수량, 소수 평균, 보충 문구)에도 이유는 300자 이하
  const longest = makeContext({
    day: 9990,
    history: Array.from({ length: 29 }, (_, d) => record(9961 + d, Object.fromEntries(PRODUCT_IDS.map((id) => [id, 999_999 - d])))),
    lots: PRODUCT_IDS.map((productId) => ({ productId, receivedDay: 9990, expiryDay: 9999, quantity: 999_999 })),
    groupOrders: PRODUCT_IDS.map((productId) => ({ productId, quantity: 999_999, dueDay: 9991 })),
  });
  for (const create of [createFixedOrderStrategy, createTargetStockStrategy, createMovingAverageStrategy]) {
    const d = decide(create({ orderFactor: 2.999, ...(create === createMovingAverageStrategy ? { windowDays: 30 } : {}) }), longest);
    for (const id of PRODUCT_IDS) assert.ok(d.orders[id].reason.length <= MAX_REASON_LENGTH, `${create.name} ${id}: ${d.orders[id].reason.length}`);
  }
  for (const s of ALL) {
    for (const ctx of [makeContext(), makeContext({ groupOrders: GROUPS, lots: LOTS })]) {
      const d = decide(s, ctx);
      for (const id of PRODUCT_IDS) {
        const q = d.orders[id].quantity;
        assert.ok(Number.isInteger(q) && q >= 0 && q <= MAX_ORDER_QUANTITY);
      }
    }
  }
});

test('세 전략 모두: 모든 상품에 이유를 남기고(0개 포함, 길이 제한 준수), forecast는 발주량과 구분된다', () => {
  const ctx = makeContext({ day: 7, groupOrders: GROUPS, lots: LOTS, history: Array.from({ length: 8 }, (_, d) => record(d, { cookie: 25, pudding: 3 })) });
  for (const s of ALL) {
    const d = decide(s, ctx);
    for (const id of PRODUCT_IDS) {
      const { reason, quantity, forecast } = d.orders[id];
      assert.ok(reason.length > 0 && reason.length <= MAX_REASON_LENGTH, `${s.id} ${id}: ${reason.length}자`);
      assert.ok(reason.includes(PRODUCTS.find((p) => p.id === id).name));
      assert.ok(reason.includes(`발주 ${quantity}개`) || reason.includes(`= ${quantity}개`), `${s.id} ${id}: 최종 발주량이 이유에 있어야 한다`);
      assert.ok(typeof forecast === 'number' && forecast >= 0);
    }
    // forecast(예상 정가 총수요)는 안전재고·잔여 재고를 반영한 발주량과 다르다
    assert.notEqual(d.orders.cookie.forecast, d.orders.cookie.quantity, s.id);
  }
  // 재고가 많아 0개를 발주해도 이유가 있다 (3일차: 푸딩 50개가 다음 날에도 판매 가능)
  const zero = decide(targetStockStrategy, makeContext({ lots: LOTS })).orders.pudding;
  assert.equal(zero.quantity, 0);
  assert.match(zero.reason, /재고가 목표 이상/);
});

test('세 전략 모두: 깊게 고정된 입력을 바꾸지 않고, 반환 결과를 고쳐도 다음 결정에 영향이 없다', () => {
  const ctx = makeContext({ day: 7, groupOrders: GROUPS, lots: LOTS, history: Array.from({ length: 8 }, (_, d) => record(d, { cookie: 25 })) });
  const before = JSON.stringify(ctx);
  for (const s of ALL) {
    const instance = s.create();
    const first = instance.decideOrders(ctx); // 고정된 입력을 고치려 하면 strict mode에서 오류가 난다
    const snapshot = JSON.stringify(first);
    first.orders.cookie.quantity = 999;
    first.orders.sandwich = null;
    assert.equal(JSON.stringify(instance.decideOrders(ctx)), snapshot, s.id);
  }
  assert.equal(JSON.stringify(ctx), before);
});

test('전략 정의와 파라미터는 고정되어 있고, 인스턴스마다 결과가 같다 (상태 없음)', () => {
  const ctx = makeContext({ day: 7, groupOrders: GROUPS, lots: LOTS, history: Array.from({ length: 8 }, (_, d) => record(d, { cookie: 25 })) });
  for (const s of ALL) {
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.params), s.id);
    const a = s.create();
    const b = s.create();
    assert.notEqual(a, b, 'create()는 매번 새 인스턴스');
    const r1 = JSON.stringify(a.decideOrders(ctx));
    for (let i = 0; i < 3; i++) a.decideOrders(makeContext({ day: 2, history: [record(0, { cookie: 99 })] }));
    assert.equal(JSON.stringify(a.decideOrders(ctx)), r1, '이전 호출이 결과에 영향을 주지 않는다');
    assert.equal(JSON.stringify(b.decideOrders(ctx)), r1);
  }
  assert.deepEqual(ALL.map((s) => [s.id, s.name]), [
    ['fixed-order', '고정 발주'],
    ['target-stock', '목표 재고 보충'],
    ['moving-average', '이동평균 발주'],
  ]);
});
