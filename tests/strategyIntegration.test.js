import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { PRODUCT_IDS, getProduct } from '../src/config/products.js';
import { DURATION_OPTIONS } from '../src/config/simulation.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runComparison, runSimulation } from '../src/sim/engine.js';
import { createBaselineStrategies, fixedOrderStrategy, movingAverageStrategy, targetStockStrategy } from '../src/strategies/index.js';
import { extractModuleSpecifiers, findPrivateModuleAccess } from './support/importGuard.js';
import { makeScenario } from './support/engineFixtures.js';

const ALL = [fixedOrderStrategy, targetStockStrategy, movingAverageStrategy];

/** 검증용 정확한 올림: ceil(numerator / denominator)를 BigInt로 계산 (전략 코드의 ceilDiv와 독립) */
function exactCeil(numerator, denominator) {
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  return Number((n + d - 1n) / d);
}
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const STRATEGY_DIR = join(REPO_ROOT, 'src/strategies');

/** 결정 기록 목록 (개업 전 포함) */
const decisionsOf = (result) => [result.preOpening.decision, ...result.dailyLog.map((r) => r.decision).filter(Boolean)];

/** 엔진에 넘어가는 context를 가로채 기록하는 전략 정의 (원래 전략을 그대로 실행한다) */
function recording(strategy, calls) {
  return {
    id: strategy.id,
    name: strategy.name,
    create() {
      const inner = strategy.create();
      return {
        decideOrders(ctx) {
          calls.push(ctx);
          return inner.decideOrders(ctx);
        },
      };
    },
  };
}

// ── 운영 엔진 통합 ────────────────────────────────────────

test('세 전략 모두 30·60·90일 운영을 마치고, 수량 보존·매출·매입 비용·운영이익 규칙이 유지된다', () => {
  for (const durationDays of DURATION_OPTIONS) {
    for (const seed of ['int-a', 'int-b']) {
      const scenario = generateScenario({ seed, durationDays });
      const { results } = runComparison({ scenario, strategies: createBaselineStrategies() });
      assert.deepEqual(results.map((r) => r.strategy.id), ['fixed-order', 'target-stock', 'moving-average']);
      for (const r of results) {
        assert.equal(r.dailyLog.length, durationDays);
        assert.equal(decisionsOf(r).length, durationDays, '개업 전 1회 + 마지막 날 제외 매일');
        let prevClosing = Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
        for (const day of r.dailyLog) {
          for (const id of PRODUCT_IDS) {
            const s = day.stock;
            assert.equal(s.opening[id], prevClosing[id]);
            assert.equal(s.closing[id], s.opening[id] + s.received[id] - s.groupDelivered[id] - s.walkInSold[id] - s.discountSold[id] - s.disposed[id]);
            assert.equal(s.discountSold[id], 0, '마감 할인 비활성화');
          }
          prevClosing = day.stock.closing;
        }
        const m = r.metrics;
        for (const id of PRODUCT_IDS) {
          const p = m.byProduct[id];
          assert.equal(p.receivedQuantity, p.soldQuantity + p.disposedQuantity + p.endingStock, `${r.strategy.id} ${id}`);
          assert.equal(p.orderedQuantity, p.receivedQuantity);
          assert.equal(p.revenue, p.soldQuantity * getProduct(id).unitPrice);
          assert.equal(p.purchaseCost, p.orderedQuantity * getProduct(id).unitCost);
        }
        assert.equal(m.total.operatingProfit, m.total.revenue - m.total.purchaseCost);
        assert.equal(r.dailyLog.at(-1).finance.cumulative.operatingProfit, m.total.operatingProfit);
      }
    }
  }
});

test('같은 시드·같은 전략이면 결과가 같고, 함께 비교해도 따로 실행한 결과와 같다 (전략 간 독립)', () => {
  const scenario = generateScenario({ seed: 'repeat', durationDays: 60 });
  const together = runComparison({ scenario, strategies: createBaselineStrategies() }).results;
  for (const [i, s] of ALL.entries()) {
    const alone = runSimulation({ scenario: generateScenario({ seed: 'repeat', durationDays: 60 }), strategy: s });
    assert.equal(JSON.stringify(alone), JSON.stringify(together[i]), s.id);
    assert.equal(JSON.stringify(runSimulation({ scenario, strategy: s })), JSON.stringify(alone), `${s.id} 반복`);
  }
});

test('개업 전 최초 발주: 공통 초기 참고 판매량에서 출발하고, 0일차 납품 단체 주문만 더한다', () => {
  // 0일차 납품 쿠키 12개(개업 전 접수), 1일차 납품 샌드위치 8개(개업 전 접수) → 개업 전 발주에는 쿠키만 더한다
  const scenario = makeScenario({
    walkIn: Array.from({ length: 3 }, () => ({})),
    groupOrders: [
      { productId: 'cookie', quantity: 12, dueDay: 0, announcedDay: -3 },
      { productId: 'sandwich', quantity: 8, dueDay: 1, announcedDay: -2 },
    ],
  });
  const base = Object.fromEntries(PRODUCT_IDS.map((id) => [id, exactCeil(OPENING_REFERENCE_SALES[id] * 1150, 1000)]));
  assert.deepEqual(base, { sandwich: 21, bagel: 14, cake: 7, pudding: 10, cookie: 26 });
  for (const s of ALL) {
    const calls = [];
    const r = runSimulation({ scenario, strategy: recording(s, calls) });
    assert.equal(calls[0].phase, 'pre-opening');
    assert.equal(calls[0].openingReferenceSales, OPENING_REFERENCE_SALES);
    const pre = r.preOpening.decision.orders;
    // 재고와 판매 기록이 없으므로 세 전략의 개업 전 발주는 같다
    assert.deepEqual(Object.fromEntries(PRODUCT_IDS.map((id) => [id, pre[id].quantity])), { ...base, cookie: 26 + 12 }, s.id);
    assert.deepEqual(Object.fromEntries(PRODUCT_IDS.map((id) => [id, pre[id].forecast])), { ...OPENING_REFERENCE_SALES, cookie: 22 + 12 }, s.id);
    // 0일차 결정(1일차 대상)에서는 1일차 납품 샌드위치 8개를 더하고, 이미 처리한 0일차 쿠키 주문은 넣지 않는다
    // (이동평균은 0일차 매장 판매 0개가 평균에 들어가 (0 + 6×18)/7이 매장 수요 추정이다)
    const day0 = r.dailyLog[0].decision.orders;
    const walkIn = (ref) => (s === movingAverageStrategy ? (6 * ref) / 7 : ref);
    assert.equal(day0.sandwich.forecast, walkIn(18) + 8, s.id);
    assert.equal(day0.cookie.forecast, walkIn(22), s.id);
    assert.match(day0.sandwich.reason, /다음 날\(1일차\) 단체 주문 8개/);
    assert.match(day0.cookie.reason, /다음 날\(1일차\) 단체 주문 0개/);
  }
});

test('손 계산 통합: 3일 운영에서 세 전략의 일별 발주량', () => {
  // 쿠키(보관 7일)만 수요: 0일차 10, 1일차 30, 2일차 5. 다른 상품 수요 0. 단체 주문 없음.
  const scenario = makeScenario({ walkIn: [{ cookie: 10 }, { cookie: 30 }, { cookie: 5 }] });
  const cookieOrders = (s) => decisionsOf(runSimulation({ scenario, strategy: s })).map((d) => d.orders.cookie.quantity);
  // 고정: 매일 26
  assert.deepEqual(cookieOrders(fixedOrderStrategy), [26, 26, 26]);
  // 목표 재고(목표 26): 개업 전 26 → 0일차 판매 10, 남은 16 → 10 발주 → 1일차 재고 26, 판매 26(수요 30), 남은 0 → 26
  assert.deepEqual(cookieOrders(targetStockStrategy), [26, 10, 26]);
  // 이동평균: 개업 전 26 / 0일차: (10 + 6×22)/7 = 142/7 = 20.29 × 1.15 = 23.33 → 24 − 남은 16 = 8
  // 1일차: 재고 16 + 8 = 24, 판매 24(수요 30, 품절) → (10 + 24 + 5×22)/7 = 144/7 = 20.57 × 1.15 = 23.66 → 24 − 0 = 24
  assert.deepEqual(cookieOrders(movingAverageStrategy), [26, 8, 24]);
  // 다른 상품: 이동평균은 판매 0이 쌓이면서 평균이 줄어든다: 케이크 (0 + 6×6)/7 = 5.14 × 1.15 = 5.91 → 6 − 남은 7 → 0
  const ma = decisionsOf(runSimulation({ scenario, strategy: movingAverageStrategy }));
  assert.deepEqual(ma.map((d) => d.orders.cake.quantity), [7, 0, 0]);
});

test('고정 발주: 운영 내내 (발주량 − 다음 날 단체 주문)이 상품별 고정 기본 발주량과 같다', () => {
  const scenario = generateScenario({ seed: 'fixed-const', durationDays: 90 });
  const r = runSimulation({ scenario, strategy: fixedOrderStrategy });
  const base = { sandwich: 21, bagel: 14, cake: 7, pudding: 10, cookie: 26 };
  let withGroup = 0;
  for (const d of decisionsOf(r)) {
    for (const id of PRODUCT_IDS) {
      const group = scenario.groupOrders.filter((o) => o.dueDay === d.arrivalDay && o.productId === id && o.announcedDay <= d.day);
      const groupQty = group.reduce((s, o) => s + o.quantity, 0);
      if (groupQty) withGroup++;
      assert.equal(d.orders[id].quantity - groupQty, base[id], `${d.day}일차 ${id}`);
      assert.equal(d.orders[id].forecast, OPENING_REFERENCE_SALES[id] + groupQty);
    }
  }
  assert.ok(withGroup > 3, `단체 주문이 반영된 결정 ${withGroup}건`);
});

test('목표 재고·이동평균: 매 결정이 공식(다음 날 판매 가능 재고, 단체 주문, 매장 판매량만의 이동평균)과 일치한다', () => {
  const scenario = generateScenario({ seed: 'formula', durationDays: 90 });
  for (const s of [targetStockStrategy, movingAverageStrategy]) {
    const calls = [];
    const r = runSimulation({ scenario, strategy: recording(s, calls) });
    const decisions = decisionsOf(r);
    decisions.forEach((d, i) => {
      const ctx = calls[i];
      for (const id of PRODUCT_IDS) {
        const group = ctx.observation.knownGroupOrders.filter((o) => o.dueDay === d.arrivalDay && o.productId === id).reduce((a, o) => a + o.quantity, 0);
        const sellable = ctx.inventory.lots.filter((l) => l.productId === id && l.expiryDay >= d.arrivalDay).reduce((a, l) => a + l.quantity, 0);
        // 매장 수요 추정 = total / days (목표 재고: 참고 판매량 / 1, 이동평균: 7일 합계 / 7)
        let total = OPENING_REFERENCE_SALES[id];
        let days = 1;
        if (s === movingAverageStrategy) {
          const recent = ctx.history.slice(-7).map((h) => h.sold[id]);
          total = recent.reduce((a, x) => a + x, 0) + (7 - recent.length) * OPENING_REFERENCE_SALES[id];
          days = 7;
        }
        const walkIn = total / days;
        const target = exactCeil(total * 1150, days * 1000) + group;
        assert.equal(d.orders[id].quantity, Math.max(0, target - sellable), `${s.id} ${d.day}일차 ${id}`);
        assert.equal(d.orders[id].forecast, walkIn + group);
      }
    });
  }
});

// ── 정보 접근 제한 ────────────────────────────────────────

/** 재고 고갈이 관측된 날의 숨겨진 매장 수요만 늘린 시나리오 */
function withHiddenExtraDemand(scenario, result, extra) {
  const days = scenario.days.map((d) => {
    const r = result.dailyLog[d.day];
    const ids = PRODUCT_IDS.filter((id) => r.stockoutObserved[id] && r.stock.walkInSold[id] > 0);
    if (!ids.length) return d;
    const walkInDemand = { ...d.walkInDemand };
    const totalDemand = { ...d.totalDemand };
    for (const id of ids) {
      walkInDemand[id] += extra;
      totalDemand[id] += extra;
    }
    return { ...d, walkInDemand, totalDemand };
  });
  return { ...scenario, days };
}

test('공개 정보와 판매 결과가 같고 숨겨진 실제 매장 수요만 다르면, 세 전략의 발주·이유·예측이 모두 같다', () => {
  for (const seed of ['hidden-s1', 'hidden-s2']) {
    const base = generateScenario({ seed, durationDays: 60 });
    for (const s of ALL) {
      const a = runSimulation({ scenario: base, strategy: s });
      const hidden = withHiddenExtraDemand(base, a, 9);
      const b = runSimulation({ scenario: hidden, strategy: s });
      assert.deepEqual(decisionsOf(b).map((d) => d.orders), decisionsOf(a).map((d) => d.orders), `${seed} ${s.id}`);
      assert.deepEqual(b.publicLog, a.publicLog);
      assert.ok(b.metrics.total.unmetDemand > a.metrics.total.unmetDemand, '숨겨진 수요는 실제로 달랐다');
    }
  }
});

test('실제 전략 소스: 비공개 모듈에 접근하지 않고, 허용된 공개 모듈만 import한다', () => {
  const files = readdirSync(STRATEGY_DIR).sort();
  assert.deepEqual(files, ['common.js', 'fixedOrder.js', 'index.js', 'movingAverage.js', 'targetStock.js']);
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/strategies'],
    privateModules: ['src/sim/demandModel.js', 'src/sim/scenario.js', 'src/sim/random.js', 'src/sim/seed.js', 'src/sim/discountDemand.js'],
  });
  assert.deepEqual(violations.map(String), []);
  // 허용 목록: 공개 상품 설정, 결정 검증 상수, 전략 폴더 안의 모듈 (엔진·지표·관측·시나리오는 import하지 않는다)
  const allowed = new Set(['../config/products.js', '../sim/decision.js', './common.js', './fixedOrder.js', './targetStock.js', './movingAverage.js']);
  for (const file of files) {
    const { specifiers, unresolvable } = extractModuleSpecifiers(readFileSync(join(STRATEGY_DIR, file), 'utf8'));
    assert.deepEqual(unresolvable, [], file);
    for (const spec of specifiers) assert.ok(allowed.has(spec), `${file}: ${spec}`);
  }
});

// 이 검사는 흔한 실수(최상위 let·var, 고정하지 않은 객체·배열·Map 상수, 고정하지 않은 내보내기)를 막는 정적 검사다.
// 함수 안에서 다른 모듈의 객체를 바꾸는 등 모든 변경 가능한 전역 상태가 없음을 증명하지는 않는다
// (무상태 동작은 아래 인스턴스 독립성·재현성 테스트와 코드 리뷰로 함께 확인한다).
test('실제 전략 소스: 최상위 let·var와 고정하지 않은 객체 상수가 없고, 내보낸 객체는 고정되어 있다', async () => {
  for (const file of readdirSync(STRATEGY_DIR)) {
    const ast = parse(readFileSync(join(STRATEGY_DIR, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    for (const node of ast.body) {
      const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
      if (decl && decl.type === 'VariableDeclaration') {
        assert.equal(decl.kind, 'const', `${file}: 최상위 ${decl.kind}`);
        for (const d of decl.declarations) {
          // 객체·배열 리터럴, new Map() 등은 const여도 내용을 바꿀 수 있으므로 Object.freeze(...)로 감싸야 한다
          const mutable = ['ObjectExpression', 'ArrayExpression', 'NewExpression'].includes(d.init?.type);
          assert.ok(!mutable, `${file}: ${d.id.name}는 Object.freeze로 고정해야 한다`);
        }
      }
    }
    const mod = await import(new URL(`../src/strategies/${file}`, import.meta.url));
    for (const [name, value] of Object.entries(mod)) {
      if (value && typeof value === 'object') assert.ok(Object.isFrozen(value), `${file}: ${name}는 고정되어야 한다`);
    }
  }
});

test('전략이 받은 context에는 실제 수요·평가 정보가 없고, 결정 기록에 예측과 이유가 남는다', () => {
  const scenario = generateScenario({ seed: 'ctx-check', durationDays: 30 });
  for (const s of ALL) {
    const calls = [];
    const r = runSimulation({ scenario, strategy: recording(s, calls) });
    for (const ctx of calls) {
      const text = JSON.stringify(ctx);
      assert.doesNotMatch(text, /demand|unmet|evaluation|requested|expected|seed/i);
    }
    for (const d of decisionsOf(r)) {
      for (const id of PRODUCT_IDS) {
        assert.ok(d.orders[id].reason.length > 0);
        assert.equal(typeof d.orders[id].forecast, 'number');
      }
    }
  }
});
