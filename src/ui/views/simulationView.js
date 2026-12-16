/**
 * 시뮬레이션 화면 (브라우저 전용): 설정 → 실행 → 결과 대시보드, 상품별 성과, 일별 운영·의사결정, 수요 학습
 *
 * 상태는 runController.js가 나눠 보관한다: 마지막 정상 결과 / 실행 중 여부 / 가장 최근 실행 시도(성공·실패, 오류).
 * 현재 입력 설정은 폼에 있고, describeRunState()로 표시 중인 결과가 현재 결과인지 이전 결과인지 정한다.
 *
 * 새 실행은 "준비 후 확정"한다. 실행 결과로 대시보드 데이터를 만들고, 일별·학습 화면 객체를 새로 만들고,
 * 네 하위 화면을 화면 밖(문서에 붙이지 않은 요소)에서 모두 그려 본 뒤에야 마지막 정상 결과로 바꾼다.
 * 이 과정 어디서든 오류가 나면 이전 정상 결과(데이터·설정·제목·상품별·일별·학습 화면)는 그대로 남고,
 * "이전 결과"라는 안내를 다음 정상 실행 전까지 표시한다.
 *
 * 실행 중에는 설정 입력과 결과 영역을 실제로 비활성화(disabled, inert)해 키보드로도 바꿀 수 없게 한다.
 * 실행 중 다른 탭으로 이동해도 실행은 끝까지 진행되고, 재생 타이머는 멈춘다.
 */
import { h, replaceChildren } from '../dom.js';
import {
  CONDITION_DEFINITIONS,
  MAX_SCENARIO_INPUT_LENGTH,
  UI_DEFAULT_SETTINGS,
  UI_SEED_PREFIX,
  UI_SELECTED_PARAMS,
  runUiSimulationAsync,
  sameSettings,
  validateSettings,
} from '../simulationRunner.js';
import { createRunController, describeRunState } from '../runController.js';
import { DURATION_OPTIONS } from '../../config/simulation.js';
import { PRODUCTS } from '../../config/products.js';
import { buildDashboard, compareMetric, productRows } from '../viewModel.js';
import { layoutBarTable, layoutLineChart, niceTicks } from '../charts.js';
import {
  formatCount,
  formatDecimal,
  formatMaeChange,
  formatManWon,
  formatNumber,
  formatPercent,
  formatPointDiff,
  formatSignedPercent,
  formatSignedWon,
  formatWon,
  formatWonShort,
} from '../format.js';
import { BASIC_TERMS, barTable, callout, chartCard, details, glossary, kpiCard, section, strategyName, swatch, table } from './common.js';
import { createReplayView } from './replayView.js';
import { createLearningView } from './learningView.js';

const SUB_TABS = Object.freeze([
  { id: 'summary', label: '성과 요약' },
  { id: 'products', label: '상품별 성과' },
  { id: 'daily', label: '일별 운영·의사결정' },
  { id: 'learning', label: '수요 학습' },
]);

/** 비교 전략 짧은 소개 (실제 알고리즘과 일치하는 한 줄 설명) */
const STRATEGY_INTRO = Object.freeze([
  ['fixedOrder', '고정 발주', '매일 같은 기본 수량을 발주합니다. 다음 날 납품할 단체 주문만큼만 더합니다.'],
  ['targetStock', '목표 재고 보충', '정해 둔 목표 재고까지, 다음 날 팔 수 있는 재고가 모자란 만큼만 채웁니다.'],
  ['movingAverage', '이동평균 발주', '최근 며칠 매장 판매량의 평균을 다음 날 수요로 보고 발주합니다.'],
  ['adaptiveAgent', '적응형 에이전트', '판매·품절 기록으로 수요를 학습하고, 발주량 후보마다 기대 이익을 계산해 스스로 정합니다.'],
]);

const NARROW_QUERY = '(max-width: 1024px)';

/** 실패 단계별 오류 안내 제목 */
const FAILURE_TITLES = Object.freeze({
  execute: '시뮬레이션 실행 중 오류가 발생했습니다. ',
  prepare: '결과 화면을 준비하는 중 오류가 발생했습니다. ',
  commit: '결과를 화면에 표시하는 중 오류가 발생했습니다. ',
});

export function createSimulationView(root) {
  const ui = {
    subTab: 'summary',
    productStrategy: 'adaptiveAgent',
    settingsCollapsed: false,
  };
  /** 현재 화면에 보이는 결과 묶음 (= controller의 lastGood.bundle) */
  let current = null;

  const controller = createRunController({
    execute: (settings, { onProgress }) => runUiSimulationAsync(settings, { onProgress }),
    prepare: (run) => prepareBundle(run),
    commit: (bundle) => commitBundle(bundle),
  });

  // ── 설정 폼 ──
  const durationInputs = DURATION_OPTIONS.map((d) =>
    h('input', { type: 'radio', name: 'duration', value: String(d), id: `duration-${d}`, checked: d === UI_DEFAULT_SETTINGS.durationDays }),
  );
  const scenarioInput = h('input', {
    type: 'text',
    id: 'scenario-input',
    inputmode: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: String(MAX_SCENARIO_INPUT_LENGTH + 8),
    value: UI_DEFAULT_SETTINGS.scenario,
    'aria-describedby': 'scenario-help scenario-seed scenario-error',
  });
  const scenarioError = h('p', { id: 'scenario-error', class: 'field-error', 'aria-live': 'polite' });
  const durationError = h('p', { id: 'duration-error', class: 'field-error', 'aria-live': 'polite' });
  const discountInput = h('input', { type: 'checkbox', id: 'discount-input', checked: UI_DEFAULT_SETTINGS.closingDiscount, 'aria-describedby': 'discount-help' });
  const stockoutInput = h('input', { type: 'checkbox', id: 'stockout-input', checked: UI_DEFAULT_SETTINGS.stockoutComparison, 'aria-describedby': 'stockout-help' });
  const runButton = h('button', { type: 'submit', class: 'btn btn-primary', id: 'run-button' }, '시뮬레이션 실행');
  const seedPreview = h('span', { class: 'seed-preview num', id: 'seed-preview' });
  const staleNotice = h('p', { class: 'stale-notice', id: 'stale-notice', role: 'status', hidden: true });

  const fields = h(
    'fieldset',
    { class: 'form-fields' },
    h('legend', { class: 'visually-hidden' }, '시뮬레이션 설정'),
    h(
      'fieldset',
      { class: 'field' },
      h('legend', null, '운영 기간'),
      h(
        'div',
        { class: 'segmented', role: 'radiogroup', 'aria-describedby': 'duration-error' },
        durationInputs.map((input, i) => h('label', { class: 'segment', for: input.id }, input, h('span', null, `${DURATION_OPTIONS[i]}일`))),
      ),
      durationError,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'scenario-input', class: 'field-label' }, '시나리오 번호'),
      h('div', { class: 'prefixed-input' }, h('span', { class: 'prefix', 'aria-hidden': 'true' }, UI_SEED_PREFIX), scenarioInput),
      h('p', { id: 'scenario-help', class: 'field-help' }, '번호를 바꾸면 새로운 날씨와 고객 수요가 생성됩니다. 같은 번호로 실행하면 같은 운영 환경이 재현됩니다.'),
      h('p', { id: 'scenario-seed', class: 'field-help field-help-sub' }, '내부 시드: ', seedPreview, ' (공식 평가용 시나리오와 겹치지 않도록 demo-를 붙입니다)'),
      scenarioError,
    ),
    h(
      'fieldset',
      { class: 'field' },
      h('legend', null, '추가 비교 (선택)'),
      h(
        'label',
        { class: 'check', for: 'discount-input' },
        discountInput,
        h('span', null, h('strong', null, '마감 할인 비교'), h('small', { id: 'discount-help' }, '판매되지 않은 당일 만료 상품에 할인을 적용했을 때의 성과를 비교합니다. 할인을 켠 에이전트가 1개 추가됩니다.')),
      ),
      h(
        'label',
        { class: 'check', for: 'stockout-input' },
        stockoutInput,
        h('span', null, h('strong', null, '품절 보정 비교'), h('small', { id: 'stockout-help' }, '품절로 숨겨진 수요를 학습하는 기능이 운영 성과에 미치는 영향을 비교합니다. 품절 보정을 끈 에이전트가 1개 추가됩니다.')),
      ),
    ),
  );

  const form = h(
    'form',
    { class: 'settings-form', id: 'sim-settings', novalidate: true, 'aria-label': '시뮬레이션 설정' },
    fields,
    runButton,
    staleNotice,
    details(
      '적용 파라미터 보기 (공식 평가에서 확정한 값)',
      h('p', { class: 'note' }, '실행에 필요한 설정은 위 항목뿐입니다. 아래 값은 참고용이며, 별도의 사전 실험(선정용 시나리오)으로 정해 최종 평가 전에 확정했기 때문에 이 화면에서는 바꿀 수 없습니다.'),
      h(
        'ul',
        { class: 'param-list' },
        h('li', null, `고정 발주: 발주 계수 ${UI_SELECTED_PARAMS.fixedOrder.orderFactor}`),
        h('li', null, `목표 재고 보충: 발주 계수 ${UI_SELECTED_PARAMS.targetStock.orderFactor}`),
        h('li', null, `이동평균 발주: 발주 계수 ${UI_SELECTED_PARAMS.movingAverage.orderFactor}, 기간 ${UI_SELECTED_PARAMS.movingAverage.windowDays}일`),
        h(
          'li',
          null,
          `적응형 에이전트: 품절 보정 ${UI_SELECTED_PARAMS.adaptiveAgent.stockoutCorrection ? '켬' : '끔'}, 보정 상한 ${UI_SELECTED_PARAMS.adaptiveAgent.maxStockoutUplift}, ` +
            `기본 수준 사전 SD ${UI_SELECTED_PARAMS.adaptiveAgent.baseLevelPriorSd}, 효과 사전 SD ${UI_SELECTED_PARAMS.adaptiveAgent.effectPriorSd}, 초기 변동계수 ${UI_SELECTED_PARAMS.adaptiveAgent.initialCv}`,
        ),
      ),
    ),
  );

  // 좁은 화면에서 실행 후 설정을 접었을 때 보이는 요약
  const summaryText = h('p', { class: 'settings-summary-text' });
  const toggleButton = h('button', { type: 'button', class: 'btn btn-small', 'aria-controls': 'sim-settings', 'aria-expanded': 'true', id: 'settings-toggle' }, '설정 변경');
  const settingsSummary = h('div', { class: 'settings-summary' }, h('div', null, h('p', { class: 'settings-summary-label' }, '실행한 설정'), summaryText), toggleButton);
  toggleButton.addEventListener('click', () => setCollapsed(!ui.settingsCollapsed));

  const settingsCard = h('aside', { class: 'card settings-card', 'aria-label': '시뮬레이션 설정' }, h('h2', { class: 'panel-title' }, '시뮬레이션 설정'), settingsSummary, form);
  const statusArea = h('div', { class: 'run-status', role: 'status', 'aria-live': 'polite' });
  const alertArea = h('div', { class: 'run-alert' });
  const staleBanner = h('div', { class: 'stale-banner', hidden: true });
  const resultsArea = h('div', { class: 'results' });

  replaceChildren(root, h('div', { class: 'sim-layout' }, settingsCard, h('div', { class: 'sim-main' }, statusArea, alertArea, staleBanner, resultsArea)));

  function readForm() {
    const checked = durationInputs.find((i) => i.checked);
    return {
      durationDays: checked ? Number(checked.value) : null,
      scenario: scenarioInput.value,
      closingDiscount: discountInput.checked,
      stockoutComparison: stockoutInput.checked,
    };
  }

  function showFieldErrors(errors) {
    scenarioError.textContent = errors.filter((e) => e.field === 'scenario').map((e) => e.message).join(' ');
    durationError.textContent = errors.filter((e) => e.field === 'durationDays').map((e) => e.message).join(' ');
    scenarioInput.setAttribute('aria-invalid', errors.some((e) => e.field === 'scenario') ? 'true' : 'false');
  }

  function settingsLabel(s) {
    const extras = [s.closingDiscount ? '마감 할인 비교' : null, s.stockoutComparison ? '품절 보정 비교' : null].filter(Boolean);
    return `시나리오 ${s.scenario} · ${s.durationDays}일${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
  }

  /** 폼·안내·결과 영역의 표시 상태를 현재 상태에 맞춘다 */
  function syncState() {
    const v = validateSettings(readForm());
    seedPreview.textContent = v.ok ? `${UI_SEED_PREFIX}${v.settings.scenario}` : '–';
    if (v.ok) showFieldErrors([]);
    const s = describeRunState(controller.getState(), v, sameSettings);
    const good = controller.getLastGood();
    resultsArea.classList.toggle('is-stale', s.hasResult && !s.resultIsCurrent && s.staleReason !== 'running');
    resultsArea.classList.toggle('is-busy', s.phase === 'running');
    let notice = '';
    let banner = null;
    if (s.hasResult && s.staleReason) {
      const shown = settingsLabel(good.settings);
      if (s.staleReason === 'running') {
        notice = '';
      } else if (s.staleReason === 'last-run-failed') {
        notice = '가장 최근 실행이 실패했습니다. 표시 중인 결과는 이전 정상 실행 결과입니다.';
        banner = ['이전 정상 실행 결과입니다', `가장 최근 실행이 실패해 이전 결과(${shown})를 그대로 보여 줍니다. 다시 실행해 성공하면 새 결과로 바뀝니다.`];
      } else if (s.staleReason === 'invalid-input') {
        notice = '입력값에 오류가 있습니다. 표시 중인 결과는 이전 실행 결과입니다.';
        banner = ['이전 실행 결과입니다', `현재 입력값으로는 실행할 수 없습니다. 아래는 이전 결과(${shown})입니다.`];
      } else {
        notice = '설정이 바뀌었습니다. 표시 중인 결과는 이전 설정의 결과입니다. 다시 실행하면 새 설정이 반영됩니다.';
        banner = ['이전 설정의 결과입니다', `아래 결과는 ${shown} 설정으로 실행한 것입니다. 바뀐 설정을 반영하려면 다시 실행하세요.`];
      }
    }
    staleNotice.hidden = !notice;
    staleNotice.textContent = notice;
    staleBanner.hidden = !banner;
    replaceChildren(staleBanner, banner ? [h('strong', null, banner[0]), ' ', h('span', null, banner[1])] : null);
    summaryText.textContent = good ? settingsLabel(good.settings) : '';
    settingsCard.classList.toggle('has-result', Boolean(good));
  }

  function setCollapsed(collapsed) {
    ui.settingsCollapsed = collapsed && Boolean(controller.getLastGood());
    settingsCard.classList.toggle('is-collapsed', ui.settingsCollapsed);
    toggleButton.setAttribute('aria-expanded', ui.settingsCollapsed ? 'false' : 'true');
    toggleButton.textContent = ui.settingsCollapsed ? '설정 변경' : '설정 접기';
  }

  function setRunning(running) {
    fields.disabled = running;
    runButton.disabled = running;
    toggleButton.disabled = running;
    runButton.textContent = running ? '실행 중…' : '시뮬레이션 실행';
    if (running) root.setAttribute('aria-busy', 'true');
    else root.removeAttribute('aria-busy');
    // 실행 중에는 결과 영역을 키보드·마우스로 조작할 수 없게 한다(하위 탭, 전략 선택, 재생 등)
    resultsArea.inert = running;
    if (running) resultsArea.setAttribute('aria-hidden', 'true');
    else resultsArea.removeAttribute('aria-hidden');
  }

  form.addEventListener('input', syncState);
  form.addEventListener('change', syncState);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    start();
  });

  function progressNode(done, total, key) {
    const next = key ? CONDITION_DEFINITIONS[key].label : '결과 정리';
    return h(
      'div',
      { class: 'progress-box' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      h('span', null, `실행 중 ${done}/${total} — ${done < total ? `${next} 운영 중` : '결과 화면 준비 중'}`),
      h('progress', { max: String(total), value: String(done), 'aria-label': '실행 진행률' }),
    );
  }

  async function start() {
    if (controller.isRunning()) return; // 중복 실행 방지 (버튼·입력은 실행 중 비활성)
    const v = validateSettings(readForm());
    if (!v.ok) {
      showFieldErrors(v.errors);
      setCollapsed(false);
      const first = v.errors[0];
      (first.field === 'scenario' ? scenarioInput : durationInputs[0]).focus();
      replaceChildren(alertArea, callout('error', h('strong', null, '실행하지 않았습니다. '), v.errors.map((e) => e.message).join(' ')));
      syncState();
      return;
    }
    showFieldErrors([]);
    replaceChildren(alertArea);
    if (current) current.replay.stop();
    setRunning(true);
    replaceChildren(statusArea, progressNode(0, 1, null));
    const startedAt = performance.now();
    pendingStartedAt = startedAt;
    syncState();
    const outcome = await controller.start(v.settings, {
      onProgress: ({ done, total, key }) => replaceChildren(statusArea, progressNode(done, total, key)),
    });
    setRunning(false);
    replaceChildren(statusArea);
    if (outcome.status === 'succeeded') {
      // 결과는 controller 안의 commit 단계(commitBundle)에서 이미 화면에 적용됐다.
      if (window.matchMedia && window.matchMedia(NARROW_QUERY).matches) setCollapsed(true);
      syncState();
      if (isShown()) resultsArea.querySelector('.result-title')?.focus();
    } else if (outcome.status === 'failed') {
      const good = controller.getLastGood();
      const err = outcome.error;
      replaceChildren(
        alertArea,
        callout(
          'error',
          h('strong', null, FAILURE_TITLES[outcome.stage] ?? FAILURE_TITLES.execute),
          `이번 실행(${settingsLabel(v.settings)})의 결과는 표시하지 않습니다. `,
          good ? `아래는 이전 정상 실행 결과(${settingsLabel(good.settings)})입니다. ` : '표시할 이전 결과가 없습니다. ',
          h('span', { class: 'error-detail' }, `오류 내용: ${err?.message ?? String(err)}`),
        ),
      );
      setCollapsed(false);
      syncState();
      if (isShown()) runButton.focus();
    }
  }
  let pendingStartedAt = 0;

  function isShown() {
    return !root.hidden && root.isConnected;
  }

  /**
   * 새 실행 결과의 화면 묶음을 준비한다. 확정된 화면 상태(current, 결과 영역)는 건드리지 않는다.
   * 네 하위 화면을 화면 밖 요소에 모두 그려 보아, 그리기 단계의 오류도 확정 전에 드러나게 한다.
   * 지금 선택된 하위 화면은 실제 화면용(id·aria 연결 포함)으로 마지막에 그려 bundle.stage에 둔다.
   * 확정(commitBundle)은 이 요소들을 결과 영역으로 옮기기만 하고 다시 그리지 않는다.
   */
  function prepareBundle(run) {
    const dashboard = buildDashboard(run);
    const replay = createReplayView(current ? current.replay.getPreferences() : undefined);
    const learning = createLearningView(current ? current.learning.getPreferences() : undefined);
    replay.setRun(run);
    learning.setRun(run);
    const bundle = { run, dashboard, replay, learning, elapsedMs: performance.now() - pendingStartedAt, stage: null };
    for (const t of SUB_TABS) if (t.id !== ui.subTab) renderResultsInto(document.createElement('div'), bundle, t.id);
    const stage = document.createElement('div');
    renderResultsInto(stage, bundle, ui.subTab, true);
    replay.stop();
    bundle.stage = stage;
    return bundle;
  }

  /**
   * 준비가 끝난 묶음을 실제 화면에 확정한다(controller의 commit 단계, 실패하면 controller가 실패로 기록).
   * 미리 그린 화면 요소를 결과 영역으로 옮긴다. 도중에 오류가 나면 current와 결과 영역을 적용 전 상태로 되돌리고
   * 오류를 다시 던진다. 그래서 이전 정상 결과와 화면이 그대로 남고 controller의 lastGood도 바뀌지 않는다.
   */
  function commitBundle(bundle) {
    const previous = current;
    const previousNodes = [...resultsArea.childNodes];
    const nodes = [...bundle.stage.childNodes];
    try {
      current = bundle;
      resultsArea.replaceChildren(...nodes);
    } catch (error) {
      current = previous;
      try {
        resultsArea.replaceChildren(...previousNodes);
      } catch {
        // 되돌리기마저 실패하면 이전 결과를 다시 그린다(원래 오류를 보고한다).
        renderResults();
      }
      throw error;
    }
    bundle.stage = null;
    if (previous) previous.replay.stop();
  }

  // ── 결과 ──
  function renderIntro() {
    replaceChildren(
      resultsArea,
      h(
        'div',
        { class: 'card intro-card' },
        h('p', { class: 'eyebrow' }, '가상 카페 운영 시뮬레이터'),
        h('h2', { class: 'intro-title' }, '같은 카페, 같은 손님. 발주 방식에 따라 이익은 얼마나 달라질까요?'),
        h(
          'p',
          { class: 'lead' },
          '대학가의 가상 카페를 선택한 기간 동안 운영하며, 네 가지 발주 전략을 똑같은 날씨·고객 수요에서 비교합니다. ' +
            '적응형 에이전트는 판매 기록으로 수요를 학습하고 매일 발주량을 스스로 정합니다.',
        ),
        h(
          'ol',
          { class: 'step-cards' },
          h('li', null, h('span', { class: 'step-n', 'aria-hidden': 'true' }, '1'), h('strong', null, '설정 고르기'), h('span', null, '운영 기간과 시나리오 번호를 정합니다. 기본값 그대로 실행해도 됩니다.')),
          h('li', null, h('span', { class: 'step-n', 'aria-hidden': 'true' }, '2'), h('strong', null, '실행'), h('span', null, '「시뮬레이션 실행」을 누르면 이 브라우저 안에서 바로 계산합니다(외부 서버·AI API 없음).')),
          h('li', null, h('span', { class: 'step-n', 'aria-hidden': 'true' }, '3'), h('strong', null, '결과 보기'), h('span', null, '성과 요약, 상품별 성과, 날짜별 운영과 에이전트의 결정 이유, 수요 학습 과정을 봅니다.')),
        ),
        h('h3', { class: 'intro-sub' }, '비교하는 네 가지 발주 전략'),
        h(
          'ul',
          { class: 'strategy-intro' },
          STRATEGY_INTRO.map(([key, name, desc]) => h('li', { class: key === 'adaptiveAgent' ? 'is-agent' : null }, h('strong', null, swatch(key), name), h('span', null, desc))),
        ),
        details('처음 보는 용어 설명 (시나리오, 품절 보정, MAE, 선정 파라미터)', glossary(BASIC_TERMS)),
        callout(
          'info',
          h('strong', null, '단일 시뮬레이션과 공식 평가는 다릅니다. '),
          '여기서 실행하는 결과는 시나리오 하나의 결과입니다. 평가용 시나리오 100개로 확정한 성과와 평가 기준 판정은 「공식 평가 결과」 화면에 있습니다.',
        ),
      ),
    );
  }

  function subTabBar(bundle, active, live) {
    const buttons = SUB_TABS.map((t) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: live ? `subtab-${t.id}` : null,
          'aria-selected': active === t.id ? 'true' : 'false',
          'aria-controls': live ? 'subpanel' : null,
          tabindex: active === t.id ? '0' : '-1',
          class: 'subtab',
          onclick: () => selectSubTab(t.id),
          onkeydown: (e) => {
            const i = SUB_TABS.findIndex((x) => x.id === t.id);
            let j = null;
            if (e.key === 'ArrowRight') j = (i + 1) % SUB_TABS.length;
            if (e.key === 'ArrowLeft') j = (i - 1 + SUB_TABS.length) % SUB_TABS.length;
            if (e.key === 'Home') j = 0;
            if (e.key === 'End') j = SUB_TABS.length - 1;
            if (j !== null) {
              e.preventDefault();
              selectSubTab(SUB_TABS[j].id);
              document.getElementById(`subtab-${SUB_TABS[j].id}`)?.focus();
            }
          },
        },
        t.label,
      ),
    );
    return h('div', { class: 'subtabs', role: 'tablist', 'aria-label': '결과 보기' }, buttons);
  }

  function selectSubTab(id) {
    if (controller.isRunning() || !current) return;
    if (ui.subTab === id) return;
    if (ui.subTab === 'daily') current.replay.stop();
    ui.subTab = id;
    renderResults();
  }

  function resultHeader(bundle) {
    const d = bundle.dashboard;
    const s = d.settings;
    const extras = [s.closingDiscount ? '마감 할인 비교' : null, s.stockoutComparison ? '품절 보정 비교' : null].filter(Boolean);
    return h(
      'div',
      { class: 'result-header' },
      h(
        'div',
        null,
        h('p', { class: 'eyebrow' }, '단일 시뮬레이션 결과'),
        h('h2', { class: 'panel-title result-title', tabindex: '-1' }, `시나리오 ${s.scenario} · ${d.durationDays}일 운영`),
        h(
          'p',
          { class: 'muted small' },
          `비교 조건 ${bundle.run.conditions.length}개${extras.length ? ` (${extras.join(', ')} 포함)` : ''} · 내부 시드 ${d.seed} · 계산 시간 약 ${formatNumber(bundle.elapsedMs / 1000, 1)}초`,
        ),
      ),
      h('span', { class: 'badge badge-neutral', title: '공식 평가 기준(AC1~AC5) 판정은 평가용 시나리오 100개에만 적용합니다.' }, '공식 평가 아님 · 판정 미적용'),
    );
  }

  function renderResults() {
    if (!current) {
      renderIntro();
      return;
    }
    renderResultsInto(resultsArea, current, ui.subTab, true);
  }

  /** 결과 화면 하나를 target에 그린다(화면 밖 요소에 그려 미리 확인할 때도 같은 함수) */
  function renderResultsInto(target, bundle, subTab, live = false) {
    const panel = h('div', { id: live ? 'subpanel' : null, role: 'tabpanel', 'aria-labelledby': live ? `subtab-${subTab}` : null, class: 'subpanel' });
    replaceChildren(target, resultHeader(bundle), subTabBar(bundle, subTab, live), panel);
    if (subTab === 'summary') renderSummary(panel, bundle);
    else if (subTab === 'products') renderProducts(panel, bundle);
    else if (subTab === 'daily') bundle.replay.render(panel);
    else bundle.learning.render(panel);
  }

  function renderSummary(panel, bundle) {
    const d = bundle.dashboard;
    const k = d.kpis;
    const rows = d.rows;
    const ma = rows.find((r) => r.key === 'movingAverage');
    const leaderNames = rows.filter((r) => k.leaders.includes(r.key)).map((r) => r.label).join(', ');
    const imp = k.improvementVsMovingAverage;
    const impJudge = imp === null ? null : imp > 0 ? 'better' : imp < 0 ? 'worse' : 'same';
    const hero = h(
      'div',
      { class: 'card kpi-hero' },
      h(
        'div',
        { class: 'kpi-hero-main' },
        h('p', { class: 'kpi-label' }, '적응형 에이전트 운영이익'),
        h('p', { class: 'kpi-hero-value num' }, formatManWon(k.agentProfit)),
        h('p', { class: 'kpi-sub num' }, `${formatWon(k.agentProfit)} · ${d.durationDays}일 합계 (매출 − 상품 매입비)`),
      ),
      h(
        'dl',
        { class: 'kpi-hero-facts' },
        h(
          'div',
          null,
          h('dt', null, '이동평균 발주 대비'),
          h('dd', { class: `num judge-${impJudge ?? 'none'}` }, formatSignedPercent(imp)),
          h('dd', { class: 'fact-sub' }, imp === null ? '이동평균 운영이익이 0 이하라 개선율을 계산하지 않습니다.' : `이동평균 ${formatWon(ma.operatingProfit)}`),
        ),
        h(
          'div',
          null,
          h('dt', null, '기본 4전략 중 운영이익 순위'),
          h('dd', { class: `num judge-${k.agentIsTop ? 'better' : 'worse'}` }, `${k.agentRank}위`),
          h(
            'dd',
            { class: 'fact-sub' },
            k.agentIsTop
              ? k.leaders.length > 1
                ? `공동 1위 (${leaderNames})`
                : k.strongestBaselineKey === 'movingAverage'
                  ? '이동평균 발주가 이 시나리오의 가장 강한 기존 전략입니다.'
                  : `가장 강한 기존 전략(${k.strongestBaselineLabel}) 대비 ${formatSignedPercent(k.improvementVsStrongestBaseline)}`
              : `1위: ${leaderNames}`,
          ),
        ),
      ),
    );
    const wasteJ = compareMetric(k.agentWasteRate, ma.wasteRate, 'lower');
    const fillJ = compareMetric(k.agentFillRate, ma.fillRate, 'higher');
    const maeImp = k.agentMaeImprovement;
    const secondary = h(
      'div',
      { class: 'kpi-grid kpi-grid-3' },
      kpiCard({
        label: '폐기율 (낮을수록 좋음)',
        value: formatPercent(k.agentWasteRate),
        detail: `이동평균 ${formatPercent(ma.wasteRate)}${wasteJ === 'better' ? '보다 낮음' : wasteJ === 'worse' ? '보다 높음' : wasteJ === 'same' ? '과 같음' : ''}`,
        judge: wasteJ,
      }),
      kpiCard({
        label: '정가 수요 충족률 (높을수록 좋음)',
        value: formatPercent(k.agentFillRate),
        detail: `이동평균 ${formatPercent(ma.fillRate)}${fillJ === 'better' ? '보다 높음' : fillJ === 'worse' ? '보다 낮음' : fillJ === 'same' ? '과 같음' : ''}`,
        judge: fillJ,
      }),
      kpiCard({
        label: '예측 오차(MAE) 변화',
        value: formatMaeChange(maeImp),
        detail: `초기 7일 ${formatDecimal(k.agentEarlyMae)}개 → 후기 30일 ${formatDecimal(k.agentLateMae)}개`,
        judge: maeImp === null ? null : maeImp > 0 ? 'better' : maeImp < 0 ? 'worse' : 'same',
        hint: d.forecastOverlapping ? '30일 운영에서는 초기 7일이 후기 30일 안에 포함되어 두 구간이 겹칩니다.' : null,
      }),
    );

    const ordered = [...rows.filter((r) => r.role === 'base'), ...rows.filter((r) => r.role !== 'base')];
    const layout = layoutBarTable({
      rows: ordered,
      metrics: [
        { key: 'profit', field: 'operatingProfit', format: formatManWon, domain: 'auto' },
        { key: 'waste', field: 'wasteRate', format: (v) => formatPercent(v), domain: 'nice' },
        { key: 'fill', field: 'fillRate', format: (v) => formatPercent(v), domain: [0, 1] },
      ],
    });
    const wasteMax = layout.metrics[1].hi;
    const compareCard = h(
      'section',
      { class: 'card compare-card', 'aria-labelledby': 'compare-title' },
      h('h3', { class: 'card-title', id: 'compare-title' }, '전략별 핵심 지표'),
      h('p', { class: 'card-sub' }, '같은 시나리오에서 운영한 결과입니다. 순위는 마감 할인을 끈 기본 4전략으로만 매깁니다.'),
      barTable({
        caption: '전략별 운영이익, 폐기율, 정가 수요 충족률',
        layout,
        metrics: [
          { title: '운영이익', sub: '높을수록 좋음' },
          { title: '폐기율', sub: `낮을수록 좋음 · 막대 0~${formatPercent(wasteMax, 0)}` },
          { title: '정가 수요 충족률', sub: '높을수록 좋음 · 막대 0~100%' },
        ],
        rowHeader: (r) => strategyName(r.key, r.label),
        barKey: (r) => r.key,
        rowClass: (r) => (r.role === 'base' ? null : 'row-extra'),
        groupLabel: (r, i) => (r.role !== 'base' && (i === 0 || ordered[i - 1].role === 'base') ? '추가 비교 (순위에서 제외)' : null),
      }),
    );

    const lastDay = d.durationDays - 1;
    const cumulative = chartCard({
      title: '누적 운영이익 추이',
      subtitle: `개업 전 발주 매입비에서 시작해 마지막 운영일(${lastDay}일차) 마감까지. 마지막 값 = 전체 운영이익`,
      legendItems: d.cumulative.map((c) => ({ key: c.key, label: c.label })),
      legendLine: true,
      build: (width) =>
        layoutLineChart({
          series: d.cumulative.map((c) => ({ key: c.key, label: c.label, points: c.points.map((p) => ({ x: p.day, y: p.value })) })),
          ariaLabel: `전략별 누적 운영이익 꺾은선 그래프 (개업 전부터 ${lastDay}일차까지)`,
          xLabel: (x) => (x < 0 ? '개업 전' : `${x}일`),
          yLabel: formatWonShort,
          width,
          height: width < 520 ? 230 : 270,
        }),
      note: '가로축 0일 = 첫 영업일(0일차). 개업 전 값은 첫날 판매분을 미리 산 매입비(음수)입니다.',
    });

    const hasDiscount = Boolean(d.discount);
    const columns = [
      { label: '전략', cell: (r) => strategyName(r.key, r.label) },
      { label: '운영이익', num: true, cell: (r) => formatWon(r.operatingProfit) },
      { label: '매출', num: true, cell: (r) => formatWon(r.revenue) },
      { label: '상품 매입비', num: true, cell: (r) => formatWon(r.purchaseCost) },
      { label: '폐기율', num: true, cell: (r) => formatPercent(r.wasteRate) },
      { label: '정가 수요 충족률', num: true, cell: (r) => formatPercent(r.fillRate) },
      { label: '단체 주문 충족률', num: true, cell: (r) => formatPercent(r.groupFillRate), title: '단체 주문이 없으면 계산하지 않습니다(–).' },
      { label: '품절 관측 상품·일', num: true, cell: (r) => formatNumber(r.stockoutDays) },
      { label: '종료 재고', num: true, cell: (r) => formatCount(r.endingStock) },
      { label: '초기 7일 MAE', num: true, cell: (r) => formatDecimal(r.earlyMae) },
      { label: '후기 30일 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
      { label: 'MAE 감소율', num: true, cell: (r) => formatSignedPercent(r.maeImprovement) },
      ...(hasDiscount
        ? [
            { label: '할인 판매', num: true, cell: (r) => formatCount(r.discountSoldQuantity) },
            { label: '할인 매출', num: true, cell: (r) => formatWon(r.discountRevenue) },
          ]
        : []),
    ];

    replaceChildren(
      panel,
      h('div', { class: 'summary-top' }, hero, secondary),
      compareCard,
      cumulative,
      section(
        '전략별 상세 성과',
        null,
        details(
          '상세 성과 표 펼치기 (매출·매입비·단체 주문·품절·MAE 등)',
          table({ columns, rows, caption: '전략별 상세 성과', rowClass: (r) => (r.key === 'adaptiveAgent' ? 'row-highlight' : null) }),
          h(
            'p',
            { class: 'note' },
            '모든 값은 이 시나리오 하나의 결과입니다. 비율은 기간 전체 수량 합계로 계산합니다(일별 비율의 평균이 아님). ' +
              '운영이익 = 판매 매출(정가 + 할인) − 상품 매입비. 임대료·인건비 등을 넣지 않은 모형 내부 지표이며, 운영 종료 때 남은 재고의 가치는 더하지 않습니다. ' +
              'MAE는 다음 날 정가 총수요 예측과 실제 수요의 평균 차이(개)입니다.',
          ),
        ),
      ),
      hasDiscount ? renderDiscountEffect(d.discount) : null,
      d.stockout ? renderStockoutEffect(d.stockout) : null,
    );
  }

  function renderDiscountEffect(x) {
    return section(
      '마감 할인 효과 (같은 에이전트, 할인 끔 → 켬)',
      '발주 성능 비교와 섞지 않도록, 할인을 끈 에이전트와 켠 에이전트만 따로 비교합니다.',
      h(
        'div',
        { class: 'kpi-grid kpi-grid-4' },
        kpiCard({ label: '운영이익 변화', value: formatSignedWon(x.profitChange), detail: `${formatWon(x.profitOff)} → ${formatWon(x.profitOn)}` }),
        kpiCard({ label: '할인 판매', value: formatCount(x.discountSoldQuantity), detail: `할인 매출 ${formatWon(x.discountRevenue)}` }),
        kpiCard({ label: '폐기 감소', value: formatCount(x.disposedReduction), detail: `${formatCount(x.disposedOff)} → ${formatCount(x.disposedOn)}` }),
        kpiCard({ label: '폐기율 변화', value: formatPointDiff(x.wasteRateChange), detail: `${formatPercent(x.wasteRateOff)} → ${formatPercent(x.wasteRateOn)}` }),
      ),
      h(
        'ul',
        { class: 'check-list' },
        h('li', null, `모든 발주 결정에서 발주 수량이 할인 끔과 같음: ${x.ordersIdentical ? '예' : '아니요'}`),
        h('li', null, `모든 날·상품에서 정가 판매(단체 납품 + 매장 판매)가 할인 끔과 같음: ${x.fullPriceSalesIdentical ? '예' : '아니요'}`),
        h('li', null, `할인 판매율(할인 판매 ÷ 당일 만료 예정 재고): ${formatPercent(x.discountSellThroughRate)} · 정가 수요 충족률 ${formatPercent(x.fillRateOff)} → ${formatPercent(x.fillRateOn)}`),
      ),
      details(
        '상품별 마감 할인 효과와 할인율 선택 횟수',
        table({
          caption: '상품별 마감 할인 효과',
          columns: [
            { label: '상품', cell: (r) => r.name },
            { label: '운영이익 변화', num: true, cell: (r) => formatSignedWon(r.profitChange) },
            { label: '할인 판매', num: true, cell: (r) => formatCount(r.discountSoldQuantity) },
            { label: '할인 매출', num: true, cell: (r) => formatWon(r.discountRevenue) },
            { label: '폐기 감소', num: true, cell: (r) => formatCount(r.disposedReduction) },
            { label: '폐기율 끔 → 켬', num: true, cell: (r) => `${formatPercent(r.wasteRateOff)} → ${formatPercent(r.wasteRateOn)}` },
            ...[10, 20, 30, 40, 50].map((rate) => ({ label: `${rate}% 선택`, num: true, cell: (r) => formatNumber(r.rateCounts[rate]) })),
          ],
          rows: x.byProduct,
        }),
      ),
      h(
        'p',
        { class: 'note' },
        '모형 가정: 마감 할인 고객은 정가 고객과 별개의 잠재 고객이고, 할인이 정가 수요를 빼앗지 않으며(잠식 없음), 할인 운영에 추가 비용이 없습니다. ' +
          '이 가정에서는 할인이 발주와 정가 판매를 바꾸지 않으므로 운영이익 증가 = 할인 매출, 폐기 감소 = 할인 판매 수량이 됩니다.',
      ),
    );
  }

  function renderStockoutEffect(x) {
    return section(
      '품절 보정 효과 (보조 비교: 보정 켬 − 끔)',
      '품절 보정을 끈 에이전트는 선정 파라미터에서 품절 보정만 끈 것이며 따로 최적화하지 않았습니다.',
      table({
        caption: '품절 보정 켬/끔 비교',
        columns: [
          { label: '조건', cell: (r) => strategyName(r.key, r.label) },
          { label: '운영이익', num: true, cell: (r) => formatWon(r.operatingProfit) },
          { label: '폐기율', num: true, cell: (r) => formatPercent(r.wasteRate) },
          { label: '정가 수요 충족률', num: true, cell: (r) => formatPercent(r.fillRate) },
          { label: '품절 관측 상품·일', num: true, cell: (r) => formatNumber(r.stockoutDays) },
          { label: '후기 30일 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
        ],
        rows: [x.on, x.off],
      }),
      h(
        'p',
        { class: 'note' },
        `켬 − 끔: 운영이익 ${formatSignedWon(x.profitChange)}, 폐기율 ${formatPointDiff(x.wasteRateChange)}, 충족률 ${formatPointDiff(x.fillRateChange)}. ` +
          '품절 보정은 품절된 날의 판매량을 실제 수요의 하한으로 보고 수요 추정을 올리므로, 충족률이 오르는 대신 폐기도 늘 수 있습니다.',
      ),
    );
  }

  function renderProducts(panel, bundle) {
    const conds = bundle.run.conditions;
    const key = conds.some((c) => c.key === ui.productStrategy) ? ui.productStrategy : 'adaptiveAgent';
    const cond = conds.find((c) => c.key === key);
    const chooser = h(
      'div',
      { class: 'chip-group', role: 'radiogroup', 'aria-label': '상품별 성과를 볼 전략' },
      conds.map((c) =>
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': c.key === key ? 'true' : 'false',
            class: 'chip',
            onclick: () => {
              if (controller.isRunning()) return;
              ui.productStrategy = c.key;
              renderResults();
            },
          },
          strategyName(c.key, c.label),
        ),
      ),
    );
    const rows = productRows(cond);
    const allRows = conds.flatMap((c) => productRows(c));
    // 막대 기준을 전략과 무관하게 같게 둔다(전략을 바꿔도 같은 척도로 비교)
    const profitLo = Math.min(0, ...allRows.map((r) => r.operatingProfit));
    const profitHi = Math.max(0, ...allRows.map((r) => r.operatingProfit));
    const wasteHi = Math.max(0, ...allRows.map((r) => r.wasteRate ?? 0));
    const wasteTicks = niceTicks(0, wasteHi, 4);
    const wasteLayout = wasteTicks[wasteTicks.length - 1];
    const fixedLayout = layoutBarTable({
      rows,
      metrics: [
        { key: 'profit', field: 'operatingProfit', format: formatManWon, domain: [profitLo, profitHi] },
        { key: 'waste', field: 'wasteRate', format: (v) => formatPercent(v), domain: [0, wasteLayout] },
        { key: 'fill', field: 'fillRate', format: (v) => formatPercent(v), domain: [0, 1] },
      ],
    });
    const matrix = PRODUCTS.map((p) => {
      const values = conds.map((c) => productRows(c).find((r) => r.id === p.id));
      const baseIdx = conds.map((c, i) => (c.role === 'base' ? i : -1)).filter((i) => i >= 0);
      const best = Math.max(...baseIdx.map((i) => values[i].operatingProfit));
      return { name: p.name, values, bestIdx: baseIdx.filter((i) => values[i].operatingProfit === best) };
    });
    replaceChildren(
      panel,
      section(
        '상품별 성과',
        '전략을 고르면 상품 5종의 운영이익, 폐기율, 정가 수요 충족률을 같은 척도로 보여 줍니다(막대 기준은 모든 전략에 공통).',
        chooser,
        h(
          'div',
          { class: 'card compare-card' },
          h('h4', { class: 'card-title' }, strategyName(cond.key, `${cond.label}: 상품별 핵심 지표`)),
          barTable({
            caption: `${cond.label} 상품별 운영이익, 폐기율, 정가 수요 충족률`,
            layout: fixedLayout,
            metrics: [
              { title: '운영이익', sub: '높을수록 좋음' },
              { title: '폐기율', sub: `낮을수록 좋음 · 막대 0~${formatPercent(wasteLayout, 0)}` },
              { title: '정가 수요 충족률', sub: '높을수록 좋음 · 막대 0~100%' },
            ],
            rowHeader: (r) => r.name,
            barKey: () => cond.key,
            firstHeader: '상품',
          }),
        ),
        details(
          `${cond.label} 상품별 상세 표 (매출·매입비·판매량·입고·폐기량·품절·MAE)`,
          table({
            caption: `${cond.label} 상품별 성과`,
            columns: [
              { label: '상품', cell: (r) => r.name },
              { label: '운영이익', num: true, cell: (r) => formatWon(r.operatingProfit) },
              { label: '매출', num: true, cell: (r) => formatWon(r.revenue) },
              { label: '매입비', num: true, cell: (r) => formatWon(r.purchaseCost) },
              { label: '판매량 (정가)', num: true, cell: (r) => formatCount(r.fullPriceSoldQuantity) },
              { label: '할인 판매', num: true, cell: (r) => formatCount(r.discountSoldQuantity) },
              { label: '입고', num: true, cell: (r) => formatCount(r.receivedQuantity) },
              { label: '폐기량', num: true, cell: (r) => formatCount(r.disposedQuantity) },
              { label: '폐기율', num: true, cell: (r) => formatPercent(r.wasteRate) },
              { label: '정가 수요 충족률', num: true, cell: (r) => formatPercent(r.fillRate) },
              { label: '품절 관측 일수', num: true, cell: (r) => formatNumber(r.stockoutDays) },
              { label: '초기 MAE', num: true, cell: (r) => formatDecimal(r.earlyMae) },
              { label: '후기 MAE', num: true, cell: (r) => formatDecimal(r.lateMae) },
            ],
            rows,
          }),
        ),
      ),
      section(
        '상품 × 전략 비교 (운영이익 / 폐기율 / 충족률)',
        '같은 상품에서 어떤 전략이 유리했는지 그대로 보여 줍니다. 「최고」는 기본 4전략 중 그 상품의 운영이익이 가장 큰 전략입니다. 에이전트가 모든 상품에서 앞서는 것은 아닙니다.',
        table({
          caption: '상품별 전략 비교',
          columns: [
            { label: '상품', cell: (r) => r.name },
            ...conds.map((c, i) => ({
              label: c.shortLabel,
              num: true,
              cell: (r) =>
                h(
                  'span',
                  { class: 'stack' },
                  h('span', null, formatWon(r.values[i].operatingProfit), r.bestIdx.includes(i) ? h('span', { class: 'tag tag-best' }, '최고') : null),
                  h('span', { class: 'muted small' }, `폐기 ${formatPercent(r.values[i].wasteRate)} · 충족 ${formatPercent(r.values[i].fillRate)}`),
                ),
            })),
          ],
          rows: matrix,
        }),
      ),
    );
  }

  // 화면 폭이 넓어지면 접힌 설정을 자동으로 펼친다(넓은 화면에서는 항상 옆에 보임)
  if (window.matchMedia) {
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => {
      if (!mq.matches) setCollapsed(false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
  }

  setCollapsed(false);
  syncState();
  renderResults();
  return {
    /** 다른 화면으로 이동할 때: 재생 타이머 정리 (실행 중이면 실행은 계속 진행) */
    deactivate() {
      if (current) current.replay.stop();
    },
    getState: () => ({ ...controller.getState(), ui: { ...ui } }),
  };
}
