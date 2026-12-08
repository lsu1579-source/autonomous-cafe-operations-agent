/**
 * 시드 설정 (비공개: 시뮬레이터와 평가 시스템 전용)
 *
 * 시드가 있으면 같은 시나리오(실제 수요 포함)를 다시 만들 수 있으므로,
 * 공개 환경 설정(src/config/simulation.js)과 분리해 이 모듈에만 둔다.
 * 발주 전략(src/strategies/)과 에이전트(src/agent/)는 이 모듈을 import하면 안 된다.
 */

/** 사용자가 시드를 정하지 않았을 때 쓰는 기본 시드 */
export const DEFAULT_SEED = 20260301;

/**
 * 시드를 검사해 돌려준다. 생략하면 기본 시드를 쓴다.
 * 숫자 42와 문자열 '42'는 같은 시드로 취급된다 (src/sim/random.js 참고).
 * @param {string | number} [seed]
 * @returns {string | number}
 */
export function resolveSeed(seed = DEFAULT_SEED) {
  const valid = (typeof seed === 'number' && Number.isFinite(seed)) || (typeof seed === 'string' && seed !== '');
  if (!valid) throw new TypeError('seed는 유한한 숫자 또는 비어 있지 않은 문자열이어야 합니다.');
  return seed;
}
