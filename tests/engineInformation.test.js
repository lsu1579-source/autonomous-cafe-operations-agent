import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, PRODUCT_IDS } from '../src/config/products.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { generateScenario } from '../src/sim/scenario.js';
import { getObservation, getPreOpeningObservation } from '../src/sim/observation.js';
import { DURATION_OPTIONS } from '../src/config/simulation.js';
import {
  DECISION_CONTEXT_KEYS,
  MAX_ENGINE_DAYS,
  PUBLIC_DAY_RECORD_KEYS,
  assertScenario,
  runComparison,
  runSimulation,
} from '../src/sim/engine.js';
import { MAX_ORDER_QUANTITY, MAX_REASON_LENGTH, StrategyDecisionError, validateDecision } from '../src/sim/decision.js';
import { constantStrategy, each, makeScenario, ordersOf, reactiveStrategy, scriptedStrategy } from './support/engineFixtures.js';

/** 전략에 넘어가면 안 되는 정보를 가리키는 키 이름 */
const FORBIDDEN_KEY = /demand|unmet|evaluation|requested|expected|multiplier|walkin|seed|scenario|rng|random|noise|profile|config|metric|other/i;

function collectKeys(value, keys = []) {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      collectKeys(v, keys);
    }
  }
  return keys;
}

/** value에서 닿을 수 있는 모든 객체 */
function reachableObjects(value, seen = new Set()) {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const v of Object.values(value)) reachableObjects(v, seen);
  }
  return seen;
}

const capture = (strategyFactory, scenario) => {
  const calls = [];
  const result = runSimulation({ scenario, strategy: strategyFactory(calls) });
  return { calls, result };
};

// ── 전략 호출 인자 ────────────────────────────────────────

test('전략 호출 인자에는 허용된 항목만 있고 실제 수요·시드·평가 정보가 없다', () => {
  const seed = 'LEAK-CHECK-SEED-7781';
  const scenario = generateScenario({ seed, durationDays: 90 });
  const { calls } = capture((calls) => reactiveStrategy('r', { calls }), scenario);
  assert.equal(calls.length, 90);
  const scenarioObjects = new Set([scenario, scenario.config, scenario.days, scenario.groupOrders, ...scenario.days, ...scenario.groupOrders]);
  for (const ctx of calls) {
    assert.deepEqual(Object.keys(ctx).sort(), [...DECISION_CONTEXT_KEYS].sort(), `${ctx.day}일차`);
    for (const record of ctx.history) assert.deepEqual(Object.keys(record).sort(), [...PUBLIC_DAY_RECORD_KEYS].sort());
    for (const key of collectKeys(ctx)) assert.doesNotMatch(key, FORBIDDEN_KEY, `${ctx.day}일차 키 ${key}`);
    const text = JSON.stringify(ctx);
    assert.ok(!text.includes(seed), '시드 문자열이 없어야 한다');
    // 시나리오 객체나 그 일부를 그대로 넘기지 않는다
    for (const obj of reachableObjects(ctx)) {
      assert.ok(!scenarioObjects.has(obj), `${ctx.day}일차: 시나리오 객체 참조`);
      assert.ok(Object.isFrozen(obj), `${ctx.day}일차: 고정되지 않은 객체`);
      // 객체 안의 값은 엔진이 만든 배열·일반 객체이거나 원시 값(문자열·수·불리언·null)뿐이다
      for (const v of Object.values(obj)) {
        assert.ok(v === null || ['string', 'number', 'boolean', 'object'].includes(typeof v), `${ctx.day}일차: ${typeof v} 값`);
        if (v && typeof v === 'object') assert.ok(Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype);
      }
    }
    // 관측 정보는 공개 관측 함수의 결과와 같다
    const expectedObs = ctx.day === -1 ? getPreOpeningObservation(scenario) : getObservation(scenario, ctx.day);
    assert.deepEqual(ctx.observation, expectedObs);
    assert.equal(ctx.products, PRODUCTS);
    assert.equal(ctx.openingReferenceSales, OPENING_REFERENCE_SALES);
  }
});

test('공개 운영 기록의 값은 자기 운영 결과(판매량·납품·폐기·재고·고갈 관측)와 일치한다', () => {
  const scenario = generateScenario({ seed: 'public-log', durationDays: 30 });
  const { calls, result } = capture((calls) => reactiveStrategy('r', { calls }), scenario);
  const last = calls[calls.length - 1];
  assert.equal(last.history.length, 29);
  last.history.forEach((h, d) => {
    const r = result.dailyLog[d];
    assert.deepEqual({ ...h.sold }, { ...r.stock.walkInSold });
    assert.deepEqual({ ...h.groupDelivered }, { ...r.stock.groupDelivered });
    assert.deepEqual({ ...h.disposed }, { ...r.stock.disposed });
    assert.deepEqual({ ...h.closingStock }, { ...r.stock.closing });
    assert.deepEqual({ ...h.stockout }, { ...r.stockoutObserved });
    assert.equal(h.weather, scenario.days[d].weather);
    for (const g of h.groupOrders) assert.deepEqual(Object.keys(g).sort(), ['delivered', 'id', 'productId', 'quantity']);
  });
  assert.deepEqual(
    last.orderHistory.map((o) => o.day),
    Array.from({ length: 29 }, (_, i) => i - 1),
  );
  assert.deepEqual(result.publicLog.history.length, 30);
});

test('재고 고갈은 관측 가능한 재고 소진으로 기록한다 (판매량 = 수요여도 재고가 0이면 고갈)', () => {
  const scenario = makeScenario({ walkIn: [{ cake: 4, pudding: 3 }] });
  const { result } = capture(
    (calls) => scriptedStrategy('s', () => ({ cake: 4, pudding: 5 }), { calls }),
    scenario,
  );
  const r = result.dailyLog[0];
  assert.deepEqual([r.walkIn.sold.cake, r.walkIn.unmet.cake, r.stockoutObserved.cake], [4, 0, true]);
  assert.deepEqual([r.walkIn.sold.pudding, r.walkIn.unmet.pudding, r.stockoutObserved.pudding], [3, 0, false]);
});

test('개업 전 관측: 예보는 0~1일차, 단체 주문은 -1일차까지 접수된 것만 공개한다 (300개 시나리오)', () => {
  let withPreOpeningOrders = 0;
  let hiddenDay0Orders = 0;
  for (let i = 0; i < 300; i++) {
    const scenario = generateScenario({ seed: `pre-obs-${i}`, durationDays: 30 });
    const calls = [];
    runSimulation({ scenario, strategy: constantStrategy('c', each(0), { calls }) });
    const obs = calls[0].observation;
    assert.equal(obs.day, -1);
    assert.equal(obs.dayName, '일');
    assert.deepEqual(obs.weatherForecast.map((f) => f.day), [0, 1]);
    for (const f of obs.weatherForecast) assert.equal(f.weather, scenario.days[f.day].weather);
    const expectedIds = scenario.groupOrders.filter((o) => o.announcedDay <= -1).map((o) => o.id);
    assert.deepEqual(obs.knownGroupOrders.map((o) => o.id), expectedIds);
    for (const o of obs.knownGroupOrders) assert.ok(o.announcedDay <= -1);
    if (expectedIds.length) withPreOpeningOrders++;
    hiddenDay0Orders += scenario.groupOrders.filter((o) => o.announcedDay === 0).length;
    // 0일차 접수 주문은 0일차 결정 시점에 처음 보인다
    for (const o of scenario.groupOrders.filter((x) => x.announcedDay === 0)) {
      assert.ok(!obs.knownGroupOrders.some((k) => k.id === o.id));
      assert.ok(calls[1].observation.knownGroupOrders.some((k) => k.id === o.id));
    }
  }
  assert.ok(withPreOpeningOrders > 10, `개업 전 접수 주문이 있는 시나리오 ${withPreOpeningOrders}개`);
  assert.ok(hiddenDay0Orders > 5, `0일차 접수 주문 ${hiddenDay0Orders}건`);
});

// ── 숨겨진 수요가 달라도 전략이 받는 정보는 같다 ──────────

/** 재고가 고갈된 날의 매장 수요만 늘린 시나리오 (판매 결과와 공개 정보는 같고 숨겨진 수요만 다르다) */
function withHiddenExtraDemand(scenario, stockoutDays, extra) {
  const days = scenario.days.map((d) => {
    const add = stockoutDays.get(d.day) ?? [];
    if (!add.length) return d;
    const walkInDemand = { ...d.walkInDemand };
    const totalDemand = { ...d.totalDemand };
    for (const id of add) {
      walkInDemand[id] += extra;
      totalDemand[id] += extra;
    }
    return { ...d, walkInDemand, totalDemand };
  });
  return { ...scenario, days };
}

test('공개 정보와 판매 결과가 같고 숨겨진 실제 매장 수요만 다르면, 전략이 받는 정보와 결정이 완전히 같다', () => {
  for (const seed of ['hidden-1', 'hidden-2', 'hidden-3']) {
    const base = generateScenario({ seed, durationDays: 60 });
    const a = capture((calls) => reactiveStrategy('r', { calls }), base);
    // A에서 재고 고갈이 관측된 (날, 상품): 판매량은 재고에 막혀 있으므로 수요를 늘려도 판매량이 같다
    const stockoutDays = new Map();
    for (const r of a.result.dailyLog) {
      const ids = PRODUCT_IDS.filter((id) => r.stockoutObserved[id] && r.stock.walkInSold[id] + r.stock.groupDelivered[id] > 0);
      if (ids.length) stockoutDays.set(r.day, ids);
    }
    assert.ok(stockoutDays.size > 5, `${seed}: 고갈 관측일 ${stockoutDays.size}`);
    const hidden = withHiddenExtraDemand(base, stockoutDays, 7);
    const b = capture((calls) => reactiveStrategy('r', { calls }), hidden);
    assert.equal(a.calls.length, b.calls.length);
    a.calls.forEach((ctx, i) => assert.deepEqual(b.calls[i], ctx, `${ctx.day}일차 결정 정보`));
    assert.deepEqual(b.result.publicLog, a.result.publicLog);
    // 내부 평가는 다르다 (숨겨진 수요가 실제로 달랐다)
    assert.ok(b.result.metrics.total.totalDemand > a.result.metrics.total.totalDemand);
    assert.ok(b.result.metrics.total.unmetDemand > a.result.metrics.total.unmetDemand);
    assert.equal(b.result.metrics.total.revenue, a.result.metrics.total.revenue);
  }
});

// ── 전략별 독립성 ─────────────────────────────────────────

test('전략마다 재고와 운영 기록이 독립적이고, 다른 전략의 결과가 섞이지 않는다', () => {
  const scenario = generateScenario({ seed: 'indep', durationDays: 60 });
  const alone = capture((calls) => reactiveStrategy('r', { calls }), scenario);
  const callsR = [];
  const { results } = runComparison({
    scenario,
    strategies: [constantStrategy('big', each(40)), reactiveStrategy('r', { calls: callsR }), constantStrategy('none', each(0))],
  });
  const r = results[1];
  assert.deepEqual(JSON.parse(JSON.stringify(r)), JSON.parse(JSON.stringify(alone.result)), '함께 실행해도 결과가 같다');
  assert.deepEqual(callsR, alone.calls, '함께 실행해도 받은 정보가 같다');
  assert.notDeepEqual(results[0].metrics.total, results[2].metrics.total);
  assert.equal(results[2].metrics.total.receivedQuantity, 0);
  assert.deepEqual(results.map((x) => x.strategy.id), ['big', 'r', 'none']);
});

test('학습 상태는 인스턴스 안에만 있고 시뮬레이션 사이에 공유되지 않는다', () => {
  // 호출될 때마다 발주량이 늘어나는 "학습" 전략: 인스턴스가 새로 만들어지면 매번 같은 결과
  const learning = {
    id: 'learning',
    name: '학습 테스트',
    create() {
      let calls = 0;
      return { decideOrders: () => ordersOf(each(++calls % 7)) };
    },
  };
  const scenario = generateScenario({ seed: 'learn', durationDays: 30 });
  const first = runSimulation({ scenario, strategy: learning });
  const second = runSimulation({ scenario, strategy: learning });
  assert.deepEqual(second.metrics, first.metrics);

  // 인스턴스를 재사용하는 잘못된 정의는 두 번째 시뮬레이션에서 거부된다
  const shared = { decideOrders: () => ordersOf(each(1)) };
  const reuse = { id: 'reuse', name: '재사용', create: () => shared };
  runSimulation({ scenario, strategy: reuse });
  assert.throws(() => runSimulation({ scenario, strategy: reuse }), (e) => e instanceof StrategyDecisionError && /새 인스턴스/.test(e.message));
  // 서로 다른 정의가 같은 인스턴스를 돌려줘도 거부된다
  const sharedB = { decideOrders: () => ordersOf(each(1)) };
  assert.throws(
    () =>
      runComparison({
        scenario,
        strategies: [
          { id: 'x', name: 'x', create: () => sharedB },
          { id: 'y', name: 'y', create: () => sharedB },
        ],
      }),
    StrategyDecisionError,
  );
  assert.throws(() => runComparison({ scenario, strategies: [learning, learning] }), /중복/);
});

// ── 외부 변경 방지 ────────────────────────────────────────

test('전략이 받은 정보를 고치려 해도 오류가 나고 엔진 상태는 바뀌지 않는다', () => {
  const scenario = generateScenario({ seed: 'tamper', durationDays: 30 });
  const attempts = { blocked: 0, total: 0 };
  const tamper = {
    id: 'tamper',
    name: '변경 시도',
    create() {
      return {
        decideOrders(ctx) {
          const tries = [
            () => { ctx.inventory.stock.cookie = 999; },
            () => { ctx.inventory.lots.push({ productId: 'cookie', quantity: 5 }); },
            () => { ctx.observation.weatherForecast[0].weather = 'storm'; },
            () => { ctx.observation.knownGroupOrders.length = 0; },
            () => { ctx.openingReferenceSales.cookie = 0; },
            () => { ctx.products[0].unitPrice = 1; },
            () => { if (ctx.history.length) ctx.history[0].sold.cookie = 999; else throw new TypeError('empty'); },
            () => { ctx.history.push({}); },
            () => { ctx.day = 100; },
          ];
          for (const t of tries) {
            attempts.total++;
            try {
              t();
            } catch (e) {
              if (e instanceof TypeError) attempts.blocked++;
            }
          }
          return ordersOf(each(10));
        },
      };
    },
  };
  const tampered = runSimulation({ scenario, strategy: tamper });
  const clean = runSimulation({ scenario, strategy: constantStrategy('tamper', each(10)) });
  assert.equal(attempts.blocked, attempts.total, '모든 변경 시도가 막혀야 한다');
  assert.deepEqual(JSON.parse(JSON.stringify(tampered.dailyLog)).map((r) => r.stock), JSON.parse(JSON.stringify(clean.dailyLog)).map((r) => r.stock));
  assert.equal(OPENING_REFERENCE_SALES.cookie, 22);
});

test('전략이 돌려준 결정 객체를 나중에 고쳐도 기록된 발주는 바뀌지 않고, 반환 결과도 고칠 수 없다', () => {
  let previous = null;
  const sneaky = {
    id: 'sneaky',
    name: '사후 변경',
    create() {
      return {
        decideOrders() {
          if (previous) previous.orders.cookie.quantity = 999;
          previous = ordersOf({ cookie: 3 });
          return previous;
        },
      };
    },
  };
  const result = runSimulation({ scenario: makeScenario({ walkIn: [{}, {}, {}] }), strategy: sneaky });
  assert.equal(result.preOpening.decision.orders.cookie.quantity, 3);
  assert.deepEqual(result.dailyLog.map((r) => r.decision?.orders.cookie.quantity ?? null), [3, 3, null]);
  assert.equal(result.metrics.byProduct.cookie.receivedQuantity, 9);
  // 반환 결과는 깊게 고정되어 있다
  assert.throws(() => { result.metrics.total.revenue = 1; }, TypeError);
  assert.throws(() => { result.dailyLog[0].stock.closing.cookie = 1; }, TypeError);
  assert.throws(() => { result.dailyLog.pop(); }, TypeError);
  assert.throws(() => { result.publicLog.history[0].sold.cookie = 5; }, TypeError);
  assert.throws(() => { result.preOpening.decision.orders.cookie.reason = 'x'; }, TypeError);
});

// ── 잘못된 결정과 반환값 ──────────────────────────────────

const valid = () => ordersOf(each(1));
const withEntry = (id, entry) => {
  const r = valid();
  r.orders[id] = entry;
  return r;
};
const INVALID_DECISIONS = [
  ['undefined', undefined, /orders/],
  ['null', null, /orders/],
  ['숫자', 5, /orders/],
  ['배열', [], /orders/],
  ['Promise', Promise.resolve(valid()), /Promise/],
  ['thenable', { ...valid(), then() {} }, /then/],
  ['orders 없음', {}, /orders/],
  ['orders가 배열', { orders: [] }, /orders/],
  ['상품 누락', (() => { const r = valid(); delete r.orders.cake; return r; })(), /cake/],
  ['알 수 없는 상품', (() => { const r = valid(); r.orders.coffee = { quantity: 1, reason: 'x' }; return r; })(), /coffee/],
  ['추가 항목', { ...valid(), discounts: {} }, /discounts/],
  ['항목이 숫자', withEntry('cookie', 3), /cookie/],
  ['음수 수량', withEntry('cookie', { quantity: -1, reason: 'x' }), /cookie.*수량/],
  ['소수 수량', withEntry('cookie', { quantity: 1.5, reason: 'x' }), /수량/],
  ['NaN 수량', withEntry('cookie', { quantity: NaN, reason: 'x' }), /수량/],
  ['Infinity 수량', withEntry('cookie', { quantity: Infinity, reason: 'x' }), /수량/],
  ['문자열 수량', withEntry('cookie', { quantity: '3', reason: 'x' }), /수량/],
  ['상한 초과 수량', withEntry('cookie', { quantity: MAX_ORDER_QUANTITY + 1, reason: 'x' }), /수량/],
  ['수량 없음', withEntry('cookie', { reason: 'x' }), /수량/],
  ['이유 없음', withEntry('cookie', { quantity: 1 }), /이유/],
  ['빈 이유', withEntry('cookie', { quantity: 1, reason: '   ' }), /이유/],
  ['이유가 문자열이 아님', withEntry('cookie', { quantity: 1, reason: 42 }), /이유/],
  ['너무 긴 이유', withEntry('cookie', { quantity: 1, reason: 'x'.repeat(MAX_REASON_LENGTH + 1) }), /이유/],
  ['항목 오타', withEntry('cookie', { quantity: 1, reason: 'x', qty: 2 }), /qty/],
  ['음수 예측', withEntry('cookie', { quantity: 1, reason: 'x', forecast: -1 }), /forecast/],
  ['NaN 예측', withEntry('cookie', { quantity: 1, reason: 'x', forecast: NaN }), /forecast/],
];

test('잘못된 의사결정 결과는 고치거나 무시하지 않고 오류로 시뮬레이션을 멈춘다', () => {
  const scenario = makeScenario({ walkIn: [{}, {}, {}, {}, {}, {}, {}] });
  for (const [label, bad] of INVALID_DECISIONS) {
    // 개업 전에 잘못된 결과
    assert.throws(
      () => runSimulation({ scenario, strategy: { id: 'bad', name: label, create: () => ({ decideOrders: () => bad }) } }),
      (e) => e instanceof StrategyDecisionError && e.day === -1 && e.strategyId === 'bad',
      label,
    );
    assert.throws(() => validateDecision(bad), (e) => e instanceof StrategyDecisionError && e.message.match(INVALID_DECISIONS.find((x) => x[0] === label)[2]) !== null, label);
    // 운영 중(4일차)에 잘못된 결과: 결과 없이 오류
    const late = { id: 'late', name: label, create: () => ({ decideOrders: (ctx) => (ctx.day === 4 ? bad : valid()) }) };
    assert.throws(() => runSimulation({ scenario, strategy: late }), (e) => e instanceof StrategyDecisionError && e.day === 4 && /4일차/.test(e.message), label);
  }
});

test('올바른 결정 결과: 0 발주, 상한 발주, 선택 항목 forecast는 그대로 기록된다', () => {
  const r = validateDecision({
    orders: {
      ...valid().orders,
      cookie: { quantity: MAX_ORDER_QUANTITY, reason: '상한', forecast: 12.5 },
      cake: { quantity: 0, reason: '재고 충분', forecast: null },
    },
  });
  assert.equal(r.orders.cookie.quantity, MAX_ORDER_QUANTITY);
  assert.equal(r.orders.cookie.forecast, 12.5);
  assert.equal(r.orders.cake.quantity, 0);
  assert.equal(r.orders.bagel.forecast, null, 'forecast를 생략하면 null');
  assert.ok(Object.isFrozen(r.orders.cookie));
  // 프로토타입이 없는 객체도 허용
  const bare = Object.create(null);
  bare.orders = valid().orders;
  assert.equal(validateDecision(bare).orders.sandwich.quantity, 1);
});

test('전략 정의와 실행 오류도 명확한 오류로 처리한다', () => {
  const scenario = makeScenario({ walkIn: [{}, {}] });
  const bad = [
    null,
    { id: 'Bad', name: 'x', create: () => ({ decideOrders: valid }) },
    { id: '', name: 'x', create: () => ({ decideOrders: valid }) },
    { id: 'ok', name: ' ', create: () => ({ decideOrders: valid }) },
    { id: 'ok', name: 'x' },
    { id: 'ok', name: 'x', create: () => null },
    { id: 'ok', name: 'x', create: () => ({}) },
    { id: 'ok', name: 'x', create: () => { throw new Error('생성 실패'); } },
  ];
  for (const strategy of bad) assert.throws(() => runSimulation({ scenario, strategy }), StrategyDecisionError);
  const boom = new Error('계산 실패');
  assert.throws(
    () => runSimulation({ scenario, strategy: { id: 'boom', name: 'b', create: () => ({ decideOrders: () => { throw boom; } }) } }),
    (e) => e instanceof StrategyDecisionError && e.cause === boom && /계산 실패/.test(e.message),
  );
  assert.throws(() => runComparison({ scenario, strategies: [] }), TypeError);
});

test('시나리오 형식 검사: 초기 재고가 0이 아니거나 수요 기록이 맞지 않으면 실행하지 않는다', () => {
  const ok = makeScenario({ walkIn: [{ cookie: 1 }] });
  const strategy = constantStrategy('c', each(0));
  const variants = [
    { ...ok, config: { ...ok.config, initialInventory: { ...ok.config.initialInventory, cookie: 3 } } },
    { ...ok, config: { ...ok.config, durationDays: 2 } },
    { ...ok, days: [{ ...ok.days[0], walkInDemand: { ...ok.days[0].walkInDemand, cookie: -1 } }] },
    { ...ok, days: [{ ...ok.days[0], totalDemand: { ...ok.days[0].totalDemand, cookie: 99 } }] },
    { ...ok, groupOrders: [{ id: 'G1', productId: 'cookie', quantity: 2, dueDay: 0, announcedDay: -2 }] },
    { ...ok, groupOrders: [{ id: 'G1', productId: 'coffee', quantity: 2, dueDay: 0, announcedDay: -2 }] },
  ];
  for (const scenario of variants) assert.throws(() => runSimulation({ scenario, strategy }), TypeError);
  assert.doesNotThrow(() => runSimulation({ scenario: ok, strategy }));
});

// ── 4단계 보완: 시나리오 입력 계약 ────────────────────────

/** 정상 시나리오를 복사해 일부만 바꾼다 */
function variant(base, change) {
  const s = JSON.parse(JSON.stringify(base));
  change(s);
  return s;
}

test('회귀: 시나리오 입력 계약을 어기면 전략 인스턴스를 만들기 전에 거부한다', () => {
  const base = makeScenario({ walkIn: Array.from({ length: 5 }, () => ({ cookie: 1 })) });
  const exam = makeScenario({ walkIn: Array.from({ length: 30 }, () => ({})) });
  const cases = {
    '예보 기간 4일': variant(base, (s) => { s.config.forecastHorizonDays = 4; }),
    '예보 기간 1일': variant(base, (s) => { s.config.forecastHorizonDays = 1; }),
    '예보 정확도 0.9': variant(base, (s) => { s.config.forecastAccuracy = 0.9; }),
    '시작 요일 변경': variant(base, (s) => { s.config.startDayOfWeek = 1; }),
    '날씨 객체': variant(base, (s) => { s.days[0].weather = { seed: 'PRIVATE', demand: 777 }; }),
    '알 수 없는 날씨': variant(base, (s) => { s.days[2].weather = 'snow'; }),
    '날씨 없음': variant(base, (s) => { delete s.days[1].weather; }),
    '요일 99': variant(base, (s) => { s.days[1].dayOfWeek = 99; }),
    '날짜와 맞지 않는 요일': variant(base, (s) => { s.days[0].dayOfWeek = 3; }),
    '요일 문자열': variant(base, (s) => { s.days[0].dayOfWeek = '0'; }),
    '시험기간 객체': variant(base, (s) => { s.days[1].isExamPeriod = { x: 1 }; }),
    '학사일정과 다른 시험기간': variant(base, (s) => { s.days[1].isExamPeriod = true; s.days[1].examPeriodName = '중간고사'; }),
    '시험기간 이름만 있음': variant(base, (s) => { s.days[1].examPeriodName = '중간고사'; }),
    '시험기간 날의 이름 누락': variant(exam, (s) => { s.days[21].examPeriodName = null; }),
    '시험기간 날의 여부 거짓': variant(exam, (s) => { s.days[22].isExamPeriod = false; }),
    '시험기간 이름 객체': variant(exam, (s) => { s.days[23].examPeriodName = { name: '중간고사' }; }),
    '운영 기간 0일': variant(base, (s) => { s.days = []; s.config.durationDays = 0; }),
    '운영 기간 91일': makeScenario({ walkIn: Array.from({ length: MAX_ENGINE_DAYS + 1 }, () => ({})) }),
    '운영 기간 표기 불일치': variant(base, (s) => { s.config.durationDays = 6; }),
    '수요 기록 없음': variant(base, (s) => { delete s.days[3].walkInDemand; }),
    '설정 없음': variant(base, (s) => { delete s.config; }),
  };
  for (const [label, scenario] of Object.entries(cases)) {
    let created = 0;
    const strategy = { id: 'never', name: 'n', create: () => { created++; return { decideOrders: () => ordersOf(each(0)) }; } };
    assert.throws(() => runSimulation({ scenario, strategy }), (e) => e instanceof TypeError && /시나리오 형식 오류/.test(e.message), label);
    assert.throws(() => runComparison({ scenario, strategies: [strategy] }), TypeError, label);
    assert.equal(created, 0, `${label}: 전략 인스턴스를 만들면 안 된다`);
  }
  // 기준 시나리오와 시험기간이 들어간 30일 손 시나리오, 90일 시나리오는 통과한다
  assert.doesNotThrow(() => assertScenario(base));
  assert.doesNotThrow(() => assertScenario(exam));
  assert.doesNotThrow(() => assertScenario(makeScenario({ walkIn: Array.from({ length: MAX_ENGINE_DAYS }, () => ({})) })));
  assert.equal(MAX_ENGINE_DAYS, 90);
});

test('정상 생성 시나리오(30·60·90일)와 손 계산 시나리오는 입력 계약을 통과한다', () => {
  for (const durationDays of DURATION_OPTIONS) {
    for (let i = 0; i < 50; i++) assert.doesNotThrow(() => assertScenario(generateScenario({ seed: `contract-${i}`, durationDays })));
  }
  assert.doesNotThrow(() => assertScenario(makeScenario({ walkIn: [{}] })));
});

test('회귀: 공개 예보 기간을 바꾼 시나리오로 개업 전 관측에 0~1일차 밖의 날씨가 새지 않는다', () => {
  const scenario = variant(makeScenario({ walkIn: Array.from({ length: 5 }, () => ({})) }), (s) => { s.config.forecastHorizonDays = 4; });
  const calls = [];
  assert.throws(() => runSimulation({ scenario, strategy: constantStrategy('c', each(0), { calls }) }), TypeError);
  assert.equal(calls.length, 0, '전략은 한 번도 호출되지 않는다');
});

// ── 4단계 보완: 비동기 전략 ───────────────────────────────

/** 처리되지 않은 Promise 거부가 생기는지 지켜본다 */
async function collectUnhandled(fn) {
  const seen = [];
  const onUnhandled = (reason) => seen.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    fn();
    // 마이크로태스크와 다음 이벤트 루프까지 기다린다
    await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  return seen;
}

test('회귀: async 전략은 명확한 오류로 거부되고, 그 Promise의 거부가 처리되지 않은 오류로 남지 않는다', async () => {
  const scenario = makeScenario({ walkIn: Array.from({ length: 6 }, () => ({ cookie: 2 })) });
  const strategies = {
    '개업 전 async 오류': [{ id: 'async-throw', name: 'a', create: () => ({ async decideOrders() { throw new Error('비동기 실패'); } }) }, -1],
    '3일차 async 오류': [
      {
        id: 'async-late',
        name: 'a',
        create: () => ({
          decideOrders(ctx) {
            if (ctx.day === 3) return Promise.reject(new Error('3일차 비동기 실패'));
            return ordersOf(each(1));
          },
        }),
      },
      3,
    ],
    '정상 값으로 끝나는 async': [{ id: 'async-ok', name: 'a', create: () => ({ async decideOrders() { return ordersOf(each(1)); } }) }, -1],
  };
  for (const [label, [strategy, day]] of Object.entries(strategies)) {
    let caught = null;
    const unhandled = await collectUnhandled(() => {
      try {
        runSimulation({ scenario, strategy });
      } catch (e) {
        caught = e;
      }
    });
    assert.ok(caught instanceof StrategyDecisionError, label);
    assert.equal(caught.strategyId, strategy.id, label);
    assert.equal(caught.day, day, label);
    assert.match(caught.message, new RegExp(`전략 ${strategy.id}.*${day}일차.*동기 함수`), label);
    assert.deepEqual(unhandled, [], `${label}: 처리되지 않은 거부`);
  }
  // async create도 거부되고 처리되지 않은 거부를 남기지 않는다
  let createError = null;
  const unhandled = await collectUnhandled(() => {
    try {
      runSimulation({ scenario, strategy: { id: 'async-create', name: 'a', create: async () => { throw new Error('생성 실패'); } } });
    } catch (e) {
      createError = e;
    }
  });
  assert.ok(createError instanceof StrategyDecisionError && /create\(\)는 동기 함수/.test(createError.message));
  assert.deepEqual(unhandled, []);
  // 오류를 처리한 뒤 다른 정상 시뮬레이션을 실행할 수 있다
  const ok = runSimulation({ scenario, strategy: constantStrategy('after', { cookie: 2 }) });
  assert.equal(ok.metrics.byProduct.cookie.soldQuantity, 12);
});

// ── 4단계 보완: 수요 예측(forecast)과 결정 기록 ───────────

test('forecast: 다음 날(arrivalDay) 정가 총수요 예측으로 기록되고, 0은 유효하며 생략하면 null이다', () => {
  const scenario = makeScenario({
    walkIn: Array.from({ length: 4 }, () => ({ cookie: 3 })),
    groupOrders: [{ productId: 'cookie', quantity: 10, dueDay: 2, announcedDay: -1 }],
  });
  const seen = [];
  // 예상 매장 수요(참고 판매량) + 납품일이 arrivalDay인 접수된 단체 주문
  const forecaster = {
    id: 'forecaster',
    name: '예측 기록 테스트',
    create: () => ({
      decideOrders(ctx) {
        const group = ctx.observation.knownGroupOrders.filter((o) => o.dueDay === ctx.arrivalDay && o.productId === 'cookie');
        seen.push({ day: ctx.day, arrivalDay: ctx.arrivalDay, due: ctx.observation.knownGroupOrders.map((o) => o.dueDay) });
        const result = ordersOf({ cookie: 5 });
        result.orders.cookie.forecast = ctx.openingReferenceSales.cookie + group.reduce((s, o) => s + o.quantity, 0);
        result.orders.cake.forecast = 0;
        return result;
      },
    }),
  };
  const { preOpening, dailyLog } = runSimulation({ scenario, strategy: forecaster });
  const decisions = [preOpening.decision, ...dailyLog.map((r) => r.decision).filter(Boolean)];
  assert.deepEqual(decisions.map((d) => [d.arrivalDay, d.orders.cookie.forecast, d.orders.cookie.quantity]), [
    [0, 22, 5],
    [1, 22, 5],
    [2, 32, 5],
    [3, 22, 5],
  ]);
  assert.ok(decisions.every((d) => d.orders.cake.forecast === 0 && d.orders.bagel.forecast === null));
  // knownGroupOrders에는 당일 납품 주문도 들어 있다: 2일차 결정 시점에 납품일 2인 주문이 보이지만 arrivalDay(3) 대상이 아니다
  assert.deepEqual(seen.find((x) => x.day === 2), { day: 2, arrivalDay: 3, due: [2] });
  // 예측 비교 대상(내부 기록): arrivalDay의 실제 총수요
  assert.equal(dailyLog[2].walkIn.demand.cookie + dailyLog[2].groupOrders.reduce((s, g) => s + g.quantity, 0), 13);
});

test('결정 기록(basis)에는 결정 시점의 관측 정보, 상품별 재고, 입고 묶음별 잔여 수량과 만료일이 들어 있다', () => {
  const calls = [];
  const result = runSimulation({
    scenario: makeScenario({ walkIn: [{ bagel: 3 }, { bagel: 1 }, {}] }),
    strategy: constantStrategy('b', { bagel: 5 }, { calls }),
  });
  const decisions = [result.preOpening.decision, ...result.dailyLog.map((r) => r.decision).filter(Boolean)];
  assert.equal(decisions.length, calls.length);
  decisions.forEach((d, i) => {
    assert.deepEqual(Object.keys(d.basis).sort(), ['lots', 'observation', 'stock']);
    assert.deepEqual(d.basis.lots, calls[i].inventory.lots);
    assert.deepEqual(d.basis.observation, calls[i].observation);
    for (const id of PRODUCT_IDS) {
      assert.equal(d.basis.lots.filter((l) => l.productId === id).reduce((s, l) => s + l.quantity, 0), d.basis.stock[id]);
    }
  });
  assert.deepEqual(decisions[1].basis.lots.map((l) => ({ ...l })), [{ productId: 'bagel', receivedDay: 0, expiryDay: 1, quantity: 2 }]);
  assert.deepEqual([...decisions[0].basis.lots], [], '개업 전에는 재고 없음');
  // 전체 운영 기록을 결정마다 다시 저장하지 않는다
  for (const d of decisions) assert.ok(!('history' in d.basis) && !('orderHistory' in d.basis));
});

test('회귀: 날짜 배열에 빈 항목(희소 배열)이 있으면 전략 인스턴스를 만들기 전에 거부한다', () => {
  const length = 5;
  for (const missing of [0, 2, length - 1]) {
    for (const runner of ['runSimulation', 'runComparison']) {
      const scenario = makeScenario({ walkIn: Array.from({ length }, () => ({ cookie: 1 })) });
      delete scenario.days[missing];
      assert.equal(scenario.days.length, length, '길이는 그대로이고 항목만 비어 있다');
      assert.ok(!(missing in scenario.days));
      let created = 0;
      let decided = 0;
      const strategy = {
        id: 'sparse',
        name: '희소 배열',
        create: () => {
          created++;
          return { decideOrders: () => { decided++; return ordersOf(each(1)); } };
        },
      };
      const run = runner === 'runSimulation'
        ? () => runSimulation({ scenario, strategy })
        : () => runComparison({ scenario, strategies: [strategy] });
      assert.throws(
        run,
        (e) => e instanceof TypeError && new RegExp(`시나리오 형식 오류: ${missing}일차`).test(e.message),
        `${runner}, ${missing}일차 누락`,
      );
      assert.equal(created, 0, `${runner}, ${missing}일차: 인스턴스 생성 0회`);
      assert.equal(decided, 0, `${runner}, ${missing}일차: 전략 호출 0회`);
    }
  }
});
