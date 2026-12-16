/**
 * 차트 배치 계산 (DOM 비의존, 순수 함수) — 외부 차트 라이브러리를 쓰지 않는다.
 *
 * SVG 차트 함수는 SVG 요소 명세({ tag, attrs, text?, children? })를 돌려준다. 실제 DOM 요소는 dom.js의 svgFromSpec이 만든다.
 * 색은 CSS 클래스(전략별 s-<키>)로 지정해 모든 화면에서 같은 색을 쓰고, 선 모양(점선 패턴)도 함께 달리해
 * 색만으로 전략을 구분하지 않게 한다. 범례와 값 라벨은 항상 글자로 함께 표시한다.
 *
 * 화면 폭 대응: 차트는 실제로 그려질 폭(px)을 width로 받아 viewBox를 그 폭에 맞춘다(1:1). 그래서 모바일에서도
 * 글자가 줄어들지 않는다. 폭이 좁으면 눈금 수를 줄이고(라벨이 겹치지 않게), 구간 그래프는 라벨을 막대 위에 둔다.
 */

/** 전략·조건별 표시 스타일 (CSS 클래스와 선 패턴) */
export const SERIES_STYLES = Object.freeze({
  fixedOrder: Object.freeze({ cls: 's-fixedOrder', dash: '7 4', marker: 'square' }),
  targetStock: Object.freeze({ cls: 's-targetStock', dash: '2 4', marker: 'diamond' }),
  movingAverage: Object.freeze({ cls: 's-movingAverage', dash: '10 4 2 4', marker: 'triangle' }),
  adaptiveAgent: Object.freeze({ cls: 's-adaptiveAgent', dash: null, marker: 'circle' }),
  adaptiveAgentDiscount: Object.freeze({ cls: 's-adaptiveAgentDiscount', dash: '12 3', marker: 'circle' }),
  adaptiveAgentNoCorrection: Object.freeze({ cls: 's-adaptiveAgentNoCorrection', dash: '4 2', marker: 'circle' }),
  forecast: Object.freeze({ cls: 's-forecast', dash: null, marker: 'circle' }),
  actual: Object.freeze({ cls: 's-actual', dash: '5 3', marker: 'square' }),
  sold: Object.freeze({ cls: 's-sold', dash: '1 3', marker: 'triangle' }),
});

export function styleOf(key) {
  return SERIES_STYLES[key] ?? Object.freeze({ cls: 's-other', dash: null, marker: 'circle' });
}

const round = (v) => Math.round(v * 100) / 100;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** 차트 글자 크기(px). CSS(.chart .tick, .bar-label 등)와 같게 둔다. 라벨 겹침 계산에 쓴다. */
export const CHART_FONT = Object.freeze({ tick: 12, label: 13 });

/**
 * 글자 폭 추정(px). 한글·한자는 글자 크기만큼, 숫자·영문은 0.6배, 공백·쉼표·마침표는 0.3배로 넉넉하게 잡는다.
 * 실제 글꼴보다 조금 크게 잡아 겹침을 피하는 쪽으로 오차가 나게 한다.
 */
export function estimateTextWidth(text, fontSize = CHART_FONT.tick) {
  let w = 0;
  for (const ch of String(text)) {
    if (/[ᄀ-ᇿ㄰-㆏가-힯一-鿿]/.test(ch)) w += fontSize;
    else if (/[\s,.·:]/.test(ch)) w += fontSize * 0.32;
    else w += fontSize * 0.62;
  }
  return w;
}

/** 보기 좋은 눈금 (1, 2, 2.5, 5 × 10^k) */
export function niceTicks(min, max, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    const pad = Math.abs(min) * 0.1;
    return niceTicks(min - pad, max + pad, count);
  }
  const span = max - min;
  const raw = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = start, i = 0; v <= end + step * 1e-9 && i < 50; v += step, i++) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
  return ticks;
}

/**
 * 가로축(날짜) 눈금: 라벨이 겹치지 않도록 고른다.
 * - 첫 값(min)과 마지막 값(max)은 항상 넣는다. 첫 라벨은 왼쪽 정렬, 마지막 라벨은 오른쪽 정렬, 나머지는 가운데 정렬.
 * - 그 사이에는 1·2·5·7·10·14·15·20·30… 간격의 배수 중 라벨이 앞뒤 라벨과 겹치지 않는 값만 넣는다.
 *   예: 개업 전(−1)부터 59일까지 → "개업 전", 10, 20, …, 50, 59 (0은 개업 전과 겹치므로 빠짐)
 * @param {{ min: number, max: number, plotWidth: number, label: (x: number) => string, fontSize?: number, gap?: number }} o
 * @returns {{ value: number, label: string, anchor: 'start' | 'middle' | 'end', left: number, right: number }[]}
 *   left/right: 그림 영역 왼쪽 끝 기준 라벨이 차지하는 가로 범위(px)
 */
export function axisTicks({ min, max, plotWidth, label, fontSize = CHART_FONT.tick, gap = 8 }) {
  if (!isNum(min) || !isNum(max)) return [];
  const pos = (v) => (max === min ? plotWidth / 2 : ((v - min) / (max - min)) * plotWidth);
  const make = (v, anchor) => {
    const text = label(v);
    const w = estimateTextWidth(text, fontSize);
    const x = pos(v);
    const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    return { value: v, label: text, anchor, left, right: left + w };
  };
  if (max === min) return [make(min, 'middle')];
  const first = make(min, 'start');
  const last = make(max, 'end');
  if (first.right + gap > last.left) return [last]; // 그림 영역이 매우 좁을 때: 마지막 값만
  const pxPerUnit = plotWidth / (max - min);
  // 라벨 사이가 충분히 떨어지도록(최소 minSpacing px) 1·2·5·10·15·20·30… 중 가장 작은 간격을 고른다.
  // 그 간격의 첫 배수가 첫 라벨과 겹치면 더 큰 간격을 쓴다(예: "개업 전" 바로 뒤의 0은 넣지 않는다).
  const minSpacing = estimateTextWidth(label(Math.round((min + max) / 2)), fontSize) + 40;
  for (const step of [1, 2, 5, 10, 15, 20, 30, 50, 100, 200]) {
    if (step * pxPerUnit < minSpacing) continue;
    const out = [first];
    let ok = true;
    for (let v = Math.ceil((min + 1e-9) / step) * step; v < max; v += step) {
      if (v <= min) continue;
      const t = make(v, 'middle');
      if (t.right + gap > last.left) break; // 마지막 라벨과 겹치는 배수는 넣지 않는다
      if (t.left < out[out.length - 1].right + gap) {
        if (out.length === 1 && v === Math.ceil((min + 1e-9) / step) * step) continue; // 첫 라벨 바로 뒤의 첫 배수만 건너뛴다
        ok = false;
        break;
      }
      out.push(t);
    }
    if (ok) return [...out, last];
  }
  return [first, last];
}

/**
 * 가로 막대 그래프 (SVG)
 * - 값이 정확히 0이면 막대를 그리지 않고 값 라벨("0" 등)만 둔다. 0이 아닌 값은 아무리 작아도 최소 1px 막대를 그린다
 *   (아주 작은 양수와 0을 구분).
 * - null·NaN 등 계산할 수 없는 값은 막대 없이 valueLabel(보통 '–')만 표시한다.
 * - domain을 주면 그 범위로 막대 길이를 정한다(예: 비율 0~1). 주지 않으면 0과 값들의 최솟값~최댓값.
 * @param {{ items: { key: string, label: string, value: number | null, valueLabel: string }[], ariaLabel: string,
 *   width?: number, labelWidth?: number, valueWidth?: number, rowHeight?: number, domain?: [number, number] }} options
 */
export function layoutBarChart({ items, ariaLabel, width = 560, labelWidth = 150, valueWidth = 96, rowHeight = 30, domain = null }) {
  const values = items.map((i) => i.value).filter(isNum);
  const lo = domain ? Math.min(domain[0], 0, ...values) : Math.min(0, ...values);
  const hi = domain ? Math.max(domain[1], 0, ...values) : Math.max(0, ...values);
  const span = hi - lo || 1;
  const plotLeft = labelWidth;
  const plotWidth = Math.max(10, width - labelWidth - valueWidth);
  const x = (v) => plotLeft + ((v - lo) / span) * plotWidth;
  const height = items.length * rowHeight + 8;
  const children = [];
  // 0 기준선
  children.push({ tag: 'line', attrs: { x1: round(x(0)), x2: round(x(0)), y1: 2, y2: height - 4, class: 'axis-zero' } });
  items.forEach((item, i) => {
    const y = 4 + i * rowHeight;
    const st = styleOf(item.key);
    children.push({ tag: 'text', attrs: { x: plotLeft - 8, y: y + rowHeight / 2, class: 'bar-label', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, text: item.label });
    if (isNum(item.value)) {
      const x0 = x(Math.min(0, item.value));
      const x1 = x(Math.max(0, item.value));
      if (item.value !== 0) {
        children.push({
          tag: 'rect',
          attrs: { x: round(item.value < 0 ? Math.min(x0, x1 - 1) : x0), y: y + 6, width: round(Math.max(1, x1 - x0)), height: rowHeight - 12, rx: 2, class: `bar ${st.cls}` },
        });
      }
      children.push({
        tag: 'text',
        attrs: { x: round(x1 + 6), y: y + rowHeight / 2, class: 'bar-value', 'dominant-baseline': 'middle' },
        text: item.valueLabel,
      });
    } else {
      children.push({ tag: 'text', attrs: { x: plotLeft + 4, y: y + rowHeight / 2, class: 'bar-value muted', 'dominant-baseline': 'middle' }, text: item.valueLabel });
    }
  });
  return { tag: 'svg', attrs: { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': ariaLabel, class: 'chart chart-bar' }, children };
}

/**
 * 막대 표 (HTML용 배치 계산): 행 = 전략, 열 = 지표. 각 칸에 값 글자와 막대 위치(%)를 준다.
 * 지표마다 막대 기준 범위를 하나로 정해 같은 열의 모든 행에 같게 쓴다.
 *   domain: [lo, hi] 고정 범위(예: 충족률 [0, 1]) | 'nice' (0 ~ 최댓값을 보기 좋게 올림) | 'auto' (0과 최솟값~최댓값)
 * 값이 정확히 0이면 막대 너비 0(zero: true), 0이 아닌 값은 최소 0.6% 너비로 그려 0과 구분한다. null 등은 missing: true.
 * @param {{ rows: object[], metrics: { key: string, field: string, format: (v: number) => string, domain?: [number, number] | 'nice' | 'auto' }[] }} o
 */
export function layoutBarTable({ rows, metrics }) {
  const MIN_VISIBLE = 0.6;
  const cols = metrics.map((m) => {
    const values = rows.map((r) => r[m.field]).filter(isNum);
    let lo;
    let hi;
    if (Array.isArray(m.domain)) {
      lo = Math.min(m.domain[0], ...values);
      hi = Math.max(m.domain[1], ...values);
    } else if (m.domain === 'nice') {
      const t = niceTicks(0, Math.max(0, ...values), 4);
      lo = Math.min(0, ...values);
      hi = t[t.length - 1];
    } else {
      lo = Math.min(0, ...values);
      hi = Math.max(0, ...values);
    }
    if (hi === lo) hi = lo + 1;
    return { ...m, lo, hi, zeroPos: ((0 - lo) / (hi - lo)) * 100 };
  });
  return Object.freeze({
    metrics: Object.freeze(cols.map((c) => Object.freeze({ key: c.key, lo: c.lo, hi: c.hi, zeroPos: round(c.zeroPos) }))),
    rows: Object.freeze(
      rows.map((r) =>
        Object.freeze({
          row: r,
          cells: Object.freeze(
            cols.map((c) => {
              const v = r[c.field];
              if (!isNum(v)) return Object.freeze({ value: null, valueLabel: c.format(v), missing: true, zero: false, negative: false, start: round(c.zeroPos), width: 0 });
              const span = c.hi - c.lo;
              const a = ((Math.min(0, v) - c.lo) / span) * 100;
              const b = ((Math.max(0, v) - c.lo) / span) * 100;
              let width = b - a;
              let start = a;
              if (v !== 0 && width < MIN_VISIBLE) {
                width = MIN_VISIBLE;
                if (v < 0) start = b - MIN_VISIBLE;
              }
              return Object.freeze({ value: v, valueLabel: c.format(v), missing: false, zero: v === 0, negative: v < 0, start: round(v === 0 ? c.zeroPos : start), width: v === 0 ? 0 : round(width) });
            }),
          ),
        }),
      ),
    ),
  });
}

/**
 * 꺾은선 그래프
 * @param {{
 *   series: { key: string, label: string, points: { x: number, y: number | null }[] }[],
 *   ariaLabel: string, xLabel?: (x: number) => string, yLabel?: (y: number) => string,
 *   xTicks?: number[], markers?: { x: number, label: string }[], highlightX?: number | null,
 *   width?: number, height?: number, yMinZero?: boolean,
 * }} options
 */
export function layoutLineChart({ series, ariaLabel, xLabel = String, yLabel = String, xTicks, markers = [], highlightX = null, width = 640, height = 260, yMinZero = false }) {
  const xs = series.flatMap((s) => s.points.map((p) => p.x));
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).filter(isNum);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  let yMin = ys.length ? Math.min(...ys) : 0;
  let yMax = ys.length ? Math.max(...ys) : 1;
  if (yMinZero) yMin = Math.min(0, yMin);
  const ticks = niceTicks(yMin, yMax, height < 230 ? 4 : 5);
  yMin = ticks[0];
  yMax = ticks[ticks.length - 1];
  const yLabelWidth = Math.max(...ticks.map((t) => estimateTextWidth(yLabel(t), CHART_FONT.tick)));
  const m = { left: Math.ceil(Math.max(36, yLabelWidth + 12)), right: 12, top: 14, bottom: 30 };
  const pw = width - m.left - m.right;
  const ph = height - m.top - m.bottom;
  const X = (v) => m.left + (xMax === xMin ? pw / 2 : ((v - xMin) / (xMax - xMin)) * pw);
  const Y = (v) => m.top + ph - (yMax === yMin ? ph / 2 : ((v - yMin) / (yMax - yMin)) * ph);
  const children = [];
  for (const t of ticks) {
    children.push({ tag: 'line', attrs: { x1: m.left, x2: width - m.right, y1: round(Y(t)), y2: round(Y(t)), class: t === 0 ? 'axis-zero' : 'grid' } });
    children.push({ tag: 'text', attrs: { x: m.left - 6, y: round(Y(t)), class: 'tick', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, text: yLabel(t) });
  }
  const xt = xTicks
    ? xTicks.map((v) => ({ value: v, label: xLabel(v), anchor: 'middle' }))
    : axisTicks({ min: xMin, max: xMax, plotWidth: pw, label: xLabel });
  for (const t of xt) {
    children.push({ tag: 'line', attrs: { x1: round(X(t.value)), x2: round(X(t.value)), y1: m.top + ph, y2: m.top + ph + 4, class: 'axis' } });
    children.push({ tag: 'text', attrs: { x: round(X(t.value)), y: height - 9, class: 'tick', 'text-anchor': t.anchor }, text: t.label });
  }
  children.push({ tag: 'line', attrs: { x1: m.left, x2: width - m.right, y1: m.top + ph, y2: m.top + ph, class: 'axis' } });
  for (const mk of markers) {
    children.push({ tag: 'line', attrs: { x1: round(X(mk.x)), x2: round(X(mk.x)), y1: m.top + ph - 7, y2: m.top + ph, class: 'marker-tick' } });
  }
  if (highlightX !== null && highlightX !== undefined && highlightX >= xMin && highlightX <= xMax) {
    children.push({ tag: 'line', attrs: { x1: round(X(highlightX)), x2: round(X(highlightX)), y1: m.top, y2: m.top + ph, class: 'highlight' } });
  }
  for (const s of series) {
    const st = styleOf(s.key);
    // null 값이 있으면 선을 끊는다
    const segments = [];
    let cur = [];
    for (const p of s.points) {
      if (isNum(p.y)) cur.push(`${round(X(p.x))},${round(Y(p.y))}`);
      else if (cur.length) {
        segments.push(cur);
        cur = [];
      }
    }
    if (cur.length) segments.push(cur);
    for (const seg of segments) {
      const attrs = { points: seg.join(' '), class: `line ${st.cls}`, fill: 'none' };
      if (st.dash) attrs['stroke-dasharray'] = st.dash;
      children.push({ tag: 'polyline', attrs });
    }
  }
  return { tag: 'svg', attrs: { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': ariaLabel, class: 'chart chart-line' }, children };
}

/**
 * 구간 그래프 (평균 차이와 95% 부트스트랩 구간)
 * 폭이 compactBelow보다 좁으면 라벨과 값을 구간 막대 위에 두고 구간 막대는 전체 폭을 쓴다(모바일).
 * 이때 라벨과 값이 한 줄에 들어가지 않는 행(글자 폭 추정)만 라벨 한 줄, 값 한 줄로 나눈다. 글자 크기는 줄이지 않는다.
 * @param {{ rows: { key: string, label: string, estimate: number, lower: number, upper: number, valueLabel: string }[], ariaLabel: string }} options
 */
export function layoutIntervalChart({ rows, ariaLabel, width = 640, labelWidth = 210, valueWidth = 150, rowHeight = 34, tickLabel = String, compactBelow = 560 }) {
  const compact = width < compactBelow;
  const LABEL_FONT = 13; // .chart .bar-label, .bar-value 글자 크기 (css/style.css)
  const EDGE = 2;
  const LINE_GAP = 12;
  // 모바일: 행마다 라벨과 값이 한 줄에 들어가는지 (들어가지 않으면 두 줄)
  const twoLine = rows.map(
    (r) => compact && estimateTextWidth(r.label, LABEL_FONT) + LINE_GAP + estimateTextWidth(r.valueLabel, LABEL_FONT) > width - 2 * EDGE,
  );
  const vals = rows.flatMap((r) => [r.lower, r.upper, r.estimate]).filter(isNum);
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals), compact ? 3 : 4);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const rowH = (i) => (compact ? (twoLine[i] ? 68 : 50) : rowHeight);
  const rowTop = rows.map((_, i) => rows.slice(0, i).reduce((sum, _r, j) => sum + rowH(j), 0));
  const tickHalf = Math.max(...ticks.map((t) => estimateTextWidth(tickLabel(t)))) / 2;
  const pl = compact ? Math.ceil(tickHalf + 4) : labelWidth;
  const pr = compact ? Math.ceil(tickHalf + 4) : valueWidth;
  const pw = width - pl - pr;
  const X = (v) => pl + ((v - lo) / (hi - lo || 1)) * pw;
  const top = 6;
  const height = top + rows.reduce((sum, _r, i) => sum + rowH(i), 0) + 26;
  const children = [];
  for (const t of ticks) {
    children.push({ tag: 'line', attrs: { x1: round(X(t)), x2: round(X(t)), y1: top, y2: height - 22, class: t === 0 ? 'axis-zero' : 'grid' } });
    children.push({ tag: 'text', attrs: { x: round(X(t)), y: height - 8, class: 'tick', 'text-anchor': 'middle' }, text: tickLabel(t) });
  }
  rows.forEach((r, i) => {
    const st = styleOf(r.key);
    const y = compact ? top + rowTop[i] + rowH(i) - 16 : top + i * rowHeight + rowHeight / 2;
    if (compact && twoLine[i]) {
      children.push({ tag: 'text', attrs: { x: EDGE, y: y - 36, class: 'bar-label', 'text-anchor': 'start', 'dominant-baseline': 'middle' }, text: r.label });
      children.push({ tag: 'text', attrs: { x: EDGE, y: y - 18, class: 'bar-value', 'text-anchor': 'start', 'dominant-baseline': 'middle' }, text: r.valueLabel });
    } else if (compact) {
      children.push({ tag: 'text', attrs: { x: EDGE, y: y - 18, class: 'bar-label', 'text-anchor': 'start', 'dominant-baseline': 'middle' }, text: r.label });
      children.push({ tag: 'text', attrs: { x: width - EDGE, y: y - 18, class: 'bar-value', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, text: r.valueLabel });
    } else {
      children.push({ tag: 'text', attrs: { x: pl - 8, y, class: 'bar-label', 'text-anchor': 'end', 'dominant-baseline': 'middle' }, text: r.label });
      children.push({ tag: 'text', attrs: { x: width - valueWidth + 8, y, class: 'bar-value', 'dominant-baseline': 'middle' }, text: r.valueLabel });
    }
    children.push({ tag: 'line', attrs: { x1: round(X(r.lower)), x2: round(X(r.upper)), y1: y, y2: y, class: `ci ${st.cls}` } });
    for (const v of [r.lower, r.upper]) children.push({ tag: 'line', attrs: { x1: round(X(v)), x2: round(X(v)), y1: y - 6, y2: y + 6, class: `ci ${st.cls}` } });
    children.push({ tag: 'circle', attrs: { cx: round(X(r.estimate)), cy: y, r: 4.5, class: `ci-point ${st.cls}` } });
  });
  return { tag: 'svg', attrs: { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': ariaLabel, class: 'chart chart-interval' }, children };
}
