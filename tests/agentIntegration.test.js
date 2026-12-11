import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { PRODUCT_IDS, getProduct } from '../src/config/products.js';
import { DURATION_OPTIONS } from '../src/config/simulation.js';
import { generateScenario } from '../src/sim/scenario.js';
import { runComparison, runSimulation } from '../src/sim/engine.js';
import { createBaselineStrategies } from '../src/strategies/index.js';
import { createAdaptiveAgent } from '../src/agent/adaptiveAgent.js';
import { extractModuleSpecifiers, findPrivateModuleAccess } from './support/importGuard.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const AGENT_DIR = join(REPO_ROOT, 'src/agent');
const AGENT = createAdaptiveAgent();
const AGENT_OFF = createAdaptiveAgent({ stockoutCorrection: false });

const decisionsOf = (result) => [result.preOpening.decision, ...result.dailyLog.map((r) => r.decision).filter(Boolean)];
/** 화면이 할 방식대로 create()를 감싸 인스턴스를 받아 둔다(엔진은 바꾸지 않는다). */
function capturing(definition, sink, calls) {
  return {
    id: definition.id,
    name: definition.name,
    create() {
      const inner = definition.create();
      sink.push(inner);
      return calls ? { decideOrders: (ctx) => (calls.push(ctx), inner.decideOrders(ctx)) } : inner;
    },
  };
}

// ── 운영 엔진 통합 ────────────────────────────────────────

test('30·60·90일 운영: 기존 전략과 같은 시나리오로 끝까지 운영하고, 수량 보존·회계 규칙·할인 비활성화가 유지된다', () => {
  for (const durationDays of DURATION_OPTIONS) {
    const scenario = generateScenario({ seed: `agent-int-${durationDays}`, durationDays });
    const { results } = runComparison({ scenario, strategies: [...createBaselineStrategies(), AGENT, AGENT_OFF] });
    assert.deepEqual(results.map((r) => r.strategy.id), ['fixed-order', 'target-stock', 'moving-average', 'adaptive-agent', 'adaptive-agent-no-correction']);
    // 같은 시나리오: 모든 전략의 실제 수요가 같다
    for (const r of results) assert.deepEqual(r.dailyLog.map((d) => d.walkIn.demand), results[0].dailyLog.map((d) => d.walkIn.demand));
    for (const r of results.slice(3)) {
      assert.equal(r.dailyLog.length, durationDays);
      assert.equal(decisionsOf(r).length, durationDays);
      const m = r.metrics.total;
      assert.equal(m.operatingProfit, m.revenue - m.purchaseCost);
      assert.equal(m.discountSoldQuantity, 0, '마감 할인은 비활성화');
      let revenue = 0;
      let cost = 0;
      for (const d of decisionsOf(r)) for (const id of PRODUCT_IDS) cost += d.orders[id].quantity * getProduct(id).unitCost;
      for (const id of PRODUCT_IDS) {
        const p = r.metrics.byProduct[id];
        assert.equal(p.receivedQuantity, p.soldQuantity + p.disposedQuantity + p.endingStock, `${id} 수량 보존`);
        revenue += p.fullPriceSoldQuantity * getProduct(id).unitPrice;
      }
      assert.equal(m.revenue, revenue);
      assert.equal(m.purchaseCost, cost);
    }
  }
});

test('재현성: 같은 시드와 같은 설정이면 결과가 완전히 같고, 비교 실행과 단독 실행의 결과도 같다', () => {
  const scenario = generateScenario({ seed: 'agent-repro', durationDays: 60 });
  const a = runSimulation({ scenario, strategy: AGENT });
  const b = runSimulation({ scenario: generateScenario({ seed: 'agent-repro', durationDays: 60 }), strategy: createAdaptiveAgent({ ...AGENT.params }) });
  assert.deepEqual(b, a);
  const cmp = runComparison({ scenario, strategies: [...createBaselineStrategies(), AGENT] });
  assert.deepEqual(cmp.results[3], a);
});

test('시뮬레이션 간 학습 상태 독립: 다른 시나리오를 먼저 돌려도 결과가 같고, 인스턴스마다 학습 기록이 따로 있다', () => {
  const s1 = generateScenario({ seed: 'agent-ind-1', durationDays: 30 });
  const s2 = generateScenario({ seed: 'agent-ind-2', durationDays: 30 });
  const instances = [];
  const def = capturing(AGENT, instances);
  const first = runSimulation({ scenario: s1, strategy: def });
  runSimulation({ scenario: s2, strategy: def });
  const again = runSimulation({ scenario: s1, strategy: def });
  assert.deepEqual(again, first);
  assert.equal(instances.length, 3);
  assert.notStrictEqual(instances[0], instances[2]);
  assert.deepEqual(instances[2].getTrace(), instances[0].getTrace());
  assert.notDeepEqual(instances[1].getLearningSnapshot().theta, instances[0].getLearningSnapshot().theta);
});

test('결정 기록: 매 결정마다 새 운영 기록을 정확히 하루씩 배우고, 미래 기록은 배우지 않는다', () => {
  const instances = [];
  const r = runSimulation({ scenario: generateScenario({ seed: 'agent-trace', durationDays: 60 }), strategy: capturing(AGENT, instances) });
  const trace = instances[0].getTrace();
  assert.equal(trace.length, 60);
  trace.forEach((entry, i) => {
    assert.equal(entry.day, i - 1);
    assert.equal(entry.arrivalDay, i);
    // 결정일 d에는 d일차 기록 하나만 새로 배운다 (개업 전에는 없음)
    assert.deepEqual(entry.learnedRecords.map((l) => l.day), i === 0 ? [] : [i - 1]);
    const decision = decisionsOf(r)[i];
    for (const id of PRODUCT_IDS) {
      assert.equal(decision.orders[id].quantity, entry.products[id].quantity);
      assert.ok(Math.abs(decision.orders[id].forecast - entry.products[id].forecastWalkIn - entry.products[id].groupDemand) < 1e-9);
      const group = decision.basis.observation.knownGroupOrders
        .filter((o) => o.productId === id && o.dueDay === decision.arrivalDay)
        .reduce((s, o) => s + o.quantity, 0);
      assert.equal(entry.products[id].groupDemand, group);
      // 예상 미판매 = 예상 폐기 + 예상 종료 재고. 새 묶음 만료일이 마지막 날(59) 이후일 때만 종료 재고가 생긴다
      const p = entry.products[id];
      assert.equal(p.newLotExpiryDay, entry.arrivalDay + getProduct(id).shelfLifeDays - 1);
      assert.ok(Math.abs(p.quantity - p.expectedSoldOnArrival - p.expectedSoldLater - p.expectedUnsold) < 1e-9);
      assert.ok(Math.abs(p.expectedWaste + p.expectedEndingStock - p.expectedUnsold) < 1e-12);
      assert.ok(p.expectedUnsold >= 0 && p.expectedWaste >= 0 && p.expectedEndingStock >= 0, `${id} ${entry.day} 음수 아님`);
      if (p.newLotExpiryDay > 59) assert.equal(p.expectedWaste, 0, `${id} ${entry.arrivalDay}`);
      else assert.equal(p.expectedEndingStock, 0, `${id} ${entry.arrivalDay}`);
    }
  });
  assert.equal(instances[0].getLearningSnapshot().learnedThroughDay, 58, '마지막 결정(58일차)까지 배운 날');
  // 학습한 수요: 고갈이 없던 날은 판매량 그대로, 보정한 날은 판매량 이상, 재고가 없던 날은 학습하지 않음
  for (const entry of trace) {
    for (const l of entry.learnedRecords) {
      const h = r.publicLog.history[l.day];
      for (const id of PRODUCT_IDS) {
        const o = l.outcome[id];
        assert.equal(o.sold, h.sold[id]);
        if (!h.stockout[id]) assert.deepEqual([o.status, o.learnedDemand], ['observed', h.sold[id]]);
        else if (h.sold[id] === 0) assert.deepEqual([o.status, o.learnedDemand], ['no-stock', null]);
        else assert.ok(o.status === 'censored-corrected' && o.learnedDemand >= h.sold[id] && o.learnedDemand <= h.sold[id] * 1.5);
      }
    }
  }
});

test('품절 보정 켬/끔: 같은 시나리오에서 품절일 학습만 달라지고, 보정을 끄면 판매량 그대로 배운다', () => {
  const scenario = generateScenario({ seed: 'agent-corr', durationDays: 60 });
  const on = [];
  const off = [];
  const a = runSimulation({ scenario, strategy: capturing(AGENT, on) });
  const b = runSimulation({ scenario, strategy: capturing(AGENT_OFF, off) });
  assert.notDeepEqual(decisionsOf(a).map((d) => d.orders), decisionsOf(b).map((d) => d.orders));
  const statuses = off[0].getTrace().flatMap((e) => e.learnedRecords.flatMap((l) => Object.values(l.outcome)));
  assert.ok(statuses.some((o) => o.status === 'censored-raw'));
  for (const o of statuses) {
    assert.notEqual(o.status, 'censored-corrected');
    if (o.status === 'censored-raw') assert.equal(o.learnedDemand, o.sold);
  }
  assert.ok(on[0].getTrace().some((e) => e.learnedRecords.some((l) => Object.values(l.outcome).some((o) => o.status === 'censored-corrected'))));
  // 두 정의의 결정 과정(예측·후보 평가)은 같고, 첫 품절 관측 전까지의 결정은 완전히 같다
  const firstStockout = a.publicLog.history.findIndex((h) => PRODUCT_IDS.some((id) => h.stockout[id] && h.sold[id] > 0));
  assert.ok(firstStockout >= 0);
  assert.deepEqual(decisionsOf(b).slice(0, firstStockout + 1).map((d) => d.orders), decisionsOf(a).slice(0, firstStockout + 1).map((d) => d.orders));
});

// ── 정보 접근 제한 (동작) ─────────────────────────────────

/** 고갈이 관측된 날의 숨겨진 매장 수요만 늘린 시나리오 (판매량과 공개 정보는 그대로) */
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

test('숨겨진 실제 수요만 다르고 공개 정보·판매 결과가 같으면, 발주량·예측·이유가 모두 같다', () => {
  for (const def of [AGENT, AGENT_OFF]) {
    const base = generateScenario({ seed: 'agent-hidden', durationDays: 60 });
    const a = runSimulation({ scenario: base, strategy: def });
    const hidden = withHiddenExtraDemand(base, a, 7);
    const b = runSimulation({ scenario: hidden, strategy: def });
    assert.deepEqual(decisionsOf(b).map((d) => d.orders), decisionsOf(a).map((d) => d.orders), def.id);
    assert.deepEqual(b.publicLog, a.publicLog);
    assert.ok(b.metrics.total.unmetDemand > a.metrics.total.unmetDemand, '숨겨진 수요는 실제로 달랐다');
  }
});

test('미래 정보: 아직 일어나지 않은 수요·공개 전 날씨·접수 전 단체 주문을 바꿔도 그 이전 결정은 같다', () => {
  const base = generateScenario({ seed: 'agent-future', durationDays: 60 });
  const a = runSimulation({ scenario: base, strategy: AGENT });
  const K = 30;
  // 1) K일차 이후의 실제 매장 수요만 바꾼다 → K일차 판매 전에 내린 결정(개업 전 ~ K−1일차)은 같다
  const demandChanged = {
    ...base,
    days: base.days.map((d) => {
      if (d.day < K) return d;
      const walkInDemand = Object.fromEntries(PRODUCT_IDS.map((id) => [id, d.walkInDemand[id] * 2 + 3]));
      return { ...d, walkInDemand, totalDemand: Object.fromEntries(PRODUCT_IDS.map((id) => [id, walkInDemand[id] + d.groupDemand[id]])) };
    }),
  };
  const b = runSimulation({ scenario: demandChanged, strategy: AGENT });
  assert.deepEqual(decisionsOf(b).slice(0, K + 1).map((d) => d.orders), decisionsOf(a).slice(0, K + 1).map((d) => d.orders));
  assert.notDeepEqual(decisionsOf(b).slice(K + 1).map((d) => d.orders), decisionsOf(a).slice(K + 1).map((d) => d.orders));
  // 2) K일차 날씨만 바꾼다(수요는 그대로) → 예보에 K일차가 들어오기 전(K−3일차 결정까지)은 같다
  const weatherChanged = { ...base, days: base.days.map((d) => (d.day === K ? { ...d, weather: d.weather === 'storm' ? 'sunny' : 'storm' } : d)) };
  const c = runSimulation({ scenario: weatherChanged, strategy: AGENT });
  const visibleFrom = K - 2; // K−2일차 결정의 예보(오늘~2일 뒤)부터 K일차가 보인다
  assert.deepEqual(decisionsOf(c).slice(0, visibleFrom + 1).map((d) => d.orders), decisionsOf(a).slice(0, visibleFrom + 1).map((d) => d.orders));
  assert.notDeepEqual(decisionsOf(c)[visibleFrom + 1].orders, decisionsOf(a)[visibleFrom + 1].orders, 'K−2일차 결정부터 예보로 반영');
  // 3) K일차에 접수되는 단체 주문을 더한다 → 접수 전 결정은 같다
  const order = { id: 'G-X999', productId: 'cookie', quantity: 20, dueDay: K + 3, announcedDay: K };
  const withOrder = {
    ...base,
    groupOrders: [...base.groupOrders, order],
    days: base.days.map((d) =>
      d.day === K + 3
        ? { ...d, groupDemand: { ...d.groupDemand, cookie: d.groupDemand.cookie + 20 }, totalDemand: { ...d.totalDemand, cookie: d.totalDemand.cookie + 20 } }
        : d,
    ),
  };
  const e = runSimulation({ scenario: withOrder, strategy: AGENT });
  assert.deepEqual(decisionsOf(e).slice(0, K + 1).map((d) => d.orders), decisionsOf(a).slice(0, K + 1).map((d) => d.orders));
});

test('에이전트가 받은 context에는 실제 수요·미충족 수요·평가 정보·시드가 없다', () => {
  const calls = [];
  runSimulation({ scenario: generateScenario({ seed: 'agent-ctx', durationDays: 30 }), strategy: capturing(AGENT, [], calls) });
  assert.equal(calls.length, 30);
  for (const ctx of calls) {
    assert.deepEqual(Object.keys(ctx).sort(), ['arrivalDay', 'day', 'history', 'inventory', 'observation', 'openingReferenceSales', 'orderHistory', 'phase', 'products']);
    assert.doesNotMatch(JSON.stringify(ctx), /demand|unmet|evaluation|requested|expected|seed|forecastError|mae/i);
    assert.ok(ctx.history.every((h) => h.day <= ctx.day), '오늘까지의 기록만');
    assert.ok(ctx.observation.weatherForecast.every((f) => f.day <= ctx.day + 2), '예보는 2일 뒤까지');
  }
});

// ── 정보 접근 제한 (정적 검사: 실제 에이전트 파일) ───────────

test('실제 에이전트 소스: 비공개 모듈에 접근하지 않고, 허용된 공개 모듈만 import한다', () => {
  const files = readdirSync(AGENT_DIR).sort();
  assert.deepEqual(files, ['adaptiveAgent.js', 'demandLearner.js', 'discountEvaluator.js', 'distribution.js', 'orderEvaluator.js']);
  const violations = findPrivateModuleAccess({
    root: REPO_ROOT,
    restrictedDirs: ['src/agent'],
    privateModules: ['src/sim/demandModel.js', 'src/sim/scenario.js', 'src/sim/random.js', 'src/sim/seed.js', 'src/sim/discountDemand.js'],
  });
  assert.deepEqual(violations, []);
  // 평가 지표(metrics.js), 예측 오차(forecastAccuracy.js), 운영 엔진, 관측 생성기도 import하지 않는다
  const allowed = new Set([
    '../config/products.js',
    '../config/simulation.js',
    '../config/discount.js',
    '../sim/decision.js',
    '../strategies/common.js',
    './distribution.js',
    './demandLearner.js',
    './orderEvaluator.js',
    './discountEvaluator.js',
  ]);
  for (const file of files) {
    const { specifiers, unresolvable } = extractModuleSpecifiers(readFileSync(join(AGENT_DIR, file), 'utf8'));
    assert.deepEqual(unresolvable, [], file);
    for (const spec of specifiers) assert.ok(allowed.has(spec), `${file}: ${spec}`);
  }
});

// 흔한 형태의 모듈 전역 상태를 막는 정적 검사다. 모든 변경 가능한 전역 상태가 없음을 증명하지는 않으므로,
// 위의 시뮬레이션 간 독립성·재현성 테스트와 코드 리뷰로 함께 확인한다.
test('실제 에이전트 소스: 최상위 let·var와 고정하지 않은 객체 상수가 없고, 내보낸 객체는 고정되어 있다', async () => {
  for (const file of readdirSync(AGENT_DIR)) {
    const ast = parse(readFileSync(join(AGENT_DIR, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    for (const node of ast.body) {
      const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
      if (decl && decl.type === 'VariableDeclaration') {
        assert.equal(decl.kind, 'const', `${file}: 최상위 ${decl.kind}`);
        for (const d of decl.declarations) {
          const mutable = ['ObjectExpression', 'ArrayExpression', 'NewExpression'].includes(d.init?.type);
          assert.ok(!mutable, `${file}: ${d.id.name}는 Object.freeze로 고정해야 한다`);
        }
      }
    }
    const mod = await import(new URL(`../src/agent/${file}`, import.meta.url));
    for (const [name, value] of Object.entries(mod)) {
      if (value && typeof value === 'object') assert.ok(Object.isFrozen(value), `${file}: ${name}는 고정되어야 한다`);
    }
  }
});
