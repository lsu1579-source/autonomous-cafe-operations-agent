/**
 * 웹 UI 보완 회귀 테스트
 * - 실행 상태 관리(runController): 실패한 실행이 이전 결과를 현재 결과처럼 보이게 하지 않는지, 이전 정상 결과를 지키는지
 * - 차트 배치: 0 값은 막대를 그리지 않음, 아주 작은 값은 0과 구분, 날짜 눈금 겹침 없음(개업 전·마지막 날 포함)
 * - 표시 형식과 비교 방향(만 원 표기, MAE 증감 문구, 높을수록/낮을수록 좋은 지표)
 * - 화면 설명과 실제 코드의 일치(날씨 예보 정확 가정, 발주 평가 점수의 동점 규칙)
 * 오류 주입은 이 테스트 안의 가짜 execute/prepare로만 한다(운영 엔진·에이전트 코드는 건드리지 않음).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRunController, describeRunState } from '../src/ui/runController.js';
import { axisTicks, estimateTextWidth, layoutBarChart, layoutBarTable, layoutLineChart } from '../src/ui/charts.js';
import { MISSING, formatMaeChange, formatManWon } from '../src/ui/format.js';
import { compareMetric, forecastsIdentical } from '../src/ui/viewModel.js';
import { PRODUCT_IDS } from '../src/config/products.js';
import { FORECAST_ACCURACY, FORECAST_HORIZON_DAYS } from '../src/config/simulation.js';
import { generateScenario } from '../src/sim/scenario.js';
import { getObservation } from '../src/sim/observation.js';
import { SCORE_TOLERANCE, evaluateOrderCandidates } from '../src/agent/orderEvaluator.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(REPO_ROOT, p), 'utf8');

// ─────────────────────────── 실행 상태 관리 ───────────────────────────

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const valid = (settings) => ({ ok: true, settings });
const A = Object.freeze({ seed: 'demo-1', durationDays: 60 });
const B = Object.freeze({ seed: 'demo-2', durationDays: 60 });

/** 테스트 전용 가짜 실행기: plan에 적힌 대로 성공하거나 지정 단계에서 실패한다. */
function fakeController() {
  const plan = { executeFails: false, prepareFails: false, prepareLate: false };
  const prepared = [];
  const controller = createRunController({
    execute: async (settings) => {
      await Promise.resolve();
      if (plan.executeFails) throw new Error('execute 실패(테스트 주입)');
      return { settings };
    },
    prepare: (run, settings) => {
      if (plan.prepareFails && !plan.prepareLate) throw new Error('대시보드 계산 실패(테스트 주입)');
      const bundle = { run, settings, views: [] };
      bundle.views.push('summary', 'products'); // 화면 일부를 만든 뒤
      if (plan.prepareFails && plan.prepareLate) throw new Error('화면 그리기 실패(테스트 주입)'); // 나머지를 그리다 실패
      bundle.views.push('daily', 'learning');
      prepared.push(bundle);
      return bundle;
    },
  });
  return { controller, plan, prepared };
}

test('실행 상태 1: 최초 실행이 실패하면 표시할 결과가 없고 실패 정보만 남는다', async () => {
  const { controller, plan } = fakeController();
  plan.executeFails = true;
  const r = await controller.start(A);
  assert.equal(r.status, 'failed');
  assert.equal(r.stage, 'execute');
  assert.equal(controller.getLastGood(), null);
  const view = describeRunState(controller.getState(), valid(A), same);
  assert.equal(view.phase, 'failed');
  assert.equal(view.hasResult, false);
  assert.equal(view.resultIsCurrent, false);
  assert.equal(view.failure.stage, 'execute');
  assert.match(String(view.failure.error.message), /테스트 주입/);
});

test('실행 상태 2: 정상 실행 후 "같은 설정"으로 다시 실행해 실패하면, 이전 결과는 유지되지만 현재 결과로 표시하지 않는다', async () => {
  const { controller, plan } = fakeController();
  const ok = await controller.start(A);
  assert.equal(ok.status, 'succeeded');
  const good = controller.getLastGood();
  assert.equal(describeRunState(controller.getState(), valid(A), same).resultIsCurrent, true);

  plan.executeFails = true;
  const r = await controller.start(A);
  assert.equal(r.status, 'failed');
  assert.equal(controller.getLastGood(), good, '이전 정상 결과 묶음은 그대로');
  const view = describeRunState(controller.getState(), valid(A), same);
  assert.equal(view.hasResult, true);
  assert.equal(view.resultIsCurrent, false, '입력 설정이 이전 결과와 같아도 현재 결과가 아니다');
  assert.equal(view.staleReason, 'last-run-failed');
});

test('실행 상태 3: 정상 실행 후 다른 설정으로 실행해 실패하면 이전 결과는 이전 설정의 결과로 남는다', async () => {
  const { controller, plan } = fakeController();
  await controller.start(A);
  plan.executeFails = true;
  await controller.start(B);
  assert.deepEqual(controller.getLastGood().settings, A);
  const view = describeRunState(controller.getState(), valid(B), same);
  assert.equal(view.staleReason, 'last-run-failed');
  assert.deepEqual(view.failure.settings, B);
});

test('실행 상태 4: 실패 뒤 입력값을 이전 결과의 설정으로 되돌려도 실패 표시는 다음 성공 전까지 유지된다', async () => {
  const { controller, plan } = fakeController();
  await controller.start(A);
  plan.executeFails = true;
  await controller.start(B);
  for (const form of [valid(A), valid(B), { ok: false }]) {
    const view = describeRunState(controller.getState(), form, same);
    assert.equal(view.staleReason, 'last-run-failed');
    assert.equal(view.resultIsCurrent, false);
  }
});

test('실행 상태 5: 대시보드 계산 단계(prepare 초반)에서 실패해도 확정된 결과는 바뀌지 않는다', async () => {
  const { controller, plan, prepared } = fakeController();
  await controller.start(A);
  const good = controller.getLastGood();
  plan.prepareFails = true;
  const r = await controller.start(B);
  assert.equal(r.status, 'failed');
  assert.equal(r.stage, 'prepare');
  assert.equal(controller.getLastGood(), good);
  assert.equal(prepared.length, 1);
});

test('실행 상태 6: 화면 그리기 단계(prepare 후반)에서 실패하면 일부만 만든 새 결과는 버려지고 이전 결과가 남는다', async () => {
  const { controller, plan } = fakeController();
  await controller.start(A);
  const good = controller.getLastGood();
  plan.prepareFails = true;
  plan.prepareLate = true;
  const r = await controller.start(A);
  assert.equal(r.status, 'failed');
  assert.equal(r.stage, 'prepare');
  assert.equal(controller.getLastGood(), good);
  assert.deepEqual(good.bundle.views, ['summary', 'products', 'daily', 'learning']);
  assert.equal(describeRunState(controller.getState(), valid(A), same).staleReason, 'last-run-failed');
});

test('실행 상태 7: 오류 뒤 다시 실행해 성공하면 실패 표시가 사라지고 새 결과가 현재 결과가 된다', async () => {
  const { controller, plan } = fakeController();
  await controller.start(A);
  plan.executeFails = true;
  await controller.start(B);
  plan.executeFails = false;
  const r = await controller.start(B);
  assert.equal(r.status, 'succeeded');
  const view = describeRunState(controller.getState(), valid(B), same);
  assert.equal(view.failure, null);
  assert.equal(view.resultIsCurrent, true);
  assert.deepEqual(controller.getLastGood().settings, B);
});

test('실행 상태 8: 실행 중 다시 시작하면 무시되고, 실행 중에는 결과를 현재 결과로 보지 않는다', async () => {
  const { controller } = fakeController();
  await controller.start(A);
  const first = controller.start(B);
  assert.equal(controller.isRunning(), true);
  const view = describeRunState(controller.getState(), valid(A), same);
  assert.equal(view.phase, 'running');
  assert.equal(view.staleReason, 'running');
  const dup = await controller.start(B);
  assert.equal(dup.status, 'ignored');
  assert.equal((await first).status, 'succeeded');
  assert.equal(controller.getAttempt().id, 2, '무시된 시작은 시도 횟수에 들어가지 않는다');
});

test('실행 상태 9: 실패 없이 입력만 바뀌면 이유는 입력 오류 → 설정 변경 순서로 구분된다', async () => {
  const { controller } = fakeController();
  await controller.start(A);
  assert.equal(describeRunState(controller.getState(), { ok: false }, same).staleReason, 'invalid-input');
  assert.equal(describeRunState(controller.getState(), valid(B), same).staleReason, 'settings-changed');
  assert.equal(describeRunState(controller.getState(), valid(A), same).staleReason, null);
});

test('실행 상태 10: prepare가 결과 묶음을 돌려주지 않으면 실패로 처리한다', async () => {
  const controller = createRunController({ execute: async () => ({}), prepare: () => undefined });
  const r = await controller.start(A);
  assert.equal(r.status, 'failed');
  assert.equal(r.stage, 'prepare');
  assert.equal(controller.getLastGood(), null);
});

// ─────────────────────────── 차트 배치 ───────────────────────────

const rects = (spec) => spec.children.filter((c) => c.tag === 'rect');

test('막대 그래프: 값이 정확히 0이면 막대를 그리지 않고, 아주 작은 양수·음수는 최소 1px로 그린다', () => {
  const spec = layoutBarChart({
    ariaLabel: 't',
    items: [
      { key: 'agent', label: '0', value: 0, valueLabel: '0' },
      { key: 'agent', label: '작은 양수', value: 0.0001, valueLabel: '0.0001' },
      { key: 'agent', label: '큰 값', value: 1000, valueLabel: '1000' },
      { key: 'agent', label: '작은 음수', value: -0.0001, valueLabel: '-0.0001' },
      { key: 'agent', label: '없음', value: null, valueLabel: MISSING },
    ],
  });
  const r = rects(spec);
  assert.equal(r.length, 3, '0과 null은 막대 없음');
  for (const rect of r) assert.ok(rect.attrs.width >= 1, `막대 너비 ${rect.attrs.width}`);
  const labels = spec.children.filter((c) => c.tag === 'text').map((c) => c.text);
  assert.ok(labels.includes('0'), '0 값 라벨은 남는다');
  assert.ok(labels.includes(MISSING));
});

test('막대 그래프: domain을 주면 비율 막대 길이가 그 범위 기준이다 (0~100%)', () => {
  const spec = layoutBarChart({ ariaLabel: 't', width: 400, labelWidth: 100, valueWidth: 100, domain: [0, 1], items: [{ key: 'agent', label: 'a', value: 0.5, valueLabel: '50%' }] });
  assert.equal(rects(spec)[0].attrs.width, 100, '그림 폭 200px의 절반');
});

test('막대 표: 0은 너비 0, 아주 작은 값은 0과 구분, null은 missing, 음수는 0 기준선 왼쪽', () => {
  const layout = layoutBarTable({
    rows: [{ v: 0 }, { v: 1e-9 }, { v: null }, { v: -5 }, { v: 10 }],
    metrics: [{ key: 'm', field: 'v', format: (x) => String(x ?? MISSING), domain: 'auto' }],
  });
  const [zero, tiny, missing, neg, big] = layout.rows.map((r) => r.cells[0]);
  assert.equal(zero.zero, true);
  assert.equal(zero.width, 0);
  assert.ok(tiny.width > 0 && !tiny.zero);
  assert.equal(missing.missing, true);
  assert.equal(missing.width, 0);
  assert.equal(neg.negative, true);
  const zeroPos = layout.metrics[0].zeroPos;
  assert.ok(Math.abs(neg.start + neg.width - zeroPos) < 0.01, '음수 막대는 0 기준선에서 끝난다');
  assert.ok(Math.abs(big.start - zeroPos) < 0.01, '양수 막대는 0 기준선에서 시작한다');
});

test('막대 표: 고정 범위 [0, 1]이면 비율이 실제 크기대로(축 잘라내기 없음), nice는 0에서 시작', () => {
  const layout = layoutBarTable({
    rows: [{ f: 0.9, w: 0.02 }, { f: 0.95, w: 0.08 }],
    metrics: [
      { key: 'f', field: 'f', format: String, domain: [0, 1] },
      { key: 'w', field: 'w', format: String, domain: 'nice' },
    ],
  });
  assert.equal(layout.metrics[0].lo, 0);
  assert.equal(layout.metrics[0].hi, 1);
  assert.equal(layout.rows[0].cells[0].width, 90);
  assert.equal(layout.metrics[1].lo, 0);
  assert.ok(layout.metrics[1].hi >= 0.08);
});

const dayLabel = (x) => (x === -1 ? '개업 전' : `${x}일`);

test('날짜 눈금: 30·60·90일과 여러 너비에서 라벨이 겹치지 않고, 개업 전과 마지막 날이 항상 들어간다', () => {
  for (const days of [30, 60, 90]) {
    for (const plotWidth of [200, 240, 300, 360, 480, 600, 800, 1000]) {
      const ticks = axisTicks({ min: -1, max: days - 1, plotWidth, label: dayLabel });
      const values = ticks.map((t) => t.value);
      assert.equal(values.at(-1), days - 1, `${days}일 ${plotWidth}px: 마지막 날`);
      if (ticks.length > 1) assert.equal(values[0], -1, `${days}일 ${plotWidth}px: 개업 전`);
      for (let i = 1; i < ticks.length; i++) {
        assert.ok(ticks[i].left >= ticks[i - 1].right, `${days}일 ${plotWidth}px: ${ticks[i - 1].label}·${ticks[i].label} 겹침`);
        assert.ok(ticks[i].value > ticks[i - 1].value);
      }
      for (const t of ticks) {
        assert.ok(t.left >= -0.01 && t.right <= plotWidth + 0.01, `${days}일 ${plotWidth}px: ${t.label}이 그림 영역 밖`);
      }
    }
  }
});

test('날짜 눈금: 넓은 화면에서 60일은 개업 전, 10, 20, …, 50, 59일 (0은 개업 전과 겹치므로 생략)', () => {
  const ticks = axisTicks({ min: -1, max: 59, plotWidth: 600, label: dayLabel });
  assert.deepEqual(
    ticks.map((t) => t.label),
    ['개업 전', '10일', '20일', '30일', '40일', '50일', '59일'],
  );
  assert.equal(ticks[0].anchor, 'start');
  assert.equal(ticks.at(-1).anchor, 'end');
});

test('꺾은선 그래프: 그려진 가로축 라벨은 서로 겹치지 않는다 (개업 전 −1 포함)', () => {
  for (const width of [320, 390, 640, 1000]) {
    const spec = layoutLineChart({
      ariaLabel: 't',
      width,
      xLabel: dayLabel,
      yLabel: String,
      series: [{ key: 'agent', label: 'a', points: Array.from({ length: 61 }, (_, i) => ({ x: i - 1, y: i * 1000 })) }],
    });
    const texts = [];
    const walk = (n) => {
      // 가로축 라벨: class 'tick', 그림 아래(y = 높이 − 9)
      if (n.tag === 'text' && n.attrs?.class === 'tick' && n.attrs.y === spec.attrs.height - 9) texts.push(n);
      for (const c of n.children ?? []) walk(c);
    };
    walk(spec);
    assert.ok(texts.length >= 2, `${width}px: 가로축 라벨`);
    assert.equal(texts[0].text, '개업 전');
    assert.equal(texts.at(-1).text, '59일');
    const box = (t) => {
      const w = estimateTextWidth(t.text);
      const x = t.attrs.x;
      const a = t.attrs['text-anchor'];
      return a === 'start' ? [x, x + w] : a === 'end' ? [x - w, x] : [x - w / 2, x + w / 2];
    };
    for (let i = 1; i < texts.length; i++) assert.ok(box(texts[i])[0] >= box(texts[i - 1])[1], `${width}px: ${texts[i - 1].text}·${texts[i].text} 겹침`);
  }
});

// ─────────────────────────── 표시 형식·비교 방향 ───────────────────────────

test('만 원 표기: 소수 첫째 자리, 음수는 −, 1만 원 미만은 원 단위, 값이 없으면 –', () => {
  assert.equal(formatManWon(10_041_300), '1,004.1만 원');
  assert.equal(formatManWon(9_761_712), '976.2만 원');
  assert.equal(formatManWon(-52_000), '−5.2만 원');
  assert.equal(formatManWon(9_999), '9,999원');
  assert.equal(formatManWon(-500), '−500원');
  assert.equal(formatManWon(0), '0원');
  assert.equal(formatManWon(null), MISSING);
  assert.equal(formatManWon(Number.NaN), MISSING);
});

test('MAE 변화 문구: 양수 개선율은 감소, 음수는 증가로 방향을 글자로 표시한다', () => {
  assert.equal(formatMaeChange(0.382), '38.2% 감소');
  assert.equal(formatMaeChange(-0.041), '4.1% 증가');
  assert.equal(formatMaeChange(0), '변화 없음');
  assert.equal(formatMaeChange(null), MISSING);
});

test('지표 비교 방향: 폐기율은 낮을수록, 충족률·이익은 높을수록 좋다', () => {
  assert.equal(compareMetric(0.02, 0.07, 'lower'), 'better');
  assert.equal(compareMetric(0.09, 0.07, 'lower'), 'worse');
  assert.equal(compareMetric(0.97, 0.95, 'higher'), 'better');
  assert.equal(compareMetric(0.9, 0.95, 'higher'), 'worse');
  assert.equal(compareMetric(1, 1, 'higher'), 'same');
  assert.equal(compareMetric(null, 1, 'higher'), null);
  assert.equal(compareMetric(1, Number.NaN, 'lower'), null);
});

test('예측 동일 여부: 모든 결정의 상품별 예측이 같을 때만 true', () => {
  const decision = (k) => ({ orders: Object.fromEntries(PRODUCT_IDS.map((id, i) => [id, { forecast: i + k }])) });
  const run = (ks) => ({ result: { preOpening: { decision: decision(ks[0]) }, dailyLog: ks.slice(1).map((k) => ({ decision: k === null ? null : decision(k) })) } });
  assert.equal(forecastsIdentical(run([0, 1, null]), run([0, 1, null])), true);
  assert.equal(forecastsIdentical(run([0, 1, null]), run([0, 2, null])), false);
  assert.equal(forecastsIdentical(run([0, 1, null]), run([0, 1, 1])), false);
  assert.equal(forecastsIdentical(run([0, 1]), run([0, 1, null])), false);
});

// ─────────────────────────── 화면 설명과 코드의 일치 ───────────────────────────

test('날씨 예보 설명: 공개 범위의 예보는 실제 날씨와 같고(정확도 1), 범위 밖 날짜는 예보에 없다', () => {
  assert.equal(FORECAST_ACCURACY, 1);
  const scenario = generateScenario({ seed: 'demo-1', durationDays: 30 });
  for (let day = 0; day < scenario.days.length; day++) {
    const fc = getObservation(scenario, day).weatherForecast;
    const last = Math.min(scenario.days.length - 1, day + FORECAST_HORIZON_DAYS);
    assert.deepEqual(fc.map((f) => f.day), Array.from({ length: last - day + 1 }, (_, i) => day + i));
    for (const f of fc) assert.equal(f.weather, scenario.days[f.day].weather);
  }
  const model = read('src/ui/views/modelView.js');
  const official = read('src/ui/views/officialView.js');
  for (const src of [model, official]) assert.match(src, /예보 오차 없음/);
  assert.match(model, /예보 범위 밖의 미래 날씨는 에이전트가 알 수 없으며/);
});

test('발주 평가 점수 설명: J(q) = p·E[S₁] + c·E[S₂] − c·q이고, 점수가 같으면 더 적은 수량을 고른다', () => {
  // 수요 2개 확정, 기존 재고·이후 판매 없음. 판매가 = 매입가이면 J(0) = J(1) = J(2) = 0 → 가장 적은 0개
  const base = { cost: 1000, arrivalDay: 3, expiryDay: 3, lastDay: 10, lots: [], groupDemand: 0, demand: { pmf: [0, 0, 1] }, future: null };
  const tie = evaluateOrderCandidates({ ...base, price: 1000 });
  assert.deepEqual(tie.candidates.slice(0, 3).map((c) => c.expectedProfit), [0, 0, 0]);
  assert.equal(tie.best.quantity, 0);
  // 판매가 2000이면 J(q) = 2000·min(q, 2) − 1000·q → 2개
  const r = evaluateOrderCandidates({ ...base, price: 2000 });
  for (const c of r.candidates) assert.ok(Math.abs(c.expectedProfit - (2000 * Math.min(c.quantity, 2) - 1000 * c.quantity)) < 1e-9);
  assert.equal(r.best.quantity, 2);
  assert.equal(SCORE_TOLERANCE, 1e-6);
  const model = read('src/ui/views/modelView.js');
  assert.match(model, /J\(q\) = p × E\[S₁\] \+ c × E\[S₂\] − c × q/);
  assert.match(model, /점수가 같은 후보가 여럿이면 더 적은 수량을 고릅니다/);
  assert.match(model, /실제 운영이익이나 완전한 미래 이익이 아닙니다/);
});

test('화면 문구: 고정된 "60일"·"왼쪽 설정" 안내와 tune/eval 시드 문자열을 쓰지 않는다', () => {
  const sim = read('src/ui/views/simulationView.js');
  assert.doesNotMatch(sim, /왼쪽/);
  assert.doesNotMatch(sim, /60일 동안/);
  for (const f of ['src/ui/views/simulationView.js', 'src/ui/views/replayView.js', 'src/ui/views/learningView.js']) {
    assert.doesNotMatch(read(f), /['"`](tune|eval)-\d/, f);
  }
});
