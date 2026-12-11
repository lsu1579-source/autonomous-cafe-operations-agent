import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PRODUCTS, PRODUCT_IDS } from '../src/config/products.js';
import {
  MAX_CUMULATIVE_QUANTITY,
  MAX_DAY,
  MAX_QUANTITY_PER_OPERATION,
  PRE_OPENING_DAY,
  computeArrivalDay,
  computeExpiryDay,
  createInventory,
} from '../src/sim/inventory.js';
import { createRng } from '../src/sim/random.js';
import { findPrivateModuleAccess } from './support/importGuard.js';

const ZERO = Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0])));

/** 수량 보존: 누적 입고 = 누적 판매 + 누적 폐기 + 현재 재고 (상품별) */
function assertConservation(inv, label = '') {
  const { received, sold, disposed } = inv.getTotals();
  const stock = inv.getStockByProduct();
  for (const id of PRODUCT_IDS) {
    assert.equal(received[id], sold[id] + disposed[id] + stock[id], `${label} ${id}`);
    assert.ok(stock[id] >= 0 && sold[id] >= 0 && disposed[id] >= 0, `${label} ${id} 음수`);
  }
  for (const lot of inv.getLots()) assert.ok(lot.remaining > 0 && lot.remaining <= lot.receivedQuantity);
}

/** 상태 전체(재고, 누적 수량, 입고 대기, 내부 날짜)를 비교 가능한 값으로 만든다. 실패한 호출이 상태를 바꾸지 않았는지 확인용. */
const snapshot = (inv) =>
  JSON.stringify({
    lots: inv.getLots(),
    totals: inv.getTotals(),
    pending: inv.getPendingDeliveries(),
    dayState: inv.getDayState(),
  });

/** 호출이 오류를 내고 상태를 전혀 바꾸지 않는지 확인한다. */
function assertRejectedWithoutChange(inv, call, expected, label) {
  const before = snapshot(inv);
  assert.throws(call, expected, label);
  assert.equal(snapshot(inv), before, `${label}: 상태가 바뀌면 안 된다`);
}

// ── 초기 상태, 입고, 조회 ─────────────────────────────────

test('초기 재고는 모든 상품 0개이고 묶음·발주·누적 기록이 없다', () => {
  const inv = createInventory();
  assert.deepEqual({ ...inv.getStockByProduct() }, { ...ZERO });
  for (const id of PRODUCT_IDS) {
    assert.equal(inv.getStockQuantity(id), 0);
    assert.equal(inv.getSellableQuantity(id, 0), 0);
  }
  assert.deepEqual([...inv.getLots()], []);
  assert.deepEqual([...inv.getPendingDeliveries()], []);
  assert.deepEqual({ ...inv.getDayState() }, { lastProcessedDay: null, lastClosedDay: null });
  const totals = inv.getTotals();
  for (const key of ['received', 'sold', 'disposed']) assert.deepEqual({ ...totals[key] }, { ...ZERO });
});

test('정상 입고: 묶음에 상품 ID, 입고일, 만료일, 잔여 수량이 기록되고 조회된다', () => {
  const inv = createInventory();
  const lot = inv.receive('cake', 4, 3);
  assert.deepEqual({ ...lot }, {
    lotId: lot.lotId,
    productId: 'cake',
    receivedDay: 3,
    expiryDay: 5,
    receivedQuantity: 4,
    remaining: 4,
  });
  assert.equal(inv.getStockQuantity('cake'), 4);
  assert.equal(inv.getStockByProduct().cake, 4);
  assert.equal(inv.getStockByProduct().cookie, 0);
  assert.equal(inv.getSellableQuantity('cake', 3), 4);
  assert.deepEqual(inv.getLots('cake').map((l) => l.remaining), [4]);
  assert.deepEqual([...inv.getLots('cookie')], []);
  assert.equal(inv.getTotals().received.cake, 4);
  assert.equal(inv.receive('cake', 0, 3), null, '수량 0은 묶음을 만들지 않는다');
  assert.equal(inv.getLots().length, 1);
});

test('같은 상품의 서로 다른 입고일 묶음은 보관기한을 따로 관리한다', () => {
  const inv = createInventory();
  inv.receive('bagel', 5, 0); // 0~1일차 판매
  inv.receive('bagel', 3, 1); // 1~2일차 판매
  assert.deepEqual(
    inv.getLots('bagel').map((l) => [l.receivedDay, l.expiryDay, l.remaining]),
    [
      [0, 1, 5],
      [1, 2, 3],
    ],
  );
  assert.equal(inv.getStockQuantity('bagel'), 8);
  inv.closeDay(1);
  // 1일차 마감: 0일차 묶음만 만료되어 폐기, 1일차 묶음은 남는다.
  assert.deepEqual(inv.getLots('bagel').map((l) => [l.receivedDay, l.remaining]), [[1, 3]]);
  assert.equal(inv.getTotals().disposed.bagel, 5);
  assert.equal(inv.getSellableQuantity('bagel', 2), 3);
  assertConservation(inv);
});

// ── 보관기한 경계값 ──────────────────────────────────────

test('만료일 = 입고일 + 보관기한 - 1 (요구사항의 0일차 입고 예시)', () => {
  const expected = { sandwich: 0, bagel: 1, cake: 2, pudding: 4, cookie: 6 };
  for (const id of PRODUCT_IDS) assert.equal(computeExpiryDay(id, 0), expected[id], id);
  for (const p of PRODUCTS) assert.equal(computeExpiryDay(p.id, 10), 10 + p.shelfLifeDays - 1);
});

for (const product of PRODUCTS) {
  const { id, name, shelfLifeDays } = product;
  for (const receivedDay of [0, 7]) {
    const expiry = receivedDay + shelfLifeDays - 1;
    test(`보관기한 경계: ${name}(${shelfLifeDays}일) ${receivedDay}일차 입고 → ${expiry}일차까지 판매`, () => {
      // 판매 가능 기간 안의 모든 날과, 만료 다음 날을 확인한다.
      const inv = createInventory();
      inv.receive(id, 2, receivedDay);
      for (let d = receivedDay; d <= expiry; d++) assert.equal(inv.getSellableQuantity(id, d), 2, `day ${d}`);
      assert.equal(inv.getSellableQuantity(id, expiry + 1), 0, '만료 다음 날');
      assert.equal(inv.getExpiringStock(expiry).quantities[id], 2, '만료일에 당일 만료 재고로 조회');
      if (shelfLifeDays > 1) assert.equal(inv.getExpiringStock(expiry - 1).quantities[id], 0);

      // 만료일 당일에는 판매된다.
      const onExpiry = createInventory();
      onExpiry.receive(id, 2, receivedDay);
      assert.equal(onExpiry.sell(id, 1, expiry).sold, 1);

      // 만료일 마감 때 남은 수량이 폐기된다. 그 전날 마감에는 폐기되지 않는다.
      if (shelfLifeDays > 1) assert.equal(onExpiry.getStockQuantity(id), 1);
      const dayBefore = createInventory();
      dayBefore.receive(id, 2, receivedDay);
      if (shelfLifeDays > 1) assert.equal(dayBefore.closeDay(expiry - 1).disposed[id], 0);
      assert.equal(dayBefore.closeDay(expiry).disposed[id], 2);
      assert.equal(dayBefore.getStockQuantity(id), 0);

      // 만료일이 지나면 판매되지 않는다 (마감을 건너뛴 경우에도).
      const late = createInventory();
      late.receive(id, 2, receivedDay);
      const result = late.sell(id, 2, expiry + 1);
      assert.equal(result.sold, 0);
      assert.equal(result.evaluation.unmet, 2);
      assertConservation(late);
    });
  }
}

test('샌드위치는 입고 당일만 판매되고, 그날 마감에 남은 수량이 폐기된다', () => {
  const inv = createInventory();
  inv.receive('sandwich', 10, 4);
  assert.equal(inv.sell('sandwich', 6, 4).sold, 6);
  assert.equal(inv.closeDay(4).disposed.sandwich, 4);
  assert.equal(inv.getStockQuantity('sandwich'), 0);
  assert.equal(inv.sell('sandwich', 1, 5).sold, 0);
  assertConservation(inv);
});

// ── 판매 ────────────────────────────────────────────────

test('FIFO: 먼저 입고된 묶음부터 판매하고, 여러 묶음에 걸쳐 판매한다', () => {
  const inv = createInventory();
  const a = inv.receive('cookie', 3, 0);
  const b = inv.receive('cookie', 2, 1);
  const c = inv.receive('cookie', 4, 2);
  const result = inv.sell('cookie', 6, 2);
  assert.equal(result.sold, 6);
  assert.ok(result.lots.every((l) => l.productId === 'cookie'), '판매 묶음 정보에 상품 ID 포함');
  assert.deepEqual(
    result.lots.map((l) => [l.lotId, l.quantity]),
    [
      [a.lotId, 3],
      [b.lotId, 2],
      [c.lotId, 1],
    ],
  );
  // 다 팔린 묶음은 사라지고, 마지막 묶음만 남는다.
  assert.deepEqual(inv.getLots('cookie').map((l) => [l.lotId, l.remaining]), [[c.lotId, 3]]);
  assertConservation(inv);
});

test('같은 날 여러 번 입고된 묶음도 입고 순서대로 판매한다', () => {
  const inv = createInventory();
  const first = inv.receive('pudding', 1, 0);
  const second = inv.receive('pudding', 1, 0);
  assert.deepEqual(inv.sell('pudding', 1, 0).lots.map((l) => l.lotId), [first.lotId]);
  assert.deepEqual(inv.getLots('pudding').map((l) => l.lotId), [second.lotId]);
});

test('재고 부족 시 보유 수량까지만 판매하고, 요청·판매·미충족 수량을 구분한다', () => {
  const inv = createInventory();
  inv.receive('cake', 4, 0);
  const result = inv.sell('cake', 10, 0);
  assert.equal(result.sold, 4);
  assert.deepEqual({ ...result.evaluation }, { requested: 10, unmet: 6 });
  assert.equal(inv.getStockQuantity('cake'), 0);
  const empty = inv.sell('cake', 3, 0);
  assert.equal(empty.sold, 0);
  assert.deepEqual({ ...empty.evaluation }, { requested: 3, unmet: 3 });
  const zero = inv.sell('cake', 0, 0);
  assert.equal(zero.sold, 0);
  assert.deepEqual({ ...zero.evaluation }, { requested: 0, unmet: 0 });
  assert.equal(inv.getTotals().sold.cake, 4);
  assertConservation(inv);
});

test('판매 결과: 요청·미충족 수량은 evaluation 안에만 있다 (전략·에이전트 전달 방지용 분리)', () => {
  const inv = createInventory();
  inv.receive('bagel', 1, 0);
  const result = inv.sell('bagel', 5, 0);
  assert.deepEqual(Object.keys(result).sort(), ['day', 'evaluation', 'lots', 'productId', 'sold']);
  const outside = JSON.stringify({ ...result, evaluation: undefined });
  assert.doesNotMatch(outside, /requested|unmet/);
});

test('당일 만료 예정 재고를 조회하고, 그 재고만 따로 판매한다', () => {
  const inv = createInventory();
  const old = inv.receive('bagel', 3, 0); // 1일차 만료
  const fresh = inv.receive('bagel', 5, 1); // 2일차 만료
  inv.receive('pudding', 2, 1); // 5일차 만료
  const expiring = inv.getExpiringStock(1);
  assert.deepEqual({ ...expiring.quantities }, { ...ZERO, bagel: 3 });
  assert.deepEqual(expiring.lots.map((l) => l.lotId), [old.lotId]);

  // 만료 예정 재고보다 많이 요청해도 만료 예정 묶음에서만 판매한다.
  const result = inv.sellExpiring('bagel', 10, 1);
  assert.equal(result.sold, 3);
  assert.deepEqual({ ...result.evaluation }, { requested: 10, unmet: 7 });
  assert.deepEqual(result.lots.map((l) => l.lotId), [old.lotId]);
  assert.deepEqual(inv.getLots('bagel').map((l) => [l.lotId, l.remaining]), [[fresh.lotId, 5]]);
  // 당일 만료 예정 재고가 없는 상품은 판매되지 않는다.
  assert.equal(inv.sellExpiring('pudding', 1, 1).sold, 0);
  assert.equal(inv.getStockQuantity('pudding'), 2);
  assert.deepEqual({ ...inv.getExpiringStock(1).quantities }, { ...ZERO });
  assertConservation(inv);
});

// ── 마감과 폐기 ─────────────────────────────────────────

test('마감 폐기: 상품별 폐기 수량을 돌려주고, 같은 날 다시 마감해도 중복 폐기하지 않는다', () => {
  const inv = createInventory();
  inv.receive('sandwich', 5, 0);
  inv.receive('bagel', 4, 0);
  inv.receive('cookie', 6, 0);
  inv.sell('sandwich', 2, 0);
  const first = inv.closeDay(0);
  assert.deepEqual({ ...first.disposed }, { ...ZERO, sandwich: 3 });
  assert.deepEqual(first.lots.map((l) => ({ ...l })), [
    { lotId: first.lots[0].lotId, productId: 'sandwich', receivedDay: 0, expiryDay: 0, quantity: 3 },
  ]);
  const again = inv.closeDay(0);
  assert.deepEqual({ ...again.disposed }, { ...ZERO });
  assert.equal(inv.getTotals().disposed.sandwich, 3);

  const second = inv.closeDay(1);
  assert.deepEqual({ ...second.disposed }, { ...ZERO, bagel: 4 });
  assert.deepEqual({ ...inv.closeDay(1).disposed }, { ...ZERO });
  assert.equal(inv.getStockByProduct().cookie, 6);
  assertConservation(inv);
});

test('마감한 날에는 입고·판매할 수 없고, 마감했던 과거 날짜로 돌아갈 수 없다', () => {
  const inv = createInventory();
  inv.receive('cookie', 3, 0);
  inv.closeDay(0);
  assert.throws(() => inv.sell('cookie', 1, 0), /마감/);
  assert.throws(() => inv.sellExpiring('cookie', 1, 0), /마감/);
  assert.throws(() => inv.receive('cookie', 1, 0), /마감/);
  inv.closeDay(2);
  assert.throws(() => inv.closeDay(1), RangeError);
  assert.throws(() => inv.sell('cookie', 1, 1), RangeError);
  assert.equal(inv.sell('cookie', 1, 3).sold, 1);
  assertConservation(inv);
});

test('마감을 건너뛴 날의 만료 재고도 다음 마감 때 폐기된다', () => {
  const inv = createInventory();
  inv.receive('sandwich', 2, 0);
  inv.receive('bagel', 2, 0);
  const result = inv.closeDay(3);
  assert.deepEqual({ ...result.disposed }, { ...ZERO, sandwich: 2, bagel: 2 });
  assertConservation(inv);
});

// ── 발주와 다음 날 입고 ─────────────────────────────────

test('발주한 상품은 다음 날 아침에 입고되고, 개업 전 발주는 0일차에 입고된다', () => {
  assert.equal(computeArrivalDay(PRE_OPENING_DAY), 0);
  assert.equal(computeArrivalDay(4), 5);
  const inv = createInventory();
  const order = inv.scheduleDelivery('cake', 6, PRE_OPENING_DAY);
  assert.deepEqual({ ...order }, { productId: 'cake', quantity: 6, orderDay: -1, arrivalDay: 0 });
  assert.equal(inv.getStockQuantity('cake'), 0, '발주만으로는 재고가 늘지 않는다');
  assert.equal(inv.scheduleDelivery('cookie', 0, PRE_OPENING_DAY), null, '수량 0은 등록하지 않는다');
  assert.equal(inv.getPendingDeliveries().length, 1);

  const received = inv.receiveScheduledDeliveries(0);
  assert.deepEqual(received.map((l) => [l.productId, l.receivedDay, l.expiryDay, l.remaining]), [['cake', 0, 2, 6]]);
  assert.equal(inv.getPendingDeliveries().length, 0);

  // 0일차 마감 후 발주 → 1일차 아침 입고. 0일차에는 입고되지 않는다.
  inv.sell('cake', 1, 0);
  inv.closeDay(0);
  inv.scheduleDelivery('cake', 2, 0);
  inv.scheduleDelivery('bagel', 3, 0);
  assert.deepEqual(inv.getPendingDeliveries().map((o) => o.arrivalDay), [1, 1]);
  assert.equal(inv.receiveScheduledDeliveries(1).length, 2);
  assert.deepEqual(inv.getLots('cake').map((l) => [l.receivedDay, l.remaining]), [
    [0, 5],
    [1, 2],
  ]);
  assert.deepEqual([...inv.receiveScheduledDeliveries(1)], [], '같은 날 다시 불러도 중복 입고되지 않는다');
  assertConservation(inv);
});

test('입고 처리하지 않고 지나간 발주가 있으면 수량 누락을 막기 위해 오류를 내고 상태를 바꾸지 않는다', () => {
  const inv = createInventory();
  inv.scheduleDelivery('bagel', 4, 0); // 1일차 도착
  const before = snapshot(inv);
  assert.throws(() => inv.receiveScheduledDeliveries(2), /입고 처리되지 않은 발주/);
  assert.equal(snapshot(inv), before);
  assert.equal(inv.receiveScheduledDeliveries(1).length, 1);
});

// ── 잘못된 입력 ──────────────────────────────────────────

test('잘못된 상품 ID를 거부하고 상태를 바꾸지 않는다', () => {
  const inv = createInventory();
  inv.receive('cookie', 1, 0);
  const before = snapshot(inv);
  for (const bad of ['coffee', '', 'Sandwich', ' sandwich', '__proto__', 'constructor', null, undefined, 1, {}]) {
    assert.throws(() => inv.receive(bad, 1, 0), TypeError, String(bad));
    assert.throws(() => inv.sell(bad, 1, 0), TypeError, String(bad));
    assert.throws(() => inv.sellExpiring(bad, 1, 0), TypeError, String(bad));
    assert.throws(() => inv.scheduleDelivery(bad, 1, 0), TypeError, String(bad));
    assert.throws(() => inv.getStockQuantity(bad), TypeError, String(bad));
    assert.throws(() => inv.getSellableQuantity(bad, 0), TypeError, String(bad));
    assert.throws(() => computeExpiryDay(bad, 0), TypeError, String(bad));
  }
  assert.throws(() => inv.getLots(null), TypeError);
  assert.equal(snapshot(inv), before);
});

test('음수·소수·비숫자 수량을 거부하고 상태를 바꾸지 않는다', () => {
  const inv = createInventory();
  inv.receive('cookie', 5, 0);
  const before = snapshot(inv);
  for (const bad of [-1, 1.5, 0.1, NaN, Infinity, -Infinity, '3', null, undefined, 2 ** 53, [2], true]) {
    assert.throws(() => inv.receive('cookie', bad, 0), RangeError, String(bad));
    assert.throws(() => inv.sell('cookie', bad, 0), RangeError, String(bad));
    assert.throws(() => inv.sellExpiring('cookie', bad, 0), RangeError, String(bad));
    assert.throws(() => inv.scheduleDelivery('cookie', bad, 0), RangeError, String(bad));
  }
  assert.equal(snapshot(inv), before);
});

test('비정상적인 날짜를 거부하고 상태를 바꾸지 않는다', () => {
  const inv = createInventory();
  inv.receive('cookie', 5, 2);
  const before = snapshot(inv);
  const badDays = [-1, -5, 1.5, NaN, Infinity, '3', null, undefined, 2 ** 53];
  for (const bad of badDays) {
    assert.throws(() => inv.receive('cookie', 1, bad), RangeError, `receive ${String(bad)}`);
    assert.throws(() => inv.sell('cookie', 1, bad), RangeError, `sell ${String(bad)}`);
    assert.throws(() => inv.sellExpiring('cookie', 1, bad), RangeError, `sellExpiring ${String(bad)}`);
    assert.throws(() => inv.closeDay(bad), RangeError, `closeDay ${String(bad)}`);
    assert.throws(() => inv.receiveScheduledDeliveries(bad), RangeError, `receiveScheduled ${String(bad)}`);
    assert.throws(() => inv.getSellableQuantity('cookie', bad), RangeError);
    assert.throws(() => inv.getExpiringStock(bad), RangeError);
    assert.throws(() => computeExpiryDay('cookie', bad), RangeError);
  }
  // 발주일은 개업 전날(-1)까지 허용하고, 그보다 이전이나 소수는 거부한다.
  for (const bad of [-2, 0.5, NaN, '1']) {
    assert.throws(() => inv.scheduleDelivery('cookie', 1, bad), RangeError, `order ${String(bad)}`);
    assert.throws(() => computeArrivalDay(bad), RangeError);
  }
  // 날짜 역행: 2일차 작업 뒤에 1일차 작업은 거부한다.
  assert.throws(() => inv.receive('cookie', 1, 1), RangeError);
  assert.throws(() => inv.sell('cookie', 1, 1), RangeError);
  assert.throws(() => inv.scheduleDelivery('cookie', 1, 1), RangeError);
  assert.equal(snapshot(inv), before);
});

// ── 외부 변경 방지와 독립성 ─────────────────────────────

test('반환된 재고 정보를 바깥에서 고쳐도 내부 재고는 바뀌지 않는다', () => {
  const inv = createInventory();
  const lot = inv.receive('cake', 3, 0);
  inv.scheduleDelivery('cake', 2, 0);
  const before = snapshot(inv);
  const attempts = [
    () => {
      lot.remaining = 100;
    },
    () => {
      inv.getLots()[0].remaining = 100;
    },
    () => {
      inv.getLots().push({ productId: 'cake', remaining: 9 });
    },
    () => {
      inv.getStockByProduct().cake = 100;
    },
    () => {
      inv.getTotals().received.cake = 100;
    },
    () => {
      inv.getExpiringStock(2).quantities.cake = 0;
    },
    () => {
      inv.getPendingDeliveries()[0].quantity = 50;
    },
    () => {
      inv.sell('cake', 1, 0).lots[0].quantity = 99;
    },
    () => {
      inv.closeDay(0).disposed.cake = 99;
    },
    () => {
      inv.receive = () => null;
    },
  ];
  for (const attempt of attempts) assert.throws(attempt, TypeError);
  // 위에서 정상 판매 1개와 0일차 마감만 실제로 반영된다.
  assert.equal(inv.getStockQuantity('cake'), 2);
  assert.equal(inv.getPendingDeliveries()[0].quantity, 2);
  assert.notEqual(snapshot(inv), before);
  assertConservation(inv);
});

test('재고 인스턴스는 서로 독립적이다 (전략별 재고)', () => {
  const a = createInventory();
  const b = createInventory();
  a.receive('cookie', 5, 0);
  a.scheduleDelivery('bagel', 3, 0);
  a.sell('cookie', 2, 0);
  a.closeDay(0);
  assert.deepEqual({ ...b.getStockByProduct() }, { ...ZERO });
  assert.deepEqual([...b.getPendingDeliveries()], []);
  // a가 마감한 날짜도 b에는 영향이 없다.
  b.receive('cookie', 1, 0);
  assert.equal(b.sell('cookie', 1, 0).sold, 1);
  assert.equal(a.getStockQuantity('cookie'), 3);
  assert.equal(b.getStockQuantity('cookie'), 0);
});

// ── 수량 보존 (무작위 장기 운영) ────────────────────────

test('수량 보존: 무작위 장기 운영에서도 누적 입고 = 누적 판매 + 누적 폐기 + 현재 재고', () => {
  for (let s = 0; s < 30; s++) {
    const rng = createRng(`inventory-${s}`);
    const inv = createInventory();
    let soldSum = 0;
    let disposedSum = 0;
    let lastOrders = [];
    for (const id of PRODUCT_IDS) inv.scheduleDelivery(id, rng.int(0, 20), PRE_OPENING_DAY);
    for (let day = 0; day < 90; day++) {
      inv.receiveScheduledDeliveries(day);
      for (const id of PRODUCT_IDS) {
        const sellable = inv.getSellableQuantity(id, day);
        const expiringBefore = inv.getExpiringStock(day).quantities[id];
        if (rng.next() < 0.3) {
          const r = inv.sellExpiring(id, rng.int(0, 10), day);
          assert.ok(r.sold <= expiringBefore);
          soldSum += r.sold;
        }
        const requested = rng.int(0, 25);
        const r = inv.sell(id, requested, day);
        assert.equal(r.sold + r.evaluation.unmet, requested);
        assert.ok(r.sold <= sellable);
        for (const taken of r.lots) assert.ok(taken.expiryDay >= day && taken.receivedDay <= day, '만료·미입고 묶음 판매 금지');
        soldSum += r.sold;
      }
      const closed = inv.closeDay(day);
      disposedSum += Object.values(closed.disposed).reduce((a, b) => a + b, 0);
      for (const lot of inv.getLots()) assert.ok(lot.expiryDay > day, '마감 후 만료 묶음이 남으면 안 된다');
      assertConservation(inv, `seed ${s} day ${day}`);
      lastOrders = PRODUCT_IDS.map((id) => inv.scheduleDelivery(id, rng.int(0, 20), day)).filter(Boolean);
    }
    const totals = inv.getTotals();
    const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    assert.equal(sum(totals.sold), soldSum);
    assert.equal(sum(totals.disposed), disposedSum);
    // 마지막 날 마감 후 발주(수량 0 제외)만 입고 대기로 남는다. 입고 대기 수량은 재고 보존식에 포함되지 않는다.
    assert.deepEqual([...inv.getPendingDeliveries()], lastOrders);
    assert.ok(inv.getPendingDeliveries().every((o) => o.arrivalDay === 90));
  }
});

// ── 정보 접근 ───────────────────────────────────────────

test('재고 모듈은 실제 수요·시나리오·시드·난수 모듈에 직접·간접으로 의존하지 않는다', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const name = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name;
  const violations = findPrivateModuleAccess({
    root,
    restrictedDirs: ['src/sim/inventory.js'],
    privateModules: ['src/sim/demandModel.js', 'src/sim/scenario.js', 'src/sim/random.js', 'src/sim/seed.js', 'src/sim/discountDemand.js'],
    projectBasePaths: [`/${name}/`],
  });
  assert.deepEqual(violations.map(String), []);
});

// ── 4단계 보완: 묶음별 반환 정보 ──────────────────────────

test('판매·만료 판매·폐기 결과의 묶음 정보에 상품 ID가 포함된다', () => {
  const inv = createInventory();
  inv.receive('bagel', 3, 0);
  inv.receive('cookie', 2, 0);
  const keys = ['expiryDay', 'lotId', 'productId', 'quantity', 'receivedDay'];
  const sale = inv.sell('bagel', 1, 0);
  assert.deepEqual(Object.keys(sale.lots[0]).sort(), keys);
  assert.equal(sale.lots[0].productId, 'bagel');
  inv.closeDay(0);
  const discount = inv.sellExpiring('bagel', 1, 1);
  assert.equal(discount.lots[0].productId, 'bagel');
  const closed = inv.closeDay(1);
  assert.deepEqual(closed.lots.map((l) => [l.productId, l.quantity]), [['bagel', 1]]);
  assert.deepEqual(Object.keys(closed.lots[0]).sort(), keys);
  const late = inv.closeDay(6);
  assert.deepEqual(late.lots.map((l) => [l.productId, l.quantity]), [['cookie', 2]]);
});

// ── 4단계 보완: 입고 순서와 복구 ──────────────────────────

test('회귀: 도착일 입고 전에 마감하면 거부되고, 올바른 순서로 다시 호출하면 정상 운영된다', () => {
  const inv = createInventory();
  inv.scheduleDelivery('bagel', 4, 0); // 1일차 도착
  assertRejectedWithoutChange(inv, () => inv.closeDay(1), /입고 처리되지 않은 발주/, 'closeDay(1)');
  // 복구: 1일차 입고 → 판매 → 마감 → 2일차 정상 운영
  assert.equal(inv.receiveScheduledDeliveries(1).length, 1);
  assert.equal(inv.sell('bagel', 1, 1).sold, 1);
  assert.deepEqual({ ...inv.closeDay(1).disposed }, { ...ZERO });
  assert.equal(inv.sell('bagel', 2, 2).sold, 2);
  assert.equal(inv.closeDay(2).disposed.bagel, 1);
  assertConservation(inv);
});

test('회귀: 당일 도착분을 입고하기 전에는 판매·만료 판매·마감·발주를 거부한다 (재고 부족 오판 방지)', () => {
  const inv = createInventory();
  inv.receive('bagel', 2, 0);
  inv.closeDay(0);
  inv.scheduleDelivery('bagel', 5, 0); // 1일차 도착
  assertRejectedWithoutChange(inv, () => inv.sell('bagel', 3, 1), /입고 처리되지 않은 발주/, 'sell');
  assertRejectedWithoutChange(inv, () => inv.sellExpiring('bagel', 1, 1), /입고 처리되지 않은 발주/, 'sellExpiring');
  assertRejectedWithoutChange(inv, () => inv.closeDay(1), /입고 처리되지 않은 발주/, 'closeDay');
  assertRejectedWithoutChange(inv, () => inv.scheduleDelivery('cake', 1, 1), /입고 처리되지 않은 발주/, 'scheduleDelivery');
  // 직접 입고는 발주와 별개라서 허용한다. 그래도 도착분을 입고하기 전에는 판매할 수 없다.
  inv.receive('cookie', 1, 1);
  assert.throws(() => inv.sell('cookie', 1, 1), /입고 처리되지 않은 발주/);
  inv.receiveScheduledDeliveries(1);
  const sale = inv.sell('bagel', 3, 1);
  assert.equal(sale.sold, 3, '도착분 입고 후에는 재고가 충분하다');
  assert.deepEqual(sale.lots.map((l) => [l.receivedDay, l.quantity]), [
    [0, 2],
    [1, 1],
  ]);
  assertConservation(inv);
});

test('회귀: 도착일이 지난 발주가 남아 있으면 이후 날짜로 진행하는 모든 변경 작업을 거부한다', () => {
  const inv = createInventory();
  inv.scheduleDelivery('cake', 3, 0);
  inv.scheduleDelivery('pudding', 2, 0); // 둘 다 1일차 도착
  const calls = {
    'receive(2)': () => inv.receive('cookie', 1, 2),
    'sell(2)': () => inv.sell('cake', 1, 2),
    'sellExpiring(2)': () => inv.sellExpiring('cake', 1, 2),
    'closeDay(2)': () => inv.closeDay(2),
    'closeDay(5)': () => inv.closeDay(5),
    'scheduleDelivery(2)': () => inv.scheduleDelivery('cake', 1, 2),
    'receiveScheduledDeliveries(2)': () => inv.receiveScheduledDeliveries(2),
  };
  for (const [label, call] of Object.entries(calls)) {
    assertRejectedWithoutChange(inv, call, /입고 처리되지 않은 발주/, label);
  }
  // 거부된 호출이 내부 날짜를 2일차로 옮기지 않았으므로, 1일차 입고로 복구할 수 있다.
  assert.equal(inv.receiveScheduledDeliveries(1).length, 2);
  inv.closeDay(1);
  for (const call of Object.values(calls).slice(0, 4)) call();
  assertConservation(inv);
});

test('여러 발주를 한꺼번에 입고할 때 실패하면 하나도 입고되지 않고, 성공하면 모두 입고된다', () => {
  const inv = createInventory();
  for (const id of PRODUCT_IDS) inv.scheduleDelivery(id, 2, PRE_OPENING_DAY);
  // 1일차로 건너뛰려 하면 0일차 도착분 5건이 남아 있으므로 전부 거부된다.
  assertRejectedWithoutChange(inv, () => inv.receiveScheduledDeliveries(1), /입고 처리되지 않은 발주/, 'skip');
  assert.equal(inv.getPendingDeliveries().length, 5);
  const lots = inv.receiveScheduledDeliveries(0);
  assert.deepEqual(lots.map((l) => l.productId), [...PRODUCT_IDS]);
  assert.equal(inv.getPendingDeliveries().length, 0);
  assert.deepEqual([...inv.receiveScheduledDeliveries(0)], [], '같은 날 다시 부르면 중복 입고되지 않는다');
  assertConservation(inv);
});

test('거부된 호출은 내부 날짜 상태도 바꾸지 않는다', () => {
  const inv = createInventory();
  inv.receive('cookie', 5, 1);
  const bad = {
    '잘못된 상품': () => inv.sell('coffee', 1, 9),
    '음수 수량': () => inv.sell('cookie', -1, 9),
    '소수 수량': () => inv.receive('cookie', 1.5, 9),
    '상한 초과 수량': () => inv.scheduleDelivery('cookie', MAX_QUANTITY_PER_OPERATION + 1, 9),
    '상한 초과 날짜': () => inv.closeDay(MAX_DAY + 1),
    '과거 날짜': () => inv.closeDay(0),
  };
  for (const [label, call] of Object.entries(bad)) assertRejectedWithoutChange(inv, call, Error, label);
  assert.deepEqual({ ...inv.getDayState() }, { lastProcessedDay: 1, lastClosedDay: null });
  // 9일차로 옮겨지지 않았으므로 2일차 작업을 정상적으로 할 수 있다.
  assert.equal(inv.sell('cookie', 2, 2).sold, 2);
});

test('오류가 섞인 운영 뒤에도 올바른 순서로 계속 운영할 수 있다', () => {
  const rng = createRng('inventory-recovery');
  const inv = createInventory();
  for (const id of PRODUCT_IDS) inv.scheduleDelivery(id, 10, PRE_OPENING_DAY);
  let rejected = 0;
  const tryWrong = (call) => {
    const before = snapshot(inv);
    try {
      call();
    } catch {
      rejected++;
      assert.equal(snapshot(inv), before);
    }
  };
  for (let day = 0; day < 40; day++) {
    // 순서가 틀린 호출: 입고 전 판매·마감, 다음 날 작업, 잘못된 입력
    tryWrong(() => inv.sell('cookie', 1, day));
    tryWrong(() => inv.closeDay(day));
    tryWrong(() => inv.receiveScheduledDeliveries(day + 1));
    tryWrong(() => inv.sell('cake', -3, day));
    inv.receiveScheduledDeliveries(day);
    for (const id of PRODUCT_IDS) inv.sell(id, rng.int(0, 12), day);
    inv.closeDay(day);
    tryWrong(() => inv.sell('bagel', 1, day));
    for (const id of PRODUCT_IDS) inv.scheduleDelivery(id, rng.int(0, 12), day);
    assertConservation(inv, `day ${day}`);
  }
  assert.ok(rejected >= 40 * 4, `rejected=${rejected}`);
  assert.deepEqual({ ...inv.getDayState() }, { lastProcessedDay: 39, lastClosedDay: 39 });
});

test('기존 동작 유지: 마감 생략 시 만료 재고 처리, 직접 입고, 마감 후 발주', () => {
  const inv = createInventory();
  inv.receive('sandwich', 2, 0);
  inv.receive('cookie', 2, 0);
  assert.deepEqual({ ...inv.closeDay(3).disposed }, { ...ZERO, sandwich: 2 });
  inv.scheduleDelivery('cake', 1, 3);
  assert.equal(inv.receiveScheduledDeliveries(4)[0].productId, 'cake');
  assert.equal(inv.receive('cake', 2, 4).remaining, 2);
  assertConservation(inv);
});

// ── 4단계 보완: 안전한 날짜·수량 범위 ────────────────────

test('회귀: 파생 날짜는 안전한 정수 범위를 벗어나지 않는다 (상한 MAX_DAY)', () => {
  assert.equal(MAX_DAY, 9_999);
  assert.throws(() => computeArrivalDay(Number.MAX_SAFE_INTEGER), RangeError);
  assert.throws(() => computeArrivalDay(MAX_DAY), RangeError);
  assert.equal(computeArrivalDay(MAX_DAY - 1), MAX_DAY);
  assert.throws(() => computeExpiryDay('cookie', Number.MAX_SAFE_INTEGER), RangeError);
  assert.throws(() => computeExpiryDay('cookie', MAX_DAY + 1), RangeError);
  assert.equal(computeExpiryDay('cookie', MAX_DAY), MAX_DAY + 6);
  const inv = createInventory();
  assert.throws(() => inv.receive('cookie', 1, MAX_DAY + 1), RangeError);
  assert.throws(() => inv.scheduleDelivery('cookie', 1, MAX_DAY), RangeError);
  inv.scheduleDelivery('cookie', 1, MAX_DAY - 1);
  assert.equal(inv.receiveScheduledDeliveries(MAX_DAY)[0].expiryDay, MAX_DAY + 6);
  for (const v of [computeArrivalDay(MAX_DAY - 1), computeExpiryDay('cookie', MAX_DAY)]) {
    assert.ok(Number.isSafeInteger(v));
  }
});

test('회귀: 한 번의 수량은 MAX_QUANTITY_PER_OPERATION 이하만 허용한다', () => {
  const inv = createInventory();
  for (const call of [
    () => inv.receive('cookie', Number.MAX_SAFE_INTEGER, 0),
    () => inv.receive('cookie', MAX_QUANTITY_PER_OPERATION + 1, 0),
    () => inv.scheduleDelivery('cookie', MAX_QUANTITY_PER_OPERATION + 1, 0),
    () => inv.sell('cookie', MAX_QUANTITY_PER_OPERATION + 1, 0),
  ]) {
    assertRejectedWithoutChange(inv, call, RangeError, 'over limit');
  }
  assert.equal(inv.receive('cookie', MAX_QUANTITY_PER_OPERATION, 0).remaining, MAX_QUANTITY_PER_OPERATION);
});

test('회귀: 상품별 누적 수량(누적 입고 + 입고 대기)은 상한을 넘을 수 없고, 넘는 호출은 상태를 바꾸지 않는다', () => {
  const n = MAX_CUMULATIVE_QUANTITY / MAX_QUANTITY_PER_OPERATION; // 1,000회
  assert.equal(n, 1000);
  // 직접 입고로 상한까지 채운다.
  const inv = createInventory();
  for (let i = 0; i < n; i++) inv.receive('cookie', MAX_QUANTITY_PER_OPERATION, 0);
  assert.equal(inv.getTotals().received.cookie, MAX_CUMULATIVE_QUANTITY);
  assertRejectedWithoutChange(inv, () => inv.receive('cookie', 2, 0), RangeError, 'receive +2');
  assertRejectedWithoutChange(inv, () => inv.scheduleDelivery('cookie', 1, 0), RangeError, 'schedule +1');
  assert.equal(inv.receive('cake', 2, 0).remaining, 2, '다른 상품은 영향 없음');
  // 판매·폐기 뒤에도 누적 입고는 줄지 않으므로 상한은 그대로 적용된다.
  assert.equal(inv.sell('cookie', MAX_QUANTITY_PER_OPERATION, 0).sold, MAX_QUANTITY_PER_OPERATION);
  assert.throws(() => inv.receive('cookie', 1, 0), RangeError);
  assertConservation(inv);
  for (const v of Object.values(inv.getTotals()).flatMap(Object.values)) assert.ok(Number.isSafeInteger(v));

  // 입고 대기 수량도 상한 계산에 포함되므로, 대기 발주를 입고할 때는 상한을 넘지 않는다.
  const viaOrders = createInventory();
  for (let i = 0; i < n; i++) viaOrders.scheduleDelivery('bagel', MAX_QUANTITY_PER_OPERATION, 0);
  assertRejectedWithoutChange(viaOrders, () => viaOrders.receive('bagel', 1, 0), RangeError, 'direct +1 with pending');
  assertRejectedWithoutChange(viaOrders, () => viaOrders.scheduleDelivery('bagel', 1, 0), RangeError, 'order +1');
  assert.equal(viaOrders.receiveScheduledDeliveries(1).length, n);
  assert.equal(viaOrders.getTotals().received.bagel, MAX_CUMULATIVE_QUANTITY);
  assert.equal(viaOrders.getPendingDeliveries().length, 0);
  assertConservation(viaOrders);
});
