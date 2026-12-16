/**
 * 화면 공통 구성 요소 (브라우저 전용)
 */
import { h, replaceChildren, svgFromSpec } from '../dom.js';
import { styleOf } from '../charts.js';
import { MISSING } from '../format.js';

/** 전략 색 견본 + 이름 (색만으로 구분하지 않도록 항상 이름과 선 모양을 함께) */
export function swatch(seriesKey, { line = false } = {}) {
  const st = styleOf(seriesKey);
  if (line) {
    const svg = svgFromSpec({
      tag: 'svg',
      attrs: { viewBox: '0 0 28 10', width: 28, height: 10, 'aria-hidden': 'true', class: 'swatch-line' },
      children: [{ tag: 'line', attrs: { x1: 1, x2: 27, y1: 5, y2: 5, class: `line ${st.cls}`, ...(st.dash ? { 'stroke-dasharray': st.dash } : {}) } }],
    });
    return svg;
  }
  return h('span', { class: `swatch ${st.cls}`, 'aria-hidden': 'true' });
}

export function strategyName(seriesKey, label) {
  return h('span', { class: 'strategy-name' }, swatch(seriesKey), h('span', null, label));
}

/** 범례 */
export function legend(items, { line = false } = {}) {
  return h(
    'ul',
    { class: 'legend', 'aria-label': '범례' },
    items.map((it) => h('li', null, it.marker ? h('span', { class: `legend-marker ${it.marker}`, 'aria-hidden': 'true' }) : swatch(it.key, { line }), h('span', null, it.label))),
  );
}

/* ── 크기 변화 감시: 차트 다시 그리기, 표 가로 스크롤 안내 ── */
const resizeHandlers = new WeakMap();
const resizeObserver =
  typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (!entry.target.isConnected) {
            resizeObserver.unobserve(entry.target); // 화면에서 사라진 요소는 더 감시하지 않는다
            continue;
          }
          const fn = resizeHandlers.get(entry.target);
          if (fn) fn(entry.contentRect.width);
        }
      })
    : null;

/** 요소가 문서에 붙은 뒤에만 감시를 시작한다(화면 밖에서 미리 그려 보는 요소는 감시하지 않음) */
function watchSize(el, fn) {
  if (!resizeObserver) return;
  resizeHandlers.set(el, fn);
  const begin = () => {
    if (el.isConnected) resizeObserver.observe(el);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(begin);
  else setTimeout(begin, 0);
}

/** 차트 기본 폭(화면에 붙기 전 또는 크기를 알 수 없을 때) */
const DEFAULT_CHART_WIDTH = 640;
/** 차트 최소 배치 폭. 320px 화면의 카드 안 차트 영역(약 220px)보다 작게 두어, SVG를 축소하지 않고 실제 폭으로 그린다. */
const MIN_CHART_WIDTH = 200;

/**
 * 차트 카드.
 * build(width)를 주면 실제 표시 폭에 맞춰 차트를 다시 계산한다(글자가 화면 폭에 따라 줄어들지 않도록).
 * spec을 주면 고정 차트를 그린다.
 */
export function chartCard({ title, subtitle, spec, build, legendItems, legendLine = false, note, className = '', maxWidth = 1000 }) {
  const wrap = h('div', { class: 'chart-wrap' });
  if (build) {
    let lastWidth = 0;
    const draw = (width) => {
      const w = Math.max(MIN_CHART_WIDTH, Math.min(maxWidth, Math.floor(width)));
      if (Math.abs(w - lastWidth) < 6) return;
      lastWidth = w;
      replaceChildren(wrap, svgFromSpec(build(w)));
    };
    draw(Math.min(DEFAULT_CHART_WIDTH, maxWidth));
    watchSize(wrap, (width) => {
      if (width > 0) draw(width);
    });
  } else {
    wrap.append(svgFromSpec(spec));
  }
  return h(
    'figure',
    { class: `card chart-card ${className}` },
    h('figcaption', null, h('h4', null, title), subtitle ? h('p', { class: 'card-sub' }, subtitle) : null),
    legendItems ? legend(legendItems, { line: legendLine }) : null,
    wrap,
    note ? h('p', { class: 'note' }, note) : null,
  );
}

/** KPI 카드. tone: '' | 'kpi-primary'. judge: 'better' | 'worse' | 'same' | null (비교 문구 색) */
export function kpiCard({ label, value, detail, tone = '', hint, judge = null, sub }) {
  return h(
    'div',
    { class: `kpi ${tone}` },
    h('p', { class: 'kpi-label' }, label),
    h('p', { class: 'kpi-value num' }, value),
    sub ? h('p', { class: 'kpi-sub num' }, sub) : null,
    detail ? h('p', { class: `kpi-detail${judge ? ` judge-${judge}` : ''}` }, detail) : null,
    hint ? h('p', { class: 'kpi-hint' }, hint) : null,
  );
}

/**
 * 표. columns: { label, cell: (row) => string | Node, num?: boolean, className? }
 * 표는 가로 스크롤 영역 안에 둔다(모바일에서 화면 전체가 아닌 표 영역만 가로로 움직임).
 * 표가 영역보다 넓을 때만 "옆으로 밀어 보기" 안내가 나타난다. 첫 열(행 머리글)은 가로로 밀어도 고정된다.
 */
export function table({ columns, rows, caption, className = '', rowClass, stickyFirst = true, cellLabels = false }) {
  const hint = h('p', { class: 'scroll-hint', hidden: true }, '표가 화면보다 넓습니다. 표를 옆으로 밀어 나머지 열을 보세요.');
  const scroller = h(
    'div',
    { class: `table-scroll ${className}`, tabindex: '0', role: 'region', 'aria-label': caption ?? '표' },
    h(
      'table',
      { class: `data-table${stickyFirst ? ' sticky-first' : ''}` },
      caption ? h('caption', null, caption) : null,
      h('thead', null, h('tr', null, columns.map((c) => h('th', { scope: 'col', class: c.num ? 'num' : null, title: c.title ?? null }, c.label)))),
      h(
        'tbody',
        null,
        rows.map((r, i) =>
          h(
            'tr',
            { class: rowClass ? rowClass(r, i) : null },
            columns.map((c, j) => {
              const v = c.cell(r, i);
              const content = v === null || v === undefined || v === '' ? MISSING : v;
              return j === 0 && c.rowHeader !== false ? h('th', { scope: 'row', class: c.num ? 'num' : null }, content) : h('td', { class: c.num ? 'num' : c.className ?? null, 'data-label': cellLabels ? c.label : null }, content);
            }),
          ),
        ),
      ),
    ),
  );
  watchSize(scroller, () => {
    hint.hidden = !(scroller.scrollWidth > scroller.clientWidth + 2);
  });
  return h('div', { class: 'table-wrap' }, hint, scroller);
}

/**
 * 막대 표: 행마다 여러 지표를 값 + 막대로 보여 준다(layoutBarTable의 배치 결과 사용).
 * @param {{ caption: string, layout: object, metrics: { title: string, sub?: string }[], rowHeader: (row) => Node|string,
 *   barKey: (row) => string, rowClass?: (row) => string|null, groupLabel?: (row, index) => string|null }} o
 */
export function barTable({ caption, layout, metrics, rowHeader, barKey, rowClass, groupLabel, firstHeader = '전략' }) {
  const body = [];
  layout.rows.forEach((r, i) => {
    const g = groupLabel ? groupLabel(r.row, i) : null;
    if (g) body.push(h('tr', { class: 'bt-group' }, h('th', { scope: 'rowgroup', colspan: String(metrics.length + 1) }, g)));
    body.push(
      h(
        'tr',
        { class: rowClass ? rowClass(r.row) : null },
        h('th', { scope: 'row' }, rowHeader(r.row)),
        r.cells.map((c, j) =>
          h(
            'td',
            { class: 'bt-cell' },
            h(
              'div',
              { class: 'bt' },
              h('span', { class: 'bt-cell-label', 'aria-hidden': 'true' }, metrics[j].title),
              h('span', { class: `bt-value num${c.missing ? ' muted' : ''}` }, c.valueLabel),
              h(
                'span',
                { class: 'bt-track', 'aria-hidden': 'true' },
                h('span', { class: 'bt-axis', style: `left:${layout.metrics[j].zeroPos}%` }),
                c.width > 0 ? h('span', { class: `bt-bar ${styleOf(barKey(r.row)).cls}${c.negative ? ' is-negative' : ''}`, style: `left:${c.start}%;width:${c.width}%` }) : null,
              ),
            ),
          ),
        ),
      ),
    );
  });
  return h(
    'div',
    { class: 'table-scroll bar-table-scroll', role: 'region', 'aria-label': caption, tabindex: '0' },
    h(
      'table',
      { class: 'bar-table' },
      h('caption', { class: 'visually-hidden' }, caption),
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, firstHeader), metrics.map((m) => h('th', { scope: 'col' }, h('span', { class: 'bt-title' }, m.title), m.sub ? h('span', { class: 'bt-sub' }, m.sub) : null)))),
      h('tbody', null, body),
    ),
  );
}

/** 판정 배지 */
export function statusBadge(status) {
  const map = { PASS: ['통과 PASS', 'badge-pass'], FAIL: ['미달 FAIL', 'badge-fail'], NOT_EVALUABLE: ['판단 불가', 'badge-warn'] };
  const [text, cls] = map[status] ?? [String(status), 'badge-warn'];
  return h('span', { class: `badge ${cls}` }, text);
}

/** 접이식 설명 */
export function details(summary, ...children) {
  return h('details', { class: 'details' }, h('summary', null, summary), h('div', { class: 'details-body' }, children));
}

export function section(title, intro, ...children) {
  return h('section', { class: 'block' }, h('h3', { class: 'block-title' }, title), intro ? h('p', { class: 'block-intro' }, intro) : null, children);
}

export function callout(tone, ...children) {
  return h('div', { class: `callout callout-${tone}`, role: tone === 'error' ? 'alert' : null }, children);
}

/** 용어 설명 목록 */
export function glossary(items, { className = '' } = {}) {
  return h('dl', { class: `glossary ${className}` }, items.map(([term, desc]) => h('div', null, h('dt', null, term), h('dd', null, desc))));
}

/** 처음 보는 사용자를 위한 기본 용어 (실제 구현과 일치하도록 짧게) */
export const BASIC_TERMS = Object.freeze([
  ['시나리오', '날씨, 고객 수요, 단체 주문 등이 정해진 하나의 가상 운영 환경입니다. 같은 시나리오에서는 모든 전략이 똑같은 날씨와 손님을 만납니다.'],
  ['품절 보정', '품절된 날에는 실제 수요가 판매량보다 많았을 수 있으므로, 그날 판매량을 수요의 하한으로 보고 수요 추정을 올려 학습하는 방식입니다.'],
  ['MAE', '예측 수량과 실제 수요가 평균적으로 몇 개 차이 나는지를 나타내는 지표입니다(작을수록 정확).'],
  ['선정 파라미터', '별도의 사전 실험(선정용 시나리오)으로 정하고 최종 평가 전에 확정한 설정값입니다. 이 화면에서는 바꿀 수 없습니다.'],
]);
