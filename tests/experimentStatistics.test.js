import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOTSTRAP_RESAMPLES,
  assertNumberList,
  bootstrapMeanInterval,
  describe,
  mean,
  meanOfRatios,
  median,
  percentile,
  pooledRatio,
  sampleStandardDeviation,
  sum,
} from '../src/experiment/statistics.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

test('기본 통계(손 계산): 합계, 평균, 표본 표준편차(n − 1), 중앙값, 최솟값·최댓값', () => {
  const v = [2, 4, 4, 4, 5, 5, 7, 9];
  // 합 40, 평균 5, 편차 제곱합 32 → 표본 분산 32/7, 표본 표준편차 √(32/7) ≈ 2.13809
  const d = describe(v);
  assert.equal(d.count, 8);
  assert.equal(d.sum, 40);
  assert.equal(d.mean, 5);
  close(d.standardDeviation, Math.sqrt(32 / 7));
  assert.equal(d.median, 4.5, '짝수 개: 가운데 두 값(4, 5)의 평균');
  assert.equal(d.min, 2);
  assert.equal(d.max, 9);
  assert.equal(median([3, 1, 2]), 2, '홀수 개: 정렬 후 가운데');
  assert.equal(median([10]), 10);
  assert.equal(sampleStandardDeviation([7]), null, '값 1개면 표본 표준편차 정의 안 됨');
  assert.equal(mean([]), null);
  assert.equal(median([]), null);
  assert.equal(sum([]), 0);
  // 입력을 정렬해 바꾸지 않는다
  const input = [3, 1, 2];
  median(input);
  assert.deepEqual(input, [3, 1, 2]);
});

test('합산 비율과 시드별 비율 평균은 다르다(손 계산), 분모 0은 null이며 평균에서 뺀다', () => {
  // 시드 A: 폐기 1 / 입고 10 = 10%, 시드 B: 폐기 30 / 입고 100 = 30%
  // 합산 비율 = 31 / 110 ≈ 28.18%, 시드별 평균 = (10% + 30%) / 2 = 20%
  close(pooledRatio([1, 30], [10, 100]), 31 / 110);
  const m = meanOfRatios([1, 30], [10, 100]);
  close(m.mean, 0.2);
  assert.equal(m.includedSeeds, 2);
  // 단체 주문이 없는 시드(0/0)는 0%나 100%로 바꾸지 않고 평균에서 뺀다
  const g = meanOfRatios([5, 0, 3], [5, 0, 4]);
  close(g.mean, (1 + 0.75) / 2);
  assert.equal(g.includedSeeds, 2);
  assert.equal(g.excludedSeeds, 1);
  assert.equal(pooledRatio([0, 0], [0, 0]), null);
  assert.deepEqual({ ...meanOfRatios([0], [0]) }, { mean: null, includedSeeds: 0, excludedSeeds: 1 });
  assert.equal(pooledRatio([0], [5]), 0, '분자 0은 유효한 0');
  assert.throws(() => pooledRatio([1], [1, 2]), RangeError);
});

test('숫자 목록 검사: 희소 배열, NaN, Infinity, 문자열, null을 거부한다', () => {
  const holes = [new Array(2), [1, , 3], [1, 2, ,]]; // eslint-disable-line no-sparse-arrays
  for (const v of holes) assert.throws(() => assertNumberList(v), /비어 있습니다/);
  for (const bad of [[Number.NaN], [Infinity], ['1'], [null], [undefined]]) assert.throws(() => sum(bad), TypeError);
  assert.throws(() => mean('1,2'), TypeError);
});

test('백분위수: 선형 보간(Hyndman–Fan 7형) 손 계산과 독립 참조 계산', () => {
  const v = [15, 20, 35, 40, 50];
  // h = 4p: p=0.4 → h=1.6 → 20 + 0.6×15 = 29, p=0.025 → h=0.1 → 15.5, p=0.975 → h=3.9 → 49
  assert.equal(percentile(v, 0), 15);
  assert.equal(percentile(v, 1), 50);
  close(percentile(v, 0.4), 29);
  close(percentile(v, 0.025), 15.5);
  close(percentile(v, 0.975), 49);
  assert.equal(percentile([7], 0.3), 7);
  assert.throws(() => percentile(v, 1.5), RangeError);
  // 독립 참조: (n − 1)p 위치의 두 이웃을 보간
  const ref = (xs, p) => {
    const s = [...xs].sort((a, b) => a - b);
    const pos = (s.length - 1) * p;
    const i = Math.floor(pos);
    const j = Math.min(i + 1, s.length - 1);
    return s[i] * (1 - (pos - i)) + s[j] * (pos - i);
  };
  let x = 12345;
  for (let t = 0; t < 200; t++) {
    const xs = Array.from({ length: 1 + (t % 17) }, () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return (x % 10000) - 5000;
    });
    const p = (t % 41) / 40;
    close(percentile(xs, p), ref(xs, p), 1e-7);
  }
});

test('부트스트랩: 같은 입력이면 같은 구간(재현성), 차이가 모두 같으면 구간도 그 값, 기본 10,000회·95%', () => {
  const diffs = [120, -30, 45, 300, 10, -5, 80];
  const a = bootstrapMeanInterval(diffs);
  const b = bootstrapMeanInterval([...diffs]);
  assert.deepEqual(a, b);
  assert.equal(a.resamples, BOOTSTRAP_RESAMPLES);
  assert.equal(BOOTSTRAP_RESAMPLES, 10_000);
  assert.equal(a.level, 0.95);
  assert.equal(a.method, 'percentile-bootstrap');
  close(a.estimate, mean(diffs));
  assert.ok(a.lower <= a.estimate && a.estimate <= a.upper);
  assert.ok(a.lower >= Math.min(...diffs) && a.upper <= Math.max(...diffs));
  const same = bootstrapMeanInterval([50, 50, 50, 50]);
  assert.equal(same.lower, 50);
  assert.equal(same.upper, 50);
  const one = bootstrapMeanInterval([42]);
  assert.equal(one.lower, 42);
  assert.equal(one.upper, 42);
  assert.equal(bootstrapMeanInterval([]), null);
  // 다른 스트림 이름이면 재표집 순서가 다르다(보통 다른 구간)
  const c = bootstrapMeanInterval(diffs, { stream: 'other' });
  assert.ok(c.lower !== a.lower || c.upper !== a.upper);
});

test('부트스트랩 손 계산 사례: 값 2개(0, 10)의 재표집 평균은 0·5·10뿐이고, 비율은 약 1:2:1', () => {
  const r = bootstrapMeanInterval([0, 10], { resamples: 4000 });
  // 2.5% 백분위수는 0, 97.5% 백분위수는 10 (각 끝 확률 ≈ 25%)
  assert.equal(r.lower, 0);
  assert.equal(r.upper, 10);
  assert.equal(r.estimate, 5);
  const mid = bootstrapMeanInterval([0, 10], { resamples: 4000, level: 0.4 });
  assert.equal(mid.lower, 5, '30% 백분위수 = 5 (0이 약 25%뿐)');
  assert.equal(mid.upper, 5, '70% 백분위수 = 5');
  assert.throws(() => bootstrapMeanInterval([1], { resamples: 0 }), RangeError);
  assert.throws(() => bootstrapMeanInterval([1], { level: 1 }), RangeError);
});
