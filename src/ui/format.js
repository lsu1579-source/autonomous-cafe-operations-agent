/**
 * 화면 표시용 형식 도구 (DOM 비의존, 순수 함수)
 *
 * - 원본 값은 바꾸지 않고, 화면에 보여 줄 문자열만 만든다(반올림은 표시 단계에서만).
 * - null은 "정의되지 않음"(예: 분모 0인 비율)이며 '–'로 표시한다. 0은 그대로 0으로 표시한다.
 * - undefined, NaN, Infinity도 일반 사용자 화면에 그대로 나오지 않도록 '–'로 바꾼다.
 */

/** 값이 없거나 계산할 수 없을 때 표시하는 문자 */
export const MISSING = '–';

/** 유한한 수인가 */
export const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

const group = (n, digits) =>
  n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 정수(또는 반올림한 수)에 천 단위 쉼표. 예: 9761712 → "9,761,712" */
export function formatNumber(v, digits = 0) {
  if (!isFiniteNumber(v)) return MISSING;
  const rounded = digits === 0 ? Math.round(v) : v;
  // -0 표시 방지
  const value = Object.is(rounded, -0) || (digits === 0 && rounded === 0) ? 0 : rounded;
  return group(value, digits);
}

/** 금액(원). 예: 9761712 → "9,761,712원" */
export function formatWon(v) {
  return isFiniteNumber(v) ? `${formatNumber(v)}원` : MISSING;
}

/** 부호 있는 금액. 예: +912,139원 / −30,500원 / 0원 */
export function formatSignedWon(v) {
  if (!isFiniteNumber(v)) return MISSING;
  const r = Math.round(v);
  if (r === 0) return '0원';
  return `${r > 0 ? '+' : '−'}${formatNumber(Math.abs(r))}원`;
}

/** 금액을 만 원 단위 짧은 표기로. 예: 9761712 → "976.2만원" (차트 축용) */
export function formatWonShort(v) {
  if (!isFiniteNumber(v)) return MISSING;
  const abs = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (abs >= 100_000_000) return `${sign}${formatNumber(abs / 100_000_000, 2)}억`;
  if (abs >= 10_000) return `${sign}${formatNumber(abs / 10_000, abs >= 1_000_000 ? 0 : 1)}만`;
  return `${sign}${formatNumber(abs)}`;
}

/**
 * 큰 금액을 만 원 단위(소수 첫째 자리)로. 예: 10041300 → "1,004.1만 원", −52000 → "−5.2만 원".
 * 1만 원 미만이면 원 단위 그대로. 정확한 원 단위 값은 formatWon으로 함께 보여 준다(반올림은 표시에만).
 */
export function formatManWon(v) {
  if (!isFiniteNumber(v)) return MISSING;
  const abs = Math.abs(v);
  if (abs < 10_000) return formatWon(v).replace('-', '−');
  const s = formatNumber(abs / 10_000, 1);
  return `${v < 0 ? '−' : ''}${s}만 원`;
}

/** 비율(0~1)을 백분율로. 예: 0.029457 → "2.95%" */
export function formatPercent(v, digits = 2) {
  return isFiniteNumber(v) ? `${formatNumber(v * 100, digits)}%` : MISSING;
}

/** 부호 있는 백분율(개선율 등). 예: 0.1031 → "+10.31%" */
export function formatSignedPercent(v, digits = 2) {
  if (!isFiniteNumber(v)) return MISSING;
  const s = formatNumber(Math.abs(v) * 100, digits);
  if (Number(s.replace(/,/g, '')) === 0) return `${formatNumber(0, digits)}%`;
  return `${v > 0 ? '+' : '−'}${s}%`;
}

/** 비율 차이(퍼센트포인트). 예: −0.0511 → "−5.11%p" */
export function formatPointDiff(v, digits = 2) {
  if (!isFiniteNumber(v)) return MISSING;
  const s = formatNumber(Math.abs(v) * 100, digits);
  if (Number(s.replace(/,/g, '')) === 0) return `${formatNumber(0, digits)}%p`;
  return `${v > 0 ? '+' : '−'}${s}%p`;
}

/**
 * 예측 오차(MAE) 변화 문구. improvement = (초기 − 후기) ÷ 초기 이므로 양수 = 오차 감소, 음수 = 오차 증가.
 * 예: 0.382 → "38.2% 감소", −0.041 → "4.1% 증가". 오차가 늘었는데 감소처럼 보이지 않게 방향을 글자로 쓴다.
 */
export function formatMaeChange(improvement) {
  if (!isFiniteNumber(improvement)) return MISSING;
  if (improvement > 0) return `${formatPercent(improvement, 1)} 감소`;
  if (improvement < 0) return `${formatPercent(-improvement, 1)} 증가`;
  return '변화 없음';
}

/** 소수(예: MAE). 예: 2.843190 → "2.843" */
export function formatDecimal(v, digits = 3) {
  return isFiniteNumber(v) ? formatNumber(v, digits) : MISSING;
}

/** 부호 있는 소수 */
export function formatSignedDecimal(v, digits = 3) {
  if (!isFiniteNumber(v)) return MISSING;
  const s = formatNumber(Math.abs(v), digits);
  if (Number(s.replace(/,/g, '')) === 0) return formatNumber(0, digits);
  return `${v > 0 ? '+' : '−'}${s}`;
}

/** 수량(개) */
export function formatCount(v, unit = '개') {
  return isFiniteNumber(v) ? `${formatNumber(v)}${unit}` : MISSING;
}

/** 운영일 표시. -1 → "개업 전", 0 → "0일차" */
export function formatDay(day) {
  if (!Number.isInteger(day)) return MISSING;
  return day < 0 ? '개업 전' : `${day}일차`;
}

/** 날씨 ID → 한국어 이름 */
export const WEATHER_LABELS = Object.freeze({ sunny: '맑음', cloudy: '흐림', rain: '비', storm: '폭우' });
export function formatWeather(id) {
  return WEATHER_LABELS[id] ?? MISSING;
}

/** HTML 특수 문자를 이스케이프한다(문자열로 HTML을 만들 때만 쓴다. DOM은 textContent를 쓴다). */
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
