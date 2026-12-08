import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SEED, resolveSeed } from '../src/sim/seed.js';
import { generateScenario } from '../src/sim/scenario.js';

test('resolveSeed: 생략하면 기본 시드, 잘못된 시드는 거부한다', () => {
  assert.equal(resolveSeed(), DEFAULT_SEED);
  assert.equal(resolveSeed(7), 7);
  assert.equal(resolveSeed('abc'), 'abc');
  for (const bad of ['', NaN, Infinity, null, {}, [], true]) {
    assert.throws(() => resolveSeed(bad), TypeError, String(bad));
  }
});

test('시나리오는 시드를 비공개 항목에만 담고, 공개 환경 설정에는 담지 않는다', () => {
  const s = generateScenario({ seed: 'abc', durationDays: 30 });
  assert.equal(s.seed, 'abc');
  for (const key of Object.keys(s.config)) assert.doesNotMatch(key, /seed/i);
  assert.equal(s.config.durationDays, 30);
});

test('시드를 생략하면 기본 시드 시나리오와 같고, 잘못된 시드는 거부한다', () => {
  assert.deepEqual(generateScenario(), generateScenario({ seed: DEFAULT_SEED }));
  assert.throws(() => generateScenario({ seed: '' }), TypeError);
  assert.throws(() => generateScenario({ seed: NaN }), TypeError);
  assert.throws(() => generateScenario({ durationDays: 45 }), RangeError);
});
