import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalStringify, fingerprint, sha256Hex } from '../src/experiment/fingerprint.js';
import { createRng } from '../src/sim/random.js';

const nodeSha256 = (input) => createHash('sha256').update(input).digest('hex');

test('SHA-256: 표준 시험값과 Node crypto 결과가 같다 (블록 경계, 유니코드, 무작위 바이트)', () => {
  // FIPS 180-4 예제
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  // 패딩 경계(55·56·63·64·65바이트)와 여러 블록
  for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 100_003]) {
    const s = 'a'.repeat(n);
    assert.equal(sha256Hex(s), nodeSha256(s), `길이 ${n}`);
  }
  for (const s of ['가나다', '샌드위치 18개 발주: 이유 😀', '\u0000￿', 'é'.repeat(70)]) assert.equal(sha256Hex(s), nodeSha256(s));
  const rng = createRng('fingerprint-test');
  for (let k = 0; k < 50; k++) {
    const bytes = new Uint8Array(rng.int(0, 299));
    for (let i = 0; i < bytes.length; i++) bytes[i] = rng.int(0, 255);
    assert.equal(sha256Hex(bytes), nodeSha256(bytes));
  }
  assert.throws(() => sha256Hex(123), TypeError);
});

test('정규화 직렬화: 키 순서와 무관, JSON이 구별하지 못하는 값도 구별, 지원하지 않는 값은 거부', () => {
  assert.equal(canonicalStringify({ b: 1, a: { d: [1, 2], c: 'x' } }), '{"a":{"c":"x","d":[1,2]},"b":1}');
  assert.equal(fingerprint({ a: 1, b: 2 }), fingerprint({ b: 2, a: 1 }));
  assert.equal(canonicalStringify([1, , 3]), '[1,hole,3]'); // eslint-disable-line no-sparse-arrays
  const distinct = [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0, '0', 'null', 'NaN', false, 1n, [], {}, [undefined], { a: undefined }];
  const strings = distinct.map(canonicalStringify);
  assert.equal(new Set(strings).size, distinct.length, strings.join(' | '));
  assert.notEqual(fingerprint({ a: undefined }), fingerprint({}), '없는 키와 undefined 값을 구별');
  assert.notEqual(fingerprint([Number.NaN]), fingerprint([null]), 'JSON.stringify와 달리 NaN과 null 구별');
  assert.equal(canonicalStringify(Object.freeze({ x: Object.freeze([1.5, 'a"b']) })), '{"x":[1.5,"a\\"b"]}');
  assert.equal(canonicalStringify(Object.create(null)), '{}');
  for (const bad of [() => 1, Symbol('s'), new Map(), new Set(), new Date(0), { f() {} }, { [Symbol('k')]: 1 }]) {
    assert.throws(() => canonicalStringify(bad), TypeError);
  }
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => canonicalStringify(cyclic), /순환/);
  const shared = { v: 1 };
  assert.equal(canonicalStringify({ a: shared, b: shared }), '{"a":{"v":1},"b":{"v":1}}', '같은 객체를 두 번 참조하는 것은 순환이 아님');
  assert.equal(fingerprint('x'), sha256Hex('"x"'));
});
