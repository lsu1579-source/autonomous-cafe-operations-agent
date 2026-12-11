/**
 * 운영 엔진 테스트 도구: 손으로 계산할 수 있는 소규모 시나리오와 테스트용 가상 전략
 * (실제 발주 전략이 아니다. 운영 엔진 검증에만 쓴다.)
 */
import { PRODUCT_IDS } from '../../src/config/products.js';
import { getDayOfWeek, getExamPeriod } from '../../src/config/simulation.js';

const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));

/**
 * generateScenario와 같은 형태의 시나리오를 직접 만든다. 요일·시험기간은 공개 달력에서, 공개 설정은 프로젝트 값으로 채운다.
 * discountCustomers: 날짜별 상품별 할인 잠재 고객의 '필요한 최소 할인율(%)' 목록 (생략하면 할인 고객 없음).
 * 마감 할인을 켜지 않는 테스트에는 영향이 없다.
 * @param {{ walkIn: Array<Partial<Record<string, number>>>, groupOrders?: Array<{ productId: string, quantity: number, dueDay: number, announcedDay: number, id?: string }>, weather?: string[], discountCustomers?: Array<Partial<Record<string, number[]>>> }} spec
 */
export function makeScenario({ walkIn, groupOrders = [], weather = [], discountCustomers = [] }) {
  const durationDays = walkIn.length;
  const orders = groupOrders.map((o, i) => ({ id: o.id ?? `G-T${String(i).padStart(3, '0')}`, ...o }));
  const days = walkIn.map((w, day) => {
    const walkInDemand = { ...zeros(), ...w };
    const groupDemand = zeros();
    for (const o of orders.filter((x) => x.dueDay === day)) groupDemand[o.productId] += o.quantity;
    const totalDemand = Object.fromEntries(PRODUCT_IDS.map((id) => [id, walkInDemand[id] + groupDemand[id]]));
    const exam = getExamPeriod(day); // 공개 학사일정과 일치시킨다 (엔진 입력 계약)
    return {
      day,
      dayOfWeek: getDayOfWeek(day),
      isExamPeriod: exam !== null,
      examPeriodName: exam ? exam.name : null,
      weather: weather[day] ?? 'sunny',
      expectedWalkIn: { ...walkInDemand },
      walkInDemand,
      groupDemand,
      totalDemand,
      groupOrderIds: orders.filter((o) => o.dueDay === day).map((o) => o.id),
    };
  });
  return {
    seed: 'fixture',
    config: {
      cafeName: '테스트 카페',
      durationDays,
      startDayOfWeek: 0,
      initialInventory: zeros(),
      forecastAccuracy: 1,
      forecastHorizonDays: 2,
    },
    days,
    groupOrders: orders,
    discountDemand: {
      days: walkIn.map((_, day) => ({
        day,
        requiredDiscounts: Object.fromEntries(PRODUCT_IDS.map((id) => [id, [...(discountCustomers[day]?.[id] ?? [])]])),
      })),
    },
  };
}

/** 모든 상품 수량을 채운 결정 결과 */
export function ordersOf(quantities, reason = '테스트 발주') {
  return {
    orders: Object.fromEntries(
      PRODUCT_IDS.map((id) => [id, { quantity: quantities[id] ?? 0, reason: `${reason}: ${id} ${quantities[id] ?? 0}개` }]),
    ),
  };
}

/**
 * 날짜별 발주 계획을 따르는 가상 전략. calls 배열을 주면 받은 context를 모두 기록한다.
 * @param {string} id
 * @param {(day: number, context: any) => Partial<Record<string, number>>} plan
 * @param {{ calls?: any[] }} [options]
 */
export function scriptedStrategy(id, plan, { calls } = {}) {
  return {
    id,
    name: `테스트 전략 ${id}`,
    create() {
      return {
        decideOrders(context) {
          if (calls) calls.push(context);
          return ordersOf(plan(context.day, context));
        },
      };
    },
  };
}

/** 매일 같은 수량을 발주하는 가상 전략 */
export const constantStrategy = (id, quantities, options) => scriptedStrategy(id, () => quantities, options);

/** 상품별로 같은 수량 */
export const each = (q) => Object.fromEntries(PRODUCT_IDS.map((id) => [id, q]));

/**
 * 받은 정보만으로 발주량을 정하는 가상 전략 (정보가 같으면 결정도 같아야 한다)
 * 어제 판매량 + 재고 고갈이면 2개 더, 개업 전에는 참고 판매량을 쓴다.
 */
export function reactiveStrategy(id, options) {
  return scriptedStrategy(
    id,
    (day, ctx) => {
      if (ctx.phase === 'pre-opening') return { ...ctx.openingReferenceSales };
      const last = ctx.history[ctx.history.length - 1];
      return Object.fromEntries(
        PRODUCT_IDS.map((pid) => [pid, Math.max(0, last.sold[pid] + last.groupDelivered[pid] + (last.stockout[pid] ? 2 : 0) - ctx.inventory.stock[pid])]),
      );
    },
    options,
  );
}
