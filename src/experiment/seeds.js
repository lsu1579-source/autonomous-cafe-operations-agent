/**
 * 실험 시드 분리 (평가 도구 전용, 전략·에이전트는 import하지 않는다)
 *
 * 시드 이름만 정의한다. 시나리오를 만들지 않으므로 이 파일만으로는 실제 수요를 알 수 없다.
 *
 * | 용도 | 이름 | 쓰는 곳 |
 * |---|---|---|
 * | 개발(development) | dev-1 ~ dev-10 | 기능 개발, 디버깅, 개발용 성과 확인 |
 * | 파라미터 선정(tuning) | tune-1 ~ tune-20 | 모든 전략·후보의 파라미터 선정에만 |
 * | 최종 평가(evaluation) | eval-1 ~ eval-100 | 파라미터와 실험 방법이 승인된 뒤에만. 선정·알고리즘 수정에 쓰지 않는다 |
 * | 테스트(test) | 위 세 접두사(dev-, tune-, eval-)가 아닌 이름 | 자동 테스트 |
 *
 * 최종 평가용 시드는 allowEvaluationSeeds: true를 명시해야 실행할 수 있다(실수로 실행하는 것을 막는 잠금).
 * 테스트용 시드는 예약 접두사를 쓸 수 없어, 개발·선정·평가 시드가 테스트 fixture로 섞이지 않는다.
 */

const range = (prefix, n) => Object.freeze(Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`));

/** 용도별 시드 목록 (순서 고정) */
export const SEED_SETS = Object.freeze({
  development: range('dev', 10),
  tuning: range('tune', 20),
  evaluation: range('eval', 100),
});

/** 실험 용도. test는 자동 테스트 전용 */
export const SEED_PURPOSES = Object.freeze(['development', 'tuning', 'evaluation', 'test']);

/** 예약 접두사: 테스트용 시드에 쓸 수 없다(대소문자 구분 없이) */
export const RESERVED_SEED_PATTERN = /^(dev|tune|eval)-/i;

/**
 * 시드 목록을 검사하고 고정된 복사본을 돌려준다.
 * - 배열, 1개 이상, 빈 항목(희소 배열) 없음, 모든 항목이 비어 있지 않은 문자열, 중복 없음
 * - purpose가 development·tuning·evaluation이면 모든 시드가 그 용도의 목록에 있어야 한다
 * - purpose가 test이면 예약 접두사(dev-, tune-, eval-)를 쓸 수 없다
 * - evaluation은 allowEvaluationSeeds: true일 때만 허용한다
 * @param {unknown} seeds
 * @param {{ purpose: string, allowEvaluationSeeds?: boolean }} options
 * @returns {ReadonlyArray<string>}
 */
export function assertSeedList(seeds, { purpose, allowEvaluationSeeds = false } = {}) {
  if (!SEED_PURPOSES.includes(purpose)) {
    throw new TypeError(`실험 용도는 ${SEED_PURPOSES.join(', ')} 중 하나여야 합니다: ${String(purpose)}`);
  }
  if (typeof allowEvaluationSeeds !== 'boolean') throw new TypeError('allowEvaluationSeeds는 true 또는 false여야 합니다.');
  if (!Array.isArray(seeds) || seeds.length === 0) throw new TypeError('시드 목록은 1개 이상의 배열이어야 합니다.');
  const seen = new Set();
  // forEach·every는 희소 배열의 빈 항목을 건너뛰므로 모든 인덱스를 일반 for 반복문으로 검사한다.
  for (let i = 0; i < seeds.length; i++) {
    if (!(i in seeds)) throw new TypeError(`시드 목록 ${i}번째 항목이 비어 있습니다(희소 배열).`);
    const seed = seeds[i];
    if (typeof seed !== 'string' || seed === '') throw new TypeError(`시드는 비어 있지 않은 문자열이어야 합니다: ${i}번째 ${String(seed)}`);
    if (seen.has(seed)) throw new RangeError(`시드가 중복되었습니다: ${seed}`);
    seen.add(seed);
  }
  if (purpose === 'test') {
    const reserved = seeds.filter((s) => RESERVED_SEED_PATTERN.test(s));
    if (reserved.length) throw new RangeError(`테스트용 시드에는 예약 접두사(dev-, tune-, eval-)를 쓸 수 없습니다: ${reserved.join(', ')}`);
  } else {
    const allowed = new Set(SEED_SETS[purpose]);
    const outside = seeds.filter((s) => !allowed.has(s));
    if (outside.length) throw new RangeError(`${purpose} 용도의 시드 목록에 없는 시드입니다: ${outside.join(', ')}`);
  }
  if (purpose === 'evaluation' && !allowEvaluationSeeds) {
    throw new RangeError('최종 평가용 시드(eval-*)는 파라미터와 실험 방법이 승인된 뒤 allowEvaluationSeeds: true로만 실행할 수 있습니다.');
  }
  return Object.freeze([...seeds]);
}
