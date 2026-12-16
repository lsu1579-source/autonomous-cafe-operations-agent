/**
 * 웹 UI 최종 보완 회귀 테스트
 * - 실행 상태 관리: 실제 화면 적용(commit) 단계까지 성공해야 결과를 확정하고, 그 단계에서 실패하면 이전 정상 결과를 유지한다
 * - 수요 학습 설명: 선택한 전략·품절 보정 설정에 맞는 설명(실제 학습 기록과 일치), 할인 조건은 예측이 실제로 같을 때만 생략
 * - 좁은 화면의 대응 비교 구간 그래프: 비교 이름과 금액이 한 줄에 들어가지 않으면 두 줄로 나눔(글자 크기 유지)
 * 오류 주입은 이 테스트 안의 가짜 함수로만 한다.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createRunController, describeRunState } from '../src/ui/runController.js';
import { estimateTextWidth, layoutIntervalChart } from '../src/ui/charts.js';
import { learningConditions, learningMethodNote, learningSummary } from '../src/ui/viewModel.js';
import { runUiSimulation } from '../src/ui/simulationRunner.js';
import { PRODUCT_IDS } from '../src/config/products.js';
import { OPENING_REFERENCE_SALES } from '../src/config/operations.js';
import { createDemandLearner } from '../src/agent/demandLearner.js';
import { ADAPTIVE_AGENT_DEFAULTS } from '../src/agent/adaptiveAgent.js';

// ─────────────────────────── 실제 화면 적용(commit) 단계 ───────────────────────────

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const valid = (settings) => ({ ok: true, settings });
const A = Object.freeze({ scenario: '1', durationDays: 60 });
const B = Object.freeze({ scenario: '2', durationDays: 60 });

/**
 * 테스트용 화면: 실제 화면 상태(screen)와 이전 상태 되돌리기를 흉내 낸다.
 * commit은 화면을 바꾸다가(before: 바꾸기 전 / partial: 일부 바꾼 뒤) 실패할 수 있고, 실패하면 이전 화면으로 되돌린 뒤 오류를 던진다.
 */
function fakeScreen() {
  const screen = { shown: null, nodes: ['intro'] };
  const plan = { commitFault: null, executeFails: false };
  const calls = [];
  const controller = createRunController({
    execute: async (settings) => {
      await Promise.resolve();
      if (plan.executeFails) throw new Error('execute 실패(테스트 주입)');
      return { settings };
    },
    prepare: (run, settings) => {
      calls.push('prepare');
      return { settings, nodes: ['header', 'subtabs', `panel:${settings.scenario}`] };
    },
    commit: (bundle) => {
      calls.push('commit');
      const prevShown = screen.shown;
      const prevNodes = screen.nodes;
      try {
        if (plan.commitFault === 'before') throw new Error('화면 적용 직전 오류(테스트 주입)');
        screen.shown = bundle;
        screen.nodes = [];
        if (plan.commitFault === 'partial') throw new Error('화면 적용 중 오류(테스트 주입)');
        screen.nodes = bundle.nodes;
      } catch (error) {
        screen.shown = prevShown;
        screen.nodes = prevNodes;
        throw error;
      }
    },
  });
  return { controller, screen, plan, calls };
}

test('화면 적용 1: 정상 실행은 prepare → commit 순서로 부르고, commit이 끝난 뒤에야 결과를 확정한다', async () => {
  const { controller, screen, calls } = fakeScreen();
  const r = await controller.start(A);
  assert.equal(r.status, 'succeeded');
  assert.deepEqual(calls, ['prepare', 'commit']);
  assert.equal(controller.getLastGood().bundle, screen.shown, '확정된 결과 = 화면에 보이는 결과');
  assert.deepEqual(screen.nodes, ['header', 'subtabs', 'panel:1']);
});

test('화면 적용 2: 최초 실행에서 화면 적용 중 오류 → 실패(단계 commit), 확정된 결과 없음, 화면은 처음 상태', async () => {
  for (const fault of ['before', 'partial']) {
    const { controller, screen, plan } = fakeScreen();
    plan.commitFault = fault;
    const r = await controller.start(A);
    assert.equal(r.status, 'failed', fault);
    assert.equal(r.stage, 'commit', fault);
    assert.equal(controller.getLastGood(), null, fault);
    assert.equal(screen.shown, null, fault);
    assert.deepEqual(screen.nodes, ['intro'], fault);
    const view = describeRunState(controller.getState(), valid(A), same);
    assert.equal(view.hasResult, false);
    assert.equal(view.failure.stage, 'commit');
  }
});

test('화면 적용 3: 이전 결과가 있을 때 같은 설정·다른 설정 실행의 화면 적용 오류 → 이전 결과·화면 유지, 이전 정상 결과로 표시', async () => {
  for (const fault of ['before', 'partial']) {
    for (const next of [A, B]) {
      const { controller, screen, plan } = fakeScreen();
      await controller.start(A);
      const good = controller.getLastGood();
      plan.commitFault = fault;
      const r = await controller.start(next);
      const tag = `${fault} ${next.scenario}`;
      assert.equal(r.stage, 'commit', tag);
      assert.equal(controller.getLastGood(), good, tag);
      assert.equal(screen.shown, good.bundle, `${tag}: 화면의 결과 = 확정된 결과`);
      assert.deepEqual(screen.nodes, ['header', 'subtabs', 'panel:1'], tag);
      const view = describeRunState(controller.getState(), valid(next), same);
      assert.equal(view.resultIsCurrent, false, tag);
      assert.equal(view.staleReason, 'last-run-failed', tag);
      assert.equal(controller.isRunning(), false, `${tag}: 실행 중 상태 해제`);
    }
  }
});

test('화면 적용 4: 화면 적용 오류 뒤 정상 재실행 → 새 결과 확정, 실패 표시 사라짐', async () => {
  const { controller, screen, plan } = fakeScreen();
  await controller.start(A);
  plan.commitFault = 'partial';
  await controller.start(B);
  plan.commitFault = null;
  const r = await controller.start(B);
  assert.equal(r.status, 'succeeded');
  assert.deepEqual(controller.getLastGood().settings, B);
  assert.equal(screen.shown, controller.getLastGood().bundle);
  const view = describeRunState(controller.getState(), valid(B), same);
  assert.equal(view.failure, null);
  assert.equal(view.resultIsCurrent, true);
});

test('화면 적용 5: execute·prepare 단계에서 실패하면 commit을 부르지 않는다', async () => {
  const { controller, plan, calls } = fakeScreen();
  plan.executeFails = true;
  const r = await controller.start(A);
  assert.equal(r.stage, 'execute');
  assert.deepEqual(calls, []);
  const c2 = createRunController({
    execute: async () => ({}),
    prepare: () => {
      throw new Error('prepare 실패');
    },
    commit: () => assert.fail('commit을 부르면 안 됨'),
  });
  assert.equal((await c2.start(A)).stage, 'prepare');
});

// ─────────────────────────── 수요 학습 설명 ───────────────────────────

const RUN = runUiSimulation({ durationDays: 60, scenario: '1', closingDiscount: true, stockoutComparison: true });
const cond = (key) => RUN.conditions.find((c) => c.key === key);

test('수요 학습 설명: 전략과 품절 보정 설정에 맞는 설명 종류', () => {
  assert.equal(learningMethodNote(cond('adaptiveAgent')).kind, 'agent-corrected');
  assert.equal(learningMethodNote(cond('adaptiveAgentDiscount')).kind, 'agent-corrected');
  assert.equal(learningMethodNote(cond('adaptiveAgentNoCorrection')).kind, 'agent-raw');
  assert.equal(learningMethodNote(cond('movingAverage')).kind, 'moving-average');
  assert.equal(learningMethodNote(cond('fixedOrder')).kind, 'no-learning');
  assert.equal(learningMethodNote(cond('targetStock')).kind, 'no-learning');
});

test('수요 학습 설명: 품절 보정 끈 에이전트에는 "보정해 학습" 설명이 없고, 실제 학습 기록도 보정 0일 (demo-1, 60일, 샌드위치 14·45·0·0)', () => {
  const off = cond('adaptiveAgentNoCorrection');
  const text = learningMethodNote(off).text;
  assert.match(text, /보정 없이 그대로 수요로 학습/);
  assert.doesNotMatch(text, /보정한 값|수요의 하한/);
  assert.match(text, /매장 판매량이 0이고 품절이 관측된 날은 .*품절 보정 설정과 관계없이 학습에서 제외/);
  const sandwich = learningSummary(off).find((r) => r.id === 'sandwich');
  assert.deepEqual({ observed: sandwich.observed, censored: sandwich.censored, corrected: sandwich.corrected, noStock: sandwich.noStock }, { observed: 14, censored: 45, corrected: 0, noStock: 0 });
  for (const r of learningSummary(off)) assert.equal(r.corrected, 0, r.id);
});

test('수요 학습 설명: 학습 제외 조건은 "품절 관측 + 매장 판매량 0"이며, 단체 납품으로 재고가 소진된 날도 포함되고 보정 설정과 무관 (학습기 직접 확인)', () => {
  const zeros = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, 0]));
  const falses = () => Object.fromEntries(PRODUCT_IDS.map((id) => [id, false]));
  // 샌드위치: 단체 납품 6개로 매장 판매 전에 재고 소진(매장 판매 0, 품절 관측) / 쿠키: 품절 없이 매장 판매 0
  const record = {
    day: 0, dayOfWeek: 0, weather: 'sunny', isExamPeriod: false,
    sold: { ...OPENING_REFERENCE_SALES, sandwich: 0, cookie: 0 },
    stockout: { ...falses(), sandwich: true },
    groupDelivered: { ...zeros(), sandwich: 6 },
    discountSold: zeros(),
  };
  for (const stockoutCorrection of [true, false]) {
    const l = createDemandLearner({ referenceSales: OPENING_REFERENCE_SALES, ...ADAPTIVE_AGENT_DEFAULTS, stockoutCorrection });
    const out = l.learnRecord(record);
    assert.equal(out.sandwich.status, 'no-stock', `보정 ${stockoutCorrection}`);
    assert.equal(out.sandwich.learnedDemand, null);
    assert.notEqual(out.cookie.status, 'no-stock', '품절이 아니면 판매 0도 학습');
  }
  for (const key of ['adaptiveAgent', 'adaptiveAgentNoCorrection']) {
    assert.match(learningMethodNote(cond(key)).text, /매장 판매량이 0이고 품절이 관측된 날은 매장 수요에 대한 유효한 관측 정보가 없어/);
  }
});

test('수요 학습 설명: 품절 보정 켠 에이전트는 수요의 하한·보정 상한(1 + maxStockoutUplift) 설명, 실제로 품절일을 모두 보정', () => {
  const on = cond('adaptiveAgent');
  const text = learningMethodNote(on).text;
  assert.match(text, /수요의 하한/);
  assert.ok(text.includes(`× ${(1 + on.params.maxStockoutUplift).toFixed(2)} 이하`), text);
  for (const r of learningSummary(on)) assert.equal(r.corrected, r.censored, r.id);
  assert.ok(learningSummary(on).some((r) => r.corrected > 0));
});

test('수요 학습 설명: 이동평균은 선정 기간·단체 주문 합산·무보정, 고정 발주·목표 재고는 학습하지 않음 (기록된 예측이 실제로 그런 값인지 확인)', () => {
  const ma = cond('movingAverage');
  const t = learningMethodNote(ma).text;
  assert.ok(t.includes(`최근 ${ma.params.windowDays}일`), t);
  assert.match(t, /품절 보정을 하지 않습니다/);
  assert.match(t, /단체 주문 수량을 더한 값/);
  {
    // 기록된 예측 = 최근 windowDays일 매장 정가 판매량 평균(모자라면 참고 판매량) + 입고일 단체 주문 (독립 계산)
    const w = ma.params.windowDays;
    const decisions = [ma.result.preOpening.decision, ...ma.result.dailyLog.map((d) => d.decision)];
    let checked = 0;
    let withGroup = 0;
    decisions.forEach((d, i) => {
      if (!d) return;
      const history = ma.result.publicLog.history.slice(0, i).slice(-w); // 결정 시점에 공개된 운영 기록
      for (const id of PRODUCT_IDS) {
        const total = history.reduce((sum, r) => sum + r.sold[id], 0) + (w - history.length) * OPENING_REFERENCE_SALES[id];
        const group = d.basis.observation.knownGroupOrders.filter((o) => o.productId === id && o.dueDay === d.arrivalDay).reduce((sum, o) => sum + o.quantity, 0);
        assert.ok(Math.abs(d.orders[id].forecast - (total / w + group)) < 1e-9, `이동평균 ${d.day}일 ${id}`);
        checked += 1;
        if (group > 0) withGroup += 1;
      }
    });
    assert.ok(checked > 250, String(checked));
    assert.ok(withGroup > 0, '단체 주문이 있는 결정이 있어야 합산을 확인할 수 있음');
  }
  for (const key of ['fixedOrder', 'targetStock']) {
    assert.match(learningMethodNote(cond(key)).text, /학습하지 않습니다/);
    const c = cond(key);
    // 기록된 예측 = 개업 전 참고 판매량 + 입고일에 납품할 접수된 단체 주문 (판매·품절 기록과 무관)
    const decisions = [c.result.preOpening.decision, ...c.result.dailyLog.map((d) => d.decision)].filter(Boolean);
    assert.ok(decisions.length > 50);
    for (const d of decisions) {
      for (const id of PRODUCT_IDS) {
        const group = d.basis.observation.knownGroupOrders.filter((o) => o.productId === id && o.dueDay === d.arrivalDay).reduce((sum, o) => sum + o.quantity, 0);
        assert.equal(d.orders[id].forecast, OPENING_REFERENCE_SALES[id] + group, `${key} ${d.day}일 ${id}`);
      }
    }
  }
});

test('수요 학습 조건: 할인 켠 조건은 예측이 실제로 모두 같을 때만 생략하고, 다르면 숨기지 않는다', () => {
  const r = learningConditions(RUN);
  assert.equal(r.sameForecasts, true);
  assert.ok(!r.conds.some((c) => c.closingDiscount));
  // 예측 하나만 바꾼 가짜 실행: 할인 조건을 숨기지 않고, 같다고 판단하지 않는다
  const disc = cond('adaptiveAgentDiscount');
  const log = disc.result.dailyLog.map((d, i) =>
    i === 10 && d.decision ? { ...d, decision: { ...d.decision, orders: { ...d.decision.orders, cookie: { ...d.decision.orders.cookie, forecast: d.decision.orders.cookie.forecast + 1 } } } } : d,
  );
  const altered = { ...RUN, conditions: RUN.conditions.map((c) => (c === disc ? { ...c, result: { ...c.result, dailyLog: log } } : c)) };
  const r2 = learningConditions(altered);
  assert.equal(r2.sameForecasts, false);
  assert.ok(r2.conds.some((c) => c.closingDiscount));
  // 할인 비교를 끈 실행
  const plain = runUiSimulation({ durationDays: 30, scenario: '1', closingDiscount: false, stockoutComparison: false });
  const r3 = learningConditions(plain);
  assert.equal(r3.discountCond, null);
  assert.equal(r3.sameForecasts, null);
  assert.equal(r3.conds.length, 4);
});

// ─────────────────────────── 좁은 화면의 대응 비교 구간 그래프 ───────────────────────────

const LABEL_FONT = 13;
const box = (t) => {
  const w = estimateTextWidth(t.text, t.attrs.class === 'tick' ? 12 : LABEL_FONT);
  const x = t.attrs.x;
  const a = t.attrs['text-anchor'] ?? 'start';
  const x0 = a === 'start' ? x : a === 'end' ? x - w : x - w / 2;
  return { x0, x1: x0 + w, y0: t.attrs.y - 8, y1: t.attrs.y + 8 };
};
test('구간 그래프: 모든 폭(200~900px)에서 글자 상자(추정)가 겹치지 않고 그림 영역 안에 있으며, 가장 긴 비교 이름도 마찬가지', () => {
  const rows = [
    { key: 'agent', label: '에이전트 − 고정 발주', estimate: 697517, lower: 650000, upper: 740000, valueLabel: '+697,517원' },
    { key: 'agent', label: '(기본값) 에이전트 − 이동평균', estimate: 1096585, lower: 1040000, upper: 1150000, valueLabel: '+1,096,585원' },
    { key: 'agent', label: '품절 보정 켬 − 끔', estimate: 147757, lower: 120000, upper: 175000, valueLabel: '+147,757원' },
  ];
  for (let width = 200; width <= 900; width += 10) {
    const spec = layoutIntervalChart({ rows, ariaLabel: 't', width, tickLabel: (v) => `${Math.round(v / 10000)}만` });
    const texts = spec.children.filter((c) => c.tag === 'text');
    const boxes = texts.map((t) => ({ t: t.text, ...box(t) }));
    for (const b of boxes) assert.ok(b.x0 >= -0.01 && b.x1 <= width + 0.01, `${width}px: ${b.t} 영역 밖 (${b.x0.toFixed(1)}~${b.x1.toFixed(1)})`);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const c = boxes[j];
        const hit = a.x0 < c.x1 && c.x0 < a.x1 && a.y0 < c.y1 && c.y0 < a.y1;
        assert.ok(!hit, `${width}px: ${a.t} × ${c.t}`);
      }
  }
});

test('구간 그래프: 좁을 때 한 줄에 들어가지 않는 행만 두 줄(이름 위, 금액 아래), 넓으면 한 줄, 데스크톱 배치는 그대로', () => {
  const rows = [
    { key: 'agent', label: '(기본값) 에이전트 − 이동평균', estimate: 1, lower: 0, upper: 2, valueLabel: '+1,096,585원' },
    { key: 'agent', label: '에이전트 − 고정', estimate: 1, lower: 0, upper: 2, valueLabel: '+697,517원' },
  ];
  const texts = (w) => layoutIntervalChart({ rows, ariaLabel: 't', width: w }).children.filter((c) => c.tag === 'text' && c.attrs.class !== 'tick');
  const at250 = texts(250);
  const [l1, v1, l2, v2] = at250;
  assert.ok(v1.attrs.y > l1.attrs.y, '긴 행: 금액이 이름 아래 줄');
  assert.equal(v1.attrs['text-anchor'], 'start');
  assert.equal(v2.attrs.y, l2.attrs.y, '짧은 행: 한 줄');
  const at400 = texts(400);
  assert.equal(at400[1].attrs.y, at400[0].attrs.y, '넓으면 긴 행도 한 줄');
  const desk = texts(640);
  assert.equal(desk[0].attrs['text-anchor'], 'end', '데스크톱: 이름은 왼쪽 열 오른쪽 정렬');
  assert.equal(desk[0].attrs.x, 202);
  assert.equal(desk[1].attrs.x, 640 - 150 + 8);
  // 두 줄 행이 있으면 그림 높이가 그만큼 늘어난다(글자를 줄이지 않음)
  const h250 = layoutIntervalChart({ rows, ariaLabel: 't', width: 250 }).attrs.height;
  const h400 = layoutIntervalChart({ rows, ariaLabel: 't', width: 400 }).attrs.height;
  assert.ok(h250 > h400);
});
