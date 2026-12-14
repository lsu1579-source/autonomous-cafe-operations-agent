/**
 * 같은 시드끼리 대응시킨 두 실행 조건 비교 (순수 함수)
 *
 * comparePaired(challenger, baseline): challenger(예: 적응형 에이전트)를 baseline(예: 이동평균)과 비교한다.
 * - 두 목록의 시드 집합이 정확히 같아야 한다(누락·중복이면 거부). 입력 순서는 상관없고, 시드 이름의
 *   자연 순서(접두사, 끝 숫자)로 정렬해 대응시키므로 입력 순서를 바꿔도 결과(부트스트랩 포함)가 같다.
 * - 평균 운영이익 차이 = challenger 평균 − baseline 평균
 * - 평균 운영이익 기준 개선율 = (challenger 평균 − baseline 평균) / baseline 평균.
 *   baseline 평균이 0 이하이면 해석이 부적절하므로 null (절대 차이는 그대로 제공).
 * - 시드별: 운영이익 차이, 시드별 개선율(baseline이 0 이하인 시드는 null), 승·동률·패(정수 이익 비교)
 * - 시드별 개선율의 분포(평균·중앙값·최솟값·최댓값)는 참고용이다. "시드별 개선율 평균"은
 *   "평균 운영이익 기준 개선율"과 다른 값이다(혼동 주의).
 * - 폐기율·정가 수요 충족률 차이(합산 비율, %p가 아니라 비율 차이 값: 0.01 = 1%p)
 * - 대응 차이 평균의 95% 백분위수 부트스트랩 신뢰구간(statistics.bootstrapMeanInterval, 10,000회).
 *   시뮬레이션 모형 안의 확률적 변동에 대한 보조 통계이며 실제 카페 성과를 증명하지 않고, 합격 기준을 바꾸지 않는다.
 */
import { assertRunRecords, summarizeCondition } from './summary.js';
import { bootstrapMeanInterval, describe } from './statistics.js';

/** 시드 이름 자연 정렬: 끝 숫자 앞부분 → 끝 숫자(수 비교) → 전체 문자열 */
export function compareSeeds(a, b) {
  const split = (s) => {
    const m = /^(.*?)(\d+)$/.exec(s);
    return m ? [m[1], Number(m[2])] : [s, -1];
  };
  const [pa, na] = split(a);
  const [pb, nb] = split(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 두 실행 요약 목록을 시드로 대응시킨다. 시드 집합이 다르면 거부 */
export function pairRecords(challenger, baseline) {
  assertRunRecords(challenger, '비교 대상 실행 요약');
  assertRunRecords(baseline, '기준 실행 요약');
  const byA = new Map(challenger.map((r) => [r.seed, r]));
  const byB = new Map(baseline.map((r) => [r.seed, r]));
  const onlyA = [...byA.keys()].filter((s) => !byB.has(s));
  const onlyB = [...byB.keys()].filter((s) => !byA.has(s));
  if (onlyA.length || onlyB.length) {
    throw new RangeError(`대응 비교의 시드 집합이 다릅니다. 비교 대상에만: ${onlyA.join(', ') || '없음'} / 기준에만: ${onlyB.join(', ') || '없음'}`);
  }
  if (challenger[0].durationDays !== baseline[0].durationDays) throw new RangeError('대응 비교의 운영 기간이 다릅니다.');
  const seeds = [...byA.keys()].sort(compareSeeds);
  return seeds.map((seed) => [byA.get(seed), byB.get(seed)]);
}

/**
 * @param {ReadonlyArray<object>} challenger 실행 요약 목록
 * @param {ReadonlyArray<object>} baseline 실행 요약 목록
 * @param {{ bootstrap?: boolean, resamples?: number, stream?: string }} [options]
 */
export function comparePaired(challenger, baseline, { bootstrap = true, resamples, stream = 'paired-difference' } = {}) {
  const pairs = pairRecords(challenger, baseline);
  const a = summarizeCondition(pairs.map(([x]) => x));
  const b = summarizeCondition(pairs.map(([, y]) => y));
  const perSeed = pairs.map(([x, y]) => {
    const pa = x.totals.operatingProfit;
    const pb = y.totals.operatingProfit;
    return Object.freeze({
      seed: x.seed,
      challengerProfit: pa,
      baselineProfit: pb,
      difference: pa - pb,
      improvement: pb > 0 ? (pa - pb) / pb : null,
      outcome: pa > pb ? 'win' : pa === pb ? 'tie' : 'loss',
    });
  });
  const differences = perSeed.map((p) => p.difference);
  const seedImprovements = perSeed.map((p) => p.improvement).filter((v) => v !== null);
  const diffRatio = (k) => (a.ratios[k] === null || b.ratios[k] === null ? null : a.ratios[k] - b.ratios[k]);
  return Object.freeze({
    seedCount: pairs.length,
    seeds: Object.freeze(pairs.map(([x]) => x.seed)),
    challengerMeanProfit: a.profit.mean,
    baselineMeanProfit: b.profit.mean,
    challengerProfitSum: a.profit.sum,
    baselineProfitSum: b.profit.sum,
    meanProfitDifference: a.profit.mean - b.profit.mean,
    improvementOfMeanProfit: b.profit.mean > 0 ? (a.profit.mean - b.profit.mean) / b.profit.mean : null,
    differenceDistribution: describe(differences),
    wins: perSeed.filter((p) => p.outcome === 'win').length,
    ties: perSeed.filter((p) => p.outcome === 'tie').length,
    losses: perSeed.filter((p) => p.outcome === 'loss').length,
    seedImprovementDistribution: Object.freeze({
      note: '시드별 개선율의 분포(참고). 평균 운영이익 기준 개선율과 다르다.',
      excludedSeeds: perSeed.length - seedImprovements.length,
      ...describe(seedImprovements),
    }),
    wasteRate: Object.freeze({ challenger: a.ratios.wasteRate, baseline: b.ratios.wasteRate, difference: diffRatio('wasteRate') }),
    fillRate: Object.freeze({ challenger: a.ratios.fillRate, baseline: b.ratios.fillRate, difference: diffRatio('fillRate') }),
    bootstrap: bootstrap ? bootstrapMeanInterval(differences, { ...(resamples === undefined ? {} : { resamples }), stream }) : null,
    perSeed: Object.freeze(perSeed),
  });
}
