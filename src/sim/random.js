/**
 * 시드 기반 난수 생성기
 *
 * - 같은 시드는 항상 같은 수열을 만든다.
 * - deriveRng(seed, stream)으로 날씨, 단체 주문, 수요 변동 같은 용도별 독립 스트림을 만든다.
 *   한 용도의 난수 호출 횟수가 바뀌어도 다른 용도의 수열은 영향을 받지 않는다.
 * - 시드는 String(seed)로 해시하므로 숫자 42와 문자열 '42'는 같은 시드로 취급한다.
 */

/**
 * 문자열을 32비트 부호 없는 정수로 해시한다 (FNV-1a + 마무리 섞기).
 * @param {string | number} seed
 * @returns {number}
 */
export function hashSeed(seed) {
  const str = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * mulberry32 기반 난수 생성기를 만든다.
 * @param {string | number} seed
 */
export function createRng(seed) {
  let state = hashSeed(seed);

  /** [0, 1) 균등 난수 */
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min, max] 범위 정수 (양 끝 포함). 난수 1회 사용 */
  function int(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`잘못된 정수 범위: [${min}, ${max}]`);
    }
    return min + Math.floor(next() * (max - min + 1));
  }

  /**
   * 표준정규분포 난수 (Box-Muller). 항상 난수 2회를 사용해 호출 횟수를 일정하게 유지한다.
   * limit을 주면 [-limit, limit]로 잘라 극단값을 막는다 (대칭이라 평균은 0으로 유지).
   * @param {number} [limit]
   */
  function normal(limit = Infinity) {
    const u1 = 1 - next(); // (0, 1]
    const u2 = next();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return Math.max(-limit, Math.min(limit, z));
  }

  /**
   * 가중치 목록에서 하나를 고른다. 난수 1회 사용.
   * @template T
   * @param {ReadonlyArray<T>} items
   * @param {ReadonlyArray<number>} weights
   * @returns {T}
   */
  function weighted(items, weights) {
    if (items.length === 0 || items.length !== weights.length) {
      throw new RangeError('items와 weights의 길이가 같아야 하며 비어 있으면 안 됩니다.');
    }
    const total = weights.reduce((a, b) => a + b, 0);
    let r = next() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r < 0) return items[i];
    }
    return items[items.length - 1];
  }

  return Object.freeze({ next, int, normal, weighted });
}

/**
 * 시드와 용도 이름으로 독립된 난수 스트림을 만든다.
 * @param {string | number} seed
 * @param {string} stream
 */
export function deriveRng(seed, stream) {
  return createRng(`${seed}::${stream}`);
}
