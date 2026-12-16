/**
 * 작은 DOM 도구 (브라우저 전용)
 *
 * 모든 글자는 textContent로 넣는다(innerHTML을 쓰지 않는다). 그래서 사용자 입력이나 기록 문자열이
 * HTML로 해석되지 않는다. 속성 값도 setAttribute로만 넣고, on* 이벤트 속성은 허용하지 않는다.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 요소를 만든다. h('div', { class: 'card' }, '글자', h('span', null, '…'))
 * attrs의 on* 키는 함수만 받아 addEventListener로 연결한다.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  append(el, children);
  return el;
}

function applyAttrs(el, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) {
      if (typeof v !== 'function') throw new TypeError(`${k}에는 함수만 연결할 수 있습니다.`);
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'dataset') {
      for (const [dk, dv] of Object.entries(v)) el.dataset[dk] = String(dv);
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** 요소의 자식을 모두 지우고 새 자식으로 바꾼다 */
export function replaceChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

/** charts.js의 SVG 명세 → SVG 요소 */
export function svgFromSpec(spec) {
  const el = document.createElementNS(SVG_NS, spec.tag);
  for (const [k, v] of Object.entries(spec.attrs ?? {})) {
    if (v === null || v === undefined) continue;
    if (k.startsWith('on')) throw new TypeError('SVG 명세에 이벤트 속성을 쓸 수 없습니다.');
    el.setAttribute(k, String(v));
  }
  if (spec.text !== undefined) el.textContent = String(spec.text);
  for (const c of spec.children ?? []) el.append(svgFromSpec(c));
  return el;
}
