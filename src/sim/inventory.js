/**
 * 재고 및 보관기한 관리 모듈
 *
 * 전략·에이전트마다 createInventory()로 독립된 재고를 하나씩 만든다.
 * 실제 고객 수요, 시나리오, 시드, 난수에 의존하지 않는다(상품 설정만 사용).
 *
 * 재고 단위: 입고 묶음(lot)
 * - 같은 상품이라도 입고일이 다르면 별도 묶음으로 두고 보관기한을 따로 관리한다.
 * - 만료일 = 입고일 + 보관기한 - 1 (보관기한은 입고일을 포함해 판매할 수 있는 일수)
 * - 만료일 당일까지 판매할 수 있고, 그날 마감(closeDay) 때 남은 수량을 폐기한다.
 *
 * 하루의 순서
 *   receiveScheduledDeliveries(day) → sell / sellExpiring(day) → closeDay(day) → scheduleDelivery(…, day)
 *   발주는 마감 후에 하고, 다음 날 아침(day + 1)에 입고된다. 개업 전 발주는 orderDay = -1.
 *
 * 이 모듈이 스스로 보장하는 규칙 (어기는 호출은 오류를 내고 아무 상태도 바꾸지 않는다)
 * 1. 날짜 역행 금지: 이미 처리한 날짜보다 이전 날짜의 변경 작업은 거부한다.
 * 2. 마감한 날 잠금: closeDay(day) 이후 그날의 입고·판매는 거부한다. 같은 날 다시 마감하면 아무것도 폐기하지 않는다.
 * 3. 입고 순서: 도착일이 지난 발주가 남아 있으면, 그 이후 날짜로 진행하는 모든 변경 작업을 거부한다.
 *    도착일이 오늘인 발주를 입고하기 전에는 오늘의 판매·마감·발주를 거부한다.
 *    → 발주분이 조용히 누락되거나 복구할 수 없는 상태가 되지 않는다. 올바른 순서로 다시 호출하면 이어서 운영할 수 있다.
 * 4. 만료 묶음 판매 금지, 음수 재고 금지, FIFO 판매, 수량 보존(누적 입고 = 누적 판매 + 누적 폐기 + 현재 재고).
 * 5. 원자성: 모든 검증(여러 발주를 한꺼번에 입고하는 경우 포함)을 상태 변경 전에 끝낸다.
 * 6. 안전한 범위: 날짜, 한 번의 수량, 상품별 누적 수량에 상한을 두어 모든 계산이 안전한 정수 범위 안에 있다.
 *
 * 운영 엔진의 책임 (이 모듈이 판단할 수 없는 것)
 * - 고객 수요만큼 sell을 부르고, 할인 대상 수요만큼 sellExpiring을 부르는 것
 * - 매일 closeDay를 부르는 것(건너뛰면 만료 재고는 판매되지 않지만, 보유 수량에는 다음 마감까지 남는다)
 * - 판매 결과의 evaluation(요청 수량 = 실제 고객 수요, 미충족 수량)을 전략·에이전트에 넘기지 않는 것
 * - 매입·매출 금액 계산
 *
 * 조회 결과는 모두 고정된(freeze) 새 객체라서, 바깥에서 고쳐도 내부 재고는 바뀌지 않는다.
 */
import { PRODUCT_IDS, getProduct, hasProduct } from '../config/products.js';

/** 개업 전 발주일 (0일차 아침 입고) */
export const PRE_OPENING_DAY = -1;
/** 운영일 상한. 시뮬레이션은 최대 90일이므로 충분히 크고, 파생 날짜(만료일 등)도 안전한 정수 범위에 있다. */
export const MAX_DAY = 9_999;
/** 한 번의 입고·발주·판매 요청 수량 상한 */
export const MAX_QUANTITY_PER_OPERATION = 1_000_000;
/** 상품별 누적 수량 상한: 누적 입고 수량 + 입고 대기 수량 ≤ 이 값. 판매·폐기·재고는 누적 입고를 넘을 수 없다. */
export const MAX_CUMULATIVE_QUANTITY = 1_000_000_000;

function assertProductId(productId) {
  if (typeof productId !== 'string' || !hasProduct(productId)) {
    throw new TypeError(`알 수 없는 상품 id입니다: ${String(productId)}`);
  }
}

function assertQuantity(quantity, label = '수량') {
  if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY_PER_OPERATION) {
    throw new RangeError(`${label}은 0 이상 ${MAX_QUANTITY_PER_OPERATION} 이하의 정수여야 합니다: ${String(quantity)}`);
  }
}

function assertDay(day, { min = 0, max = MAX_DAY, label = '운영일' } = {}) {
  if (!Number.isSafeInteger(day) || day < min || day > max) {
    throw new RangeError(`${label}은 ${min} 이상 ${max} 이하의 정수여야 합니다: ${String(day)}`);
  }
}

/**
 * 입고일과 상품으로 만료일을 계산한다.
 * @param {string} productId
 * @param {number} receivedDay 0 이상 MAX_DAY 이하의 정수
 */
export function computeExpiryDay(productId, receivedDay) {
  assertProductId(productId);
  assertDay(receivedDay, { label: '입고일' });
  return receivedDay + getProduct(productId).shelfLifeDays - 1;
}

/** 발주일로 입고일을 계산한다 (다음 날 아침 입고). 발주일은 -1 이상 MAX_DAY - 1 이하. */
export function computeArrivalDay(orderDay) {
  assertDay(orderDay, { min: PRE_OPENING_DAY, max: MAX_DAY - 1, label: '발주일' });
  return orderDay + 1;
}

const zeroByProduct = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
const freezeLot = (lot) =>
  Object.freeze({
    lotId: lot.lotId,
    productId: lot.productId,
    receivedDay: lot.receivedDay,
    expiryDay: lot.expiryDay,
    receivedQuantity: lot.receivedQuantity,
    remaining: lot.remaining,
  });
/** 판매·폐기 결과의 묶음별 수량 */
const freezeMovement = (lot, quantity) =>
  Object.freeze({
    lotId: lot.lotId,
    productId: lot.productId,
    receivedDay: lot.receivedDay,
    expiryDay: lot.expiryDay,
    quantity,
  });

/**
 * 독립된 재고 인스턴스를 만든다. 초기 재고는 모든 상품 0개다.
 */
export function createInventory() {
  /** 판매·폐기되지 않은 묶음 (입고 순서 = FIFO 순서) */
  let lots = [];
  /** 아직 입고되지 않은 발주 */
  let pending = [];
  const totals = { received: zeroByProduct(), sold: zeroByProduct(), disposed: zeroByProduct() };
  let lotSeq = 0;
  /** 지금까지 처리한 가장 늦은 날짜 (날짜 역행 방지). 처음에는 null */
  let lastDay = null;
  /** 마감(폐기)까지 끝난 가장 늦은 날짜. 처음에는 null */
  let closedDay = null;

  // ── 검증 (상태를 바꾸지 않는다) ─────────────────────────

  const assertNotBackwards = (day) => {
    if (lastDay !== null && day < lastDay) {
      throw new RangeError(`날짜는 거꾸로 갈 수 없습니다: ${day} < ${lastDay}`);
    }
  };
  const assertOpen = (day) => {
    if (closedDay !== null && day <= closedDay) throw new RangeError(`${day}일차는 이미 마감되었습니다.`);
  };
  /**
   * 입고 순서 검사. 도착일이 day보다 이른(includeToday면 day 이하인) 미입고 발주가 있으면 거부한다.
   */
  const assertNoOverdueDeliveries = (day, includeToday) => {
    const overdue = pending.find((o) => o.arrivalDay < day || (includeToday && o.arrivalDay === day));
    if (!overdue) return;
    const when = overdue.arrivalDay === day ? '오늘' : `${overdue.arrivalDay}일차`;
    throw new Error(
      `입고 처리되지 않은 발주가 있습니다(${when} 도착, ${overdue.productId} ${overdue.quantity}개). ` +
        `먼저 receiveScheduledDeliveries(${overdue.arrivalDay})를 호출하세요.`,
    );
  };
  const pendingQuantity = (productId) =>
    pending.filter((o) => o.productId === productId).reduce((sum, o) => sum + o.quantity, 0);
  /** 누적 입고 + 입고 대기 + 추가분이 상한을 넘지 않는지 */
  const assertCumulativeRoom = (productId, extra) => {
    const used = totals.received[productId] + pendingQuantity(productId);
    if (used + extra > MAX_CUMULATIVE_QUANTITY) {
      throw new RangeError(`${productId}의 누적 수량이 상한(${MAX_CUMULATIVE_QUANTITY})을 넘습니다.`);
    }
  };

  // ── 상태 변경 (검증이 모두 끝난 뒤에만 호출한다) ─────────

  const touch = (day) => {
    if (lastDay === null || day > lastDay) lastDay = day;
  };
  const addLot = (productId, quantity, receivedDay) => {
    lotSeq += 1;
    const lot = {
      lotId: `L${String(lotSeq).padStart(5, '0')}`,
      productId,
      receivedDay,
      expiryDay: receivedDay + getProduct(productId).shelfLifeDays - 1,
      receivedQuantity: quantity,
      remaining: quantity,
    };
    lots.push(lot);
    totals.received[productId] += quantity;
    return freezeLot(lot);
  };
  const isSellable = (lot, day) => lot.receivedDay <= day && day <= lot.expiryDay && lot.remaining > 0;

  const sellFrom = (productId, requested, day, filter) => {
    assertProductId(productId);
    assertQuantity(requested, '판매 요청 수량');
    assertDay(day);
    assertNotBackwards(day);
    assertOpen(day);
    assertNoOverdueDeliveries(day, true);

    touch(day);
    let left = requested;
    const taken = [];
    for (const lot of lots) {
      if (left === 0) break;
      if (lot.productId !== productId || !isSellable(lot, day) || !filter(lot)) continue;
      const q = Math.min(lot.remaining, left);
      lot.remaining -= q;
      left -= q;
      taken.push(freezeMovement(lot, q));
    }
    lots = lots.filter((lot) => lot.remaining > 0);
    const sold = requested - left;
    totals.sold[productId] += sold;
    return Object.freeze({
      productId,
      day,
      sold,
      lots: Object.freeze(taken),
      // 시뮬레이터 내부 평가용: 전략·에이전트에 넘기지 않는다.
      evaluation: Object.freeze({ requested, unmet: left }),
    });
  };

  return Object.freeze({
    /**
     * 상품을 직접 입고한다. 수량 0이면 묶음을 만들지 않고 null을 돌려준다.
     * 발주를 거치지 않으므로, 오늘 도착할 발주가 남아 있어도 직접 입고할 수 있다
     * (단, 도착일이 지난 발주가 남아 있으면 거부한다).
     * @returns {Readonly<object> | null} 새 입고 묶음
     */
    receive(productId, quantity, receivedDay) {
      assertProductId(productId);
      assertQuantity(quantity, '입고 수량');
      assertDay(receivedDay, { label: '입고일' });
      assertNotBackwards(receivedDay);
      assertOpen(receivedDay);
      assertNoOverdueDeliveries(receivedDay, false);
      assertCumulativeRoom(productId, quantity);

      touch(receivedDay);
      return quantity === 0 ? null : addLot(productId, quantity, receivedDay);
    },

    /**
     * 발주를 등록한다. 다음 날(orderDay + 1) 아침에 입고된다. 수량 0이면 등록하지 않고 null.
     * 마감 후 발주가 기본 흐름이다. 오늘 도착할 발주를 입고하기 전에는 발주할 수 없다.
     */
    scheduleDelivery(productId, quantity, orderDay) {
      assertProductId(productId);
      assertQuantity(quantity, '발주 수량');
      const arrivalDay = computeArrivalDay(orderDay);
      assertNotBackwards(orderDay);
      assertNoOverdueDeliveries(orderDay, true);
      assertCumulativeRoom(productId, quantity);

      touch(orderDay);
      if (quantity === 0) return null;
      const order = Object.freeze({ productId, quantity, orderDay, arrivalDay });
      pending.push(order);
      return order;
    },

    /**
     * day 아침에 도착하는 발주를 모두 입고한다. 모든 검증을 먼저 끝내므로 일부만 입고된 채 실패하지 않는다.
     * 같은 날 다시 부르면 입고할 것이 없으므로 빈 목록을 돌려준다.
     * @returns {ReadonlyArray<object>} 새로 만든 입고 묶음
     */
    receiveScheduledDeliveries(day) {
      assertDay(day, { label: '입고일' });
      assertNotBackwards(day);
      assertOpen(day);
      assertNoOverdueDeliveries(day, false);
      // 누적 상한은 발주 등록 때 (누적 입고 + 입고 대기)로 이미 확인했으므로, 입고해도 넘지 않는다.

      touch(day);
      const arriving = pending.filter((o) => o.arrivalDay === day);
      pending = pending.filter((o) => o.arrivalDay !== day);
      return Object.freeze(arriving.map((o) => addLot(o.productId, o.quantity, day)));
    },

    /**
     * FIFO로 판매한다. 재고가 부족하면 보유 수량까지만 판매한다. 만료일이 지난 묶음은 판매하지 않는다.
     * @returns {{ productId, day, sold, lots, evaluation: { requested, unmet } }}
     *   evaluation은 시뮬레이터 내부 평가용이다.
     */
    sell(productId, requested, day) {
      return sellFrom(productId, requested, day, () => true);
    },

    /** 당일 만료 예정 묶음(expiryDay === day)에서만 FIFO로 판매한다. 향후 마감 할인 판매용. */
    sellExpiring(productId, requested, day) {
      return sellFrom(productId, requested, day, (lot) => lot.expiryDay === day);
    },

    /**
     * day 마감: 만료일이 day 이하인 묶음의 남은 수량을 폐기한다.
     * 마감을 건너뛴 날의 만료 재고도 함께 폐기한다. 같은 날 다시 부르면 아무것도 폐기하지 않는다.
     * @returns {{ day, disposed: Record<string, number>, lots }}
     */
    closeDay(day) {
      assertDay(day);
      if (day === closedDay) {
        return Object.freeze({ day, disposed: Object.freeze(zeroByProduct()), lots: Object.freeze([]) });
      }
      assertNotBackwards(day);
      assertNoOverdueDeliveries(day, true);

      touch(day);
      const disposed = zeroByProduct();
      const disposedLots = [];
      lots = lots.filter((lot) => {
        if (lot.expiryDay > day) return true;
        disposed[lot.productId] += lot.remaining;
        totals.disposed[lot.productId] += lot.remaining;
        disposedLots.push(freezeMovement(lot, lot.remaining));
        return false;
      });
      closedDay = day;
      return Object.freeze({ day, disposed: Object.freeze(disposed), lots: Object.freeze(disposedLots) });
    },

    /** 상품별 보유 수량(폐기되지 않은 모든 묶음의 합) */
    getStockByProduct() {
      const stock = zeroByProduct();
      for (const lot of lots) stock[lot.productId] += lot.remaining;
      return Object.freeze(stock);
    },

    /** 한 상품의 보유 수량 */
    getStockQuantity(productId) {
      assertProductId(productId);
      return lots.filter((l) => l.productId === productId).reduce((sum, l) => sum + l.remaining, 0);
    },

    /** day에 판매할 수 있는 수량 (입고일 ≤ day ≤ 만료일) */
    getSellableQuantity(productId, day) {
      assertProductId(productId);
      assertDay(day);
      return lots.filter((l) => l.productId === productId && isSellable(l, day)).reduce((s, l) => s + l.remaining, 0);
    },

    /** 입고 묶음 목록 (FIFO 순서). productId를 주면 그 상품만. */
    getLots(productId) {
      if (productId !== undefined) assertProductId(productId);
      return Object.freeze(lots.filter((l) => productId === undefined || l.productId === productId).map(freezeLot));
    },

    /** 당일 만료 예정 재고: 상품별 수량과 해당 묶음 */
    getExpiringStock(day) {
      assertDay(day);
      const quantities = zeroByProduct();
      const expiring = lots.filter((l) => l.expiryDay === day && isSellable(l, day));
      for (const lot of expiring) quantities[lot.productId] += lot.remaining;
      return Object.freeze({ day, quantities: Object.freeze(quantities), lots: Object.freeze(expiring.map(freezeLot)) });
    },

    /** 아직 입고되지 않은 발주 목록 */
    getPendingDeliveries() {
      return Object.freeze([...pending]);
    },

    /** 상품별 누적 입고·판매·폐기 수량 (수량 보존 검증용) */
    getTotals() {
      return Object.freeze({
        received: Object.freeze({ ...totals.received }),
        sold: Object.freeze({ ...totals.sold }),
        disposed: Object.freeze({ ...totals.disposed }),
      });
    },

    /** 내부 날짜 상태: 마지막으로 처리한 날짜와 마지막으로 마감한 날짜 (없으면 null) */
    getDayState() {
      return Object.freeze({ lastProcessedDay: lastDay, lastClosedDay: closedDay });
    },
  });
}
