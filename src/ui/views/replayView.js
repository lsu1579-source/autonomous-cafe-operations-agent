/**
 * 일별 운영 기록 탐색·재생과 의사결정 설명 (브라우저 전용)
 *
 * 재생은 이미 끝난 시뮬레이션의 기록을 순서대로 보여 줄 뿐이다. 재생 중에 시뮬레이션을 새로 실행하거나
 * 에이전트의 결정을 바꾸지 않는다. 타이머는 하나만 두고, 새 실행·화면 이동·하위 탭 이동 때 멈춘다.
 *
 * 정보 위계: 날짜·환경·당일 손익과 하루 흐름 → 상품별 발주 수량 한눈에 → 고른 상품의 핵심 근거와 기록된 이유(원문)
 * → (펼치면) 예측 분포·배율·후보 평가 등 계산 근거. 기록에 없는 이유를 만들지 않고, 기록된 이유는 그대로 보여 준다.
 */
import { h, replaceChildren } from '../dom.js';
import { dayRange, dayView, decisionView, PRE_OPENING } from '../viewModel.js';
import { PRODUCTS } from '../../config/products.js';
import {
  formatCount,
  formatDay,
  formatDecimal,
  formatNumber,
  formatSignedWon,
  formatWeather,
  formatWon,
  MISSING,
} from '../format.js';
import { details, strategyName, table } from './common.js';

const SPEEDS = Object.freeze([
  { id: 'slow', label: '0.5배', ms: 1600 },
  { id: 'normal', label: '1배', ms: 900 },
  { id: 'fast', label: '2배', ms: 450 },
  { id: 'faster', label: '4배', ms: 220 },
]);

const STATUS_LABEL = Object.freeze({
  observed: '판매량 = 수요로 학습',
  'censored-corrected': '품절 → 수요 보정 후 학습',
  'censored-raw': '품절 → 보정 없이 판매량으로 학습',
  'no-stock': '매장 판매 0개·품절 관측 → 학습 제외',
});

/**
 * @param {{ strategyKey?: string, productId?: string, speed?: string }} [prefs] 이전 실행에서 고른 전략·상품·속도(새 실행에도 유지)
 */
export function createReplayView(prefs = {}) {
  const st = {
    run: null,
    strategyKey: prefs.strategyKey ?? 'adaptiveAgent',
    productId: prefs.productId ?? PRODUCTS[0].id,
    day: PRE_OPENING,
    playing: false,
    speed: prefs.speed ?? 'normal',
    timer: null,
  };
  let els = null;

  function stop() {
    if (st.timer !== null) {
      clearInterval(st.timer);
      st.timer = null;
    }
    st.playing = false;
    if (els) {
      els.play.textContent = '▶ 재생';
      els.play.setAttribute('aria-pressed', 'false');
    }
  }

  function setRun(run) {
    stop();
    st.run = run;
    st.day = PRE_OPENING;
    if (!run.conditions.some((c) => c.key === st.strategyKey)) st.strategyKey = 'adaptiveAgent';
    els = null;
  }

  function cond() {
    return st.run.conditions.find((c) => c.key === st.strategyKey);
  }

  function setDay(day) {
    const { min, max } = dayRange(st.run);
    st.day = Math.max(min, Math.min(max, day));
    if (els) {
      els.slider.value = String(st.day);
      els.slider.setAttribute('aria-valuetext', dayLabelText());
      els.dayLabel.textContent = dayLabelText();
      renderDay();
    }
  }

  function dayLabelText() {
    const total = st.run.durationDays;
    if (st.day === PRE_OPENING) return `개업 전 (첫 영업일 전날) · 전체 ${total}일 운영`;
    return `${st.day}일차 · ${st.day + 1}번째 영업일 / 전체 ${total}일${st.day === total - 1 ? ' (마지막 운영일)' : ''}`;
  }

  function play() {
    if (st.playing) {
      stop();
      return;
    }
    const { max } = dayRange(st.run);
    if (st.day >= max) setDay(PRE_OPENING);
    st.playing = true;
    els.play.textContent = '❚❚ 일시정지';
    els.play.setAttribute('aria-pressed', 'true');
    const ms = SPEEDS.find((s) => s.id === st.speed).ms;
    st.timer = setInterval(() => {
      if (!els || !els.panel.isConnected) {
        stop();
        return;
      }
      if (st.day >= max) {
        stop();
        return;
      }
      setDay(st.day + 1);
    }, ms);
  }

  function render(panel) {
    stop();
    const { min, max } = dayRange(st.run);
    const slider = h('input', {
      type: 'range',
      id: 'day-slider',
      min: String(min),
      max: String(max),
      step: '1',
      value: String(st.day),
      'aria-label': '날짜 선택',
      'aria-valuetext': dayLabelText(),
    });
    slider.addEventListener('input', () => {
      stop();
      setDay(Number(slider.value));
    });
    const btn = (label, aria, fn) => h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': aria, title: aria, onclick: fn }, label);
    const playBtn = h('button', { type: 'button', class: 'btn btn-secondary btn-play', 'aria-pressed': 'false', onclick: play }, '▶ 재생');
    const speed = h(
      'select',
      { id: 'speed-select', 'aria-label': '재생 속도' },
      SPEEDS.map((s) => h('option', { value: s.id, selected: s.id === st.speed }, s.label)),
    );
    speed.addEventListener('change', () => {
      const wasPlaying = st.playing;
      stop();
      st.speed = speed.value;
      if (wasPlaying) play();
    });
    const dayLabel = h('p', { class: 'day-label num', 'aria-live': 'polite' });
    const chooser = h(
      'div',
      { class: 'chip-group', role: 'radiogroup', 'aria-label': '기록을 볼 전략' },
      st.run.conditions.map((c) =>
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': c.key === st.strategyKey ? 'true' : 'false',
            class: 'chip',
            onclick: (e) => {
              st.strategyKey = c.key;
              for (const b of chooser.querySelectorAll('.chip')) b.setAttribute('aria-checked', 'false');
              e.currentTarget.setAttribute('aria-checked', 'true');
              renderDay();
            },
          },
          strategyName(c.key, c.label),
        ),
      ),
    );
    const content = h('div', { class: 'day-content' });
    replaceChildren(
      panel,
      h(
        'div',
        { class: 'card replay-controls' },
        h('p', { class: 'note' }, '이미 끝난 시뮬레이션의 기록을 날짜별로 넘겨 봅니다. 재생해도 시뮬레이션을 다시 실행하거나 결정을 바꾸지 않습니다.'),
        chooser,
        dayLabel,
        h('div', { class: 'slider-row' }, h('span', { class: 'muted small' }, '개업 전'), slider, h('span', { class: 'muted small' }, `${max}일차`)),
        h(
          'div',
          { class: 'replay-bar' },
          btn('⏮', '처음(개업 전)으로', () => {
            stop();
            setDay(min);
          }),
          btn('◀', '이전 날짜', () => {
            stop();
            setDay(st.day - 1);
          }),
          playBtn,
          btn('▶', '다음 날짜', () => {
            stop();
            setDay(st.day + 1);
          }),
          btn('⏭', '마지막 운영일로', () => {
            stop();
            setDay(max);
          }),
          h('span', { class: 'speed-group' }, h('label', { class: 'speed-label', for: 'speed-select' }, '속도'), speed),
        ),
      ),
      content,
    );
    els = { panel, slider, play: playBtn, dayLabel, content };
    dayLabel.textContent = dayLabelText();
    renderDay();
  }

  function renderDay() {
    if (!els) return;
    const c = cond();
    const v = dayView(c, st.day);
    const dec = decisionView(c, st.day);
    replaceChildren(els.content, v.kind === 'pre-opening' ? preOpeningCard(c, v) : operatingDay(c, v), decisionPanel(c, v, dec), v.discount ? discountPanel(v.discount) : null);
  }

  function preOpeningCard(c, v) {
    return h(
      'div',
      { class: 'card day-card' },
      h('div', { class: 'day-head' }, h('h3', { class: 'card-title' }, '개업 전 · 초기 재고 0개'), strategyName(c.key, c.label)),
      h(
        'p',
        null,
        '아직 판매 기록이 없습니다. 모든 전략이 같은 개업 전 참고 판매량과 공개 정보(첫 영업일·다음 날 날씨 예보, 이미 접수된 단체 주문)만 보고 첫 영업일(0일차) 판매분을 발주합니다. ' +
          '이 발주분은 0일차 아침에 입고됩니다.',
      ),
      h('dl', { class: 'stat-list stat-list-4' }, stat('개업 전 발주 매입비', formatWon(v.finance.purchaseCost)), stat('누적 운영이익 (개업 전)', formatSignedWon(v.finance.cumulative))),
    );
  }

  function stat(label, value, cls = '') {
    return h('div', { class: `stat ${cls}` }, h('dt', null, label), h('dd', { class: 'num' }, value));
  }

  function operatingDay(c, v) {
    const env = v.environment;
    const t = v.totals;
    const flow = h(
      'ol',
      { class: 'flow', 'aria-label': '하루 처리 순서와 수량' },
      flowStep('1', '아침 입고', formatCount(t.received), `전날(${formatDay(v.day - 1)}) 발주분`),
      flowStep('2', '단체 주문 납품', formatCount(t.groupDelivered), '매장 고객보다 먼저'),
      flowStep('3', '정가 판매', formatCount(t.walkInSold), `품절 관측 ${t.stockoutProducts}개 상품`),
      flowStep('4', '마감 할인', v.discount ? formatCount(t.discountSold) : '끔', v.discount ? '당일 만료 재고만' : '이 조건은 할인하지 않음'),
      flowStep('5', '마감 폐기', formatCount(t.disposed), '보관기한이 끝난 재고'),
      flowStep('6', '다음 날 발주', v.orderPlaced ? formatCount(PRODUCTS.reduce((s, p) => s + (v.products.find((x) => x.id === p.id).orderQuantity ?? 0), 0)) : '없음', v.isLastDay ? '마지막 운영일: 발주하지 않음' : `${formatDay(v.day + 1)} 아침 입고분`),
    );
    return h(
      'div',
      { class: 'card day-card' },
      h(
        'div',
        { class: 'day-head' },
        h(
          'h3',
          { class: 'card-title' },
          `${formatDay(v.day)} · ${env.dayName}요일 · ${formatWeather(env.weather)}`,
          env.isExamPeriod ? h('span', { class: 'tag tag-exam' }, env.examPeriodName) : null,
        ),
        strategyName(c.key, c.label),
      ),
      h(
        'dl',
        { class: 'stat-list stat-list-4' },
        stat('당일 매출', formatWon(v.finance.revenue)),
        stat('당일 매입비', formatWon(v.finance.purchaseCost)),
        stat('당일 운영이익', formatSignedWon(v.finance.operatingProfit)),
        stat('누적 운영이익', formatSignedWon(v.finance.cumulative), 'stat-strong'),
      ),
      h('p', { class: 'note' }, '매입비는 발주한 날에 기록합니다. 당일 매입비는 오늘 마감 후 내일 판매분을 발주한 비용입니다(마지막 운영일은 0원).'),
      flow,
      v.groupOrdersDue.length
        ? h(
            'p',
            { class: 'group-note' },
            '오늘 납품한 단체 주문: ',
            v.groupOrdersDue.map((g) => `${g.productName} ${g.quantity}개 (납품 ${g.delivered}개, ${formatDay(g.announcedDay)} 접수)`).join(', '),
          )
        : h('p', { class: 'group-note muted' }, '오늘 납품할 단체 주문 없음'),
      details(
        '상품별 운영 기록 표 (개점 재고·입고·판매·폐기·마감 재고·실제 수요)',
        table({
          caption: `${formatDay(v.day)} 상품별 운영 기록`,
          columns: [
            { label: '상품', cell: (r) => r.name },
            { label: '개점 재고', num: true, cell: (r) => formatNumber(r.opening) },
            { label: '입고', num: true, cell: (r) => formatNumber(r.received) },
            { label: '단체 납품', num: true, cell: (r) => formatNumber(r.groupDelivered) },
            { label: '정가 판매', num: true, cell: (r) => formatNumber(r.walkInSold) },
            { label: '할인 판매', num: true, cell: (r) => (v.discount ? formatNumber(r.discountSold) : MISSING) },
            { label: '폐기', num: true, cell: (r) => formatNumber(r.disposed) },
            { label: '마감 재고', num: true, cell: (r) => stockBar(r.closing, v.products) },
            { label: '품절 관측', cell: (r) => (r.stockout ? h('span', { class: 'tag tag-warn' }, '품절') : h('span', { class: 'muted' }, '아니요')) },
            { label: '매출', num: true, cell: (r) => formatWon(r.revenue) },
            { label: '실제 매장 수요 (평가용)', num: true, cell: (r) => formatNumber(r.walkInDemand), title: '운영이 끝난 뒤 평가에만 쓰는 값입니다. 전략과 에이전트는 운영 중에 이 값을 모릅니다.' },
            { label: '미충족 (평가용)', num: true, cell: (r) => formatNumber(r.walkInUnmet) },
          ],
          rows: v.products,
        }),
        h('p', { class: 'note' }, '「평가용」 열은 시뮬레이터만 아는 실제 수요입니다. 전략과 에이전트는 판매량과 품절 여부(정가 판매 후 남은 재고가 0개였는지)만 관측합니다.'),
      ),
    );
  }

  function stockBar(value, products) {
    const max = Math.max(1, ...products.map((p) => p.closing));
    return h(
      'span',
      { class: 'inline-bar' },
      h('span', { class: 'inline-bar-track', 'aria-hidden': 'true' }, value > 0 ? h('span', { class: 'inline-bar-fill', style: `width:${Math.round((value / max) * 100)}%` }) : null),
      h('span', { class: 'num' }, formatNumber(value)),
    );
  }

  function flowStep(n, title, value, sub) {
    return h('li', { class: 'flow-step' }, h('span', { class: 'flow-n', 'aria-hidden': 'true' }, n), h('span', { class: 'flow-title' }, title), h('span', { class: 'flow-value num' }, value), h('span', { class: 'flow-sub' }, sub));
  }

  function decisionPanel(c, v, dec) {
    if (!dec) {
      return h(
        'div',
        { class: 'card decision-card' },
        h('h3', { class: 'card-title' }, '발주 결정 없음'),
        h('p', null, `${formatDay(v.day)}는 마지막 운영일입니다. 다음 날 입고될 날이 없으므로 운영 엔진 규칙에 따라 발주하지 않습니다.`),
      );
    }
    const isAgent = c.strategyKey === 'adaptiveAgent';
    const a = dec.arrival;
    const head = `${formatDay(dec.decisionDay)} ${dec.decisionDay === PRE_OPENING ? '' : '마감 후 '}발주 결정 → ${formatDay(dec.arrivalDay)} 아침 입고`;
    if (!dec.products.some((p) => p.id === st.productId)) st.productId = dec.products[0].id;
    const context = h(
      'ul',
      { class: 'context-list' },
      h('li', null, h('span', { class: 'ctx-label' }, '입고·판매일'), `${formatDay(dec.arrivalDay)} (${a.dayName}요일${a.isExamPeriod ? `, ${a.examPeriodName}` : ''})`),
      h('li', null, h('span', { class: 'ctx-label' }, '그날 날씨 예보'), a.forecastWeather ? formatWeather(a.forecastWeather) : '예보 범위 밖'),
      h(
        'li',
        null,
        h('span', { class: 'ctx-label' }, '알려진 단체 주문'),
        dec.knownGroupOrders.length ? dec.knownGroupOrders.map((g) => `${g.productName} ${g.quantity}개(${formatDay(g.dueDay)} 납품)`).join(', ') : '없음',
      ),
      h('li', null, h('span', { class: 'ctx-label' }, '이 결정의 매입비'), formatWon(dec.totalPurchaseCost)),
    );
    const overview = table({
      caption: '상품별 발주 한눈에 보기',
      columns: [
        { label: '상품', cell: (r) => r.name },
        { label: '발주 수량', num: true, cell: (r) => h('strong', null, formatCount(r.quantity)) },
        { label: '예상 수요', num: true, cell: (r) => (r.forecast === null ? MISSING : `${formatDecimal(r.forecast, 1)}개`), title: '입고일의 예상 정가 총수요(매장 + 단체 주문). 결정 당시 전략이 기록한 값입니다.' },
        { label: '입고일 판매 가능 기존 재고', num: true, cell: (r) => formatCount(r.sellableOnArrival) },
        { label: '알려진 단체 주문', num: true, cell: (r) => formatCount(r.knownGroupDemand) },
      ],
      rows: dec.products,
      rowClass: (r) => (r.id === st.productId ? 'row-selected' : null),
    });
    const detailHolder = h('div', { class: 'decision-detail-holder' });
    const productChooser = h(
      'div',
      { class: 'chip-group', role: 'radiogroup', 'aria-label': '자세히 볼 상품' },
      dec.products.map((p) =>
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            class: 'chip',
            'aria-checked': p.id === st.productId ? 'true' : 'false',
            onclick: (e) => {
              st.productId = p.id;
              for (const b of productChooser.querySelectorAll('.chip')) b.setAttribute('aria-checked', 'false');
              e.currentTarget.setAttribute('aria-checked', 'true');
              for (const tr of overview.querySelectorAll('tbody tr')) tr.classList.toggle('row-selected', tr.dataset.productId === p.id);
              replaceChildren(detailHolder, decisionItem(dec.products.find((x) => x.id === p.id), isAgent));
            },
          },
          `${p.name} ${formatCount(p.quantity)}`,
        ),
      ),
    );
    overview.querySelectorAll('tbody tr').forEach((tr, i) => {
      tr.dataset.productId = dec.products[i].id;
    });
    replaceChildren(detailHolder, decisionItem(dec.products.find((p) => p.id === st.productId), isAgent));
    const learned =
      isAgent && dec.learnedRecords && dec.learnedRecords.length
        ? details(
            `이번 결정 전에 새로 학습한 판매 기록 (${dec.learnedRecords.map((r) => formatDay(r.day)).join(', ')})`,
            table({
              caption: '새로 학습한 판매 기록',
              columns: [
                { label: '상품', cell: (r) => r.name },
                { label: '관측 판매량', num: true, cell: (r) => formatNumber(r.sold) },
                { label: '학습에 쓴 수요', num: true, cell: (r) => formatDecimal(r.learnedDemand, 1) },
                { label: '처리', cell: (r) => STATUS_LABEL[r.status] ?? r.status },
              ],
              rows: dec.learnedRecords.flatMap((rec) => dec.products.map((p) => ({ name: `${p.name} (${formatDay(rec.day)})`, ...rec.outcome[p.id] }))),
            }),
          )
        : null;
    return h(
      'div',
      { class: 'card decision-card' },
      h('div', { class: 'day-head' }, h('h3', { class: 'card-title' }, head), strategyName(c.key, c.label)),
      h('p', { class: 'note' }, '결정 당시 운영 엔진이 넘긴 공개 정보와 전략이 남긴 기록입니다. 실제 수요는 결정 당시 알 수 없었습니다.'),
      context,
      overview,
      h('p', { class: 'chooser-label', id: 'decision-product-label' }, '상품을 골라 결정 근거 보기'),
      productChooser,
      detailHolder,
      learned,
    );
  }

  function decisionItem(p, isAgent) {
    const a = p.agent;
    const key = [
      ['예상 수요 (입고일 정가 총수요)', p.forecast === null ? MISSING : `${formatDecimal(p.forecast, 1)}개`],
      ['입고일 판매 가능 기존 재고', `${formatCount(p.sellableOnArrival)}${p.expiringOnArrival ? ` (그날 만료 ${p.expiringOnArrival}개)` : ''}`],
      ['알려진 단체 주문 (입고일 납품)', formatCount(p.knownGroupDemand)],
    ];
    const more = [
      ['결정 시점 보유 재고', formatCount(p.stockAtDecision)],
      ['새 묶음 판매 가능 기간', `${formatDay(p.newLotExpiryDay - p.shelfLifeDays + 1)} ~ ${formatDay(p.newLotExpiryDay)} (보관 ${p.shelfLifeDays}일)`],
    ];
    if (isAgent && a) {
      more.push(['예상 매장 수요 (평균 ± 표준편차)', `${formatDecimal(a.forecastWalkIn, 1)} ± ${formatDecimal(a.forecastSd, 1)}개`]);
      if (a.multipliers) {
        more.push(['예측 구성 (학습한 배율)', `기본 ${formatDecimal(a.multipliers.base, 1)} × 요일 ${formatDecimal(a.multipliers.dayOfWeek, 2)} × 날씨 ${formatDecimal(a.multipliers.weather, 2)} × 시험 ${formatDecimal(a.multipliers.exam, 2)}`]);
      }
      more.push(['검토한 후보 발주량', `0 ~ ${formatNumber(a.candidateMax)}개`]);
      more.push(['선택 수량의 발주 평가 점수', formatWon(a.expectedProfit)]);
      more.push(['기대 판매 (입고일 / 이후)', `${formatDecimal(a.expectedSoldOnArrival, 1)} / ${formatDecimal(a.expectedSoldLater, 1)}개`]);
      more.push(['기대 폐기 / 기대 종료 재고', `${formatDecimal(a.expectedWaste, 1)} / ${formatDecimal(a.expectedEndingStock, 1)}개`]);
      more.push(['지금까지 학습 일수', `수요 관측 ${a.learning.observed}일 · 품절(보정 ${a.learning.corrected}일, 전체 ${a.learning.censored}일) · 매장 판매 0개·품절로 제외 ${a.learning.noStock}일`]);
    }
    return h(
      'article',
      { class: 'decision-item', 'aria-label': `${p.name} 발주 결정` },
      h('div', { class: 'decision-qty' }, h('span', { class: 'decision-product' }, p.name), h('span', { class: 'decision-qty-label' }, '발주 결정'), h('span', { class: 'qty num' }, formatCount(p.quantity))),
      h('dl', { class: 'kv kv-key' }, key.map(([k, val]) => h('div', null, h('dt', null, k), h('dd', { class: 'num' }, val)))),
      h('p', { class: 'reason' }, h('span', { class: 'reason-label' }, '기록된 발주 이유 (원문)'), p.reason),
      details(
        '계산 근거 자세히 보기',
        h('dl', { class: 'kv' }, more.map(([k, val]) => h('div', null, h('dt', null, k), h('dd', { class: 'num' }, val)))),
        isAgent && a
          ? h(
              'p',
              { class: 'note' },
              '발주 평가 점수 J(q) = 판매가 × 입고일 기대 판매량 + 매입가 × 이후 기대 판매량 − 매입가 × 발주량. 입고일 뒤에 팔릴 수량은 그때 새로 사야 할 수량을 대신하므로 ' +
                '미래 판매가가 아니라 매입가로 가치를 매기는 근사입니다. 이번 결정 하나를 비교하기 위한 점수이며 실제 운영이익이나 남은 기간 전체의 이익이 아닙니다. ' +
                '점수가 같으면 더 적은 수량을 고릅니다.',
            )
          : null,
      ),
    );
  }

  function discountPanel(d) {
    const anyExpiring = d.products.some((p) => p.expiring > 0);
    const rateText = (r) => (r.expiring === 0 ? '대상 없음' : r.rate === 0 ? '할인 안 함 (0%)' : `${r.rate}%`);
    return h(
      'div',
      { class: 'card discount-card' },
      h('h3', { class: 'card-title' }, `${formatDay(d.day)} 마감 할인 결정 (정가 판매 후, 폐기 전)`),
      h('p', { class: 'note' }, '에이전트는 오늘 만료될 재고와 공개된 할인 고객 가정만 보고, 기대 할인 매출이 가장 큰 할인율을 고릅니다. 실제 할인 판매량은 결정 뒤에 정해집니다.'),
      anyExpiring ? null : h('p', { class: 'empty-note' }, '오늘 만료 예정 재고가 없어 할인 결정 대상이 없습니다.'),
      table({
        caption: '상품별 마감 할인',
        columns: [
          { label: '상품', cell: (r) => r.name },
          { label: '만료 예정 재고', num: true, cell: (r) => formatCount(r.expiring) },
          { label: '선택 할인율', num: true, cell: (r) => rateText(r) },
          { label: '할인 적용 가격', num: true, cell: (r) => (r.price === null ? MISSING : formatWon(r.price)) },
          { label: '할인 판매량', num: true, cell: (r) => formatCount(r.sold) },
          { label: '할인 매출', num: true, cell: (r) => formatWon(r.revenue) },
          { label: '폐기량', num: true, cell: (r) => formatCount(r.disposedAfter) },
        ],
        rows: d.products,
      }),
      d.products
        .filter((p) => p.expiring > 0)
        .map((p) =>
          details(
            `${p.name}: 후보 할인율별 기대 판매·매출과 결정 이유 (${rateText(p)})`,
            p.candidates
              ? table({
                  caption: `${p.name} 할인율 후보 평가 (결정 시점 기대값)`,
                  columns: [
                    { label: '할인율', cell: (r) => `${r.rate}%${r.rate === p.rate ? ' (선택)' : ''}` },
                    { label: '가격', num: true, cell: (r) => (r.price === null ? '정가(할인 없음)' : formatWon(r.price)) },
                    { label: '기대 할인 고객', num: true, cell: (r) => formatDecimal(r.demandMean, 2) },
                    { label: '기대 판매량', num: true, cell: (r) => formatDecimal(r.expectedSold, 2) },
                    { label: '기대 매출', num: true, cell: (r) => formatWon(r.expectedRevenue) },
                  ],
                  rows: p.candidates,
                  rowClass: (r) => (r.rate === p.rate ? 'row-selected' : null),
                })
              : null,
            h('p', { class: 'reason' }, h('span', { class: 'reason-label' }, '기록된 할인 이유 (원문)'), p.reason),
          ),
        ),
    );
  }

  return {
    setRun,
    render,
    stop,
    getPreferences: () => ({ strategyKey: st.strategyKey, productId: st.productId, speed: st.speed }),
  };
}
