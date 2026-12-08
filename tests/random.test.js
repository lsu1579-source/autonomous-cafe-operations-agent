import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng, deriveRng, hashSeed } from '../src/sim/random.js';

const take = (rng, n) => Array.from({ length: n }, () => rng.next());

test('같은 시드는 같은 수열을 만든다', () => {
  assert.deepEqual(take(createRng(123), 100), take(createRng(123), 100));
  assert.deepEqual(take(createRng('abc'), 50), take(createRng('abc'), 50));
});

test('다른 시드는 다른 수열을 만든다', () => {
  assert.notDeepEqual(take(createRng(1), 20), take(createRng(2), 20));
  assert.notEqual(hashSeed('seed-a'), hashSeed('seed-b'));
});

test('용도별 스트림은 서로 독립이며 재현 가능하다', () => {
  assert.notDeepEqual(take(deriveRng(7, 'weather'), 20), take(deriveRng(7, 'demand'), 20));
  assert.deepEqual(take(deriveRng(7, 'weather'), 20), take(deriveRng(7, 'weather'), 20));
});

test('next()는 [0, 1) 범위이고 평균이 약 0.5다', () => {
  const xs = take(createRng(99), 50000);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(Math.abs(mean - 0.5) < 0.01, `mean=${mean}`);
});

test('int()는 양 끝을 포함한 범위의 정수를 고르게 만든다', () => {
  const rng = createRng(5);
  const counts = new Map();
  for (let i = 0; i < 6000; i++) {
    const v = rng.int(1, 6);
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 6);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  assert.equal(counts.size, 6);
  assert.throws(() => rng.int(3, 1), RangeError);
});

test('normal()은 평균 0, 표준편차 1에 가깝고 limit으로 잘린다', () => {
  const rng = createRng(11);
  const zs = Array.from({ length: 50000 }, () => rng.normal());
  const mean = zs.reduce((a, b) => a + b, 0) / zs.length;
  const sd = Math.sqrt(zs.reduce((a, z) => a + (z - mean) ** 2, 0) / zs.length);
  assert.ok(Math.abs(mean) < 0.02, `mean=${mean}`);
  assert.ok(Math.abs(sd - 1) < 0.02, `sd=${sd}`);
  const clipped = Array.from({ length: 50000 }, () => rng.normal(1.5));
  assert.ok(clipped.every((z) => Number.isFinite(z) && Math.abs(z) <= 1.5));
});

test('weighted()는 가중치 비율대로 고르고 잘못된 입력을 거부한다', () => {
  const rng = createRng(3);
  let a = 0;
  for (let i = 0; i < 20000; i++) if (rng.weighted(['a', 'b'], [3, 1]) === 'a') a++;
  assert.ok(Math.abs(a / 20000 - 0.75) < 0.015);
  assert.throws(() => rng.weighted([], []), RangeError);
  assert.throws(() => rng.weighted(['a'], [1, 2]), RangeError);
});
