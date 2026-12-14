/**
 * 결정론적 지문(fingerprint): 정규화 직렬화 + SHA-256 (순수 JavaScript, Node 전용 기능 없음)
 *
 * 재현성 확인에 쓴다. 운영 결과 전체(일별 운영 기록, 발주량·발주 이유·예측값, 할인율·할인 이유, 공개 기록, 성과 지표)와
 * 시나리오 전체를 실행마다 64자리 16진수 하나로 줄여 기록하고, 다시 실행한 결과의 지문과 비교한다.
 * 원시 결과를 메모리나 파일에 쌓아 두지 않아도 결과의 어느 한 글자가 바뀌어도 알 수 있다.
 *
 * 정규화 직렬화 canonicalStringify(value)
 * - 객체: 키를 코드 단위 순서로 정렬해 {"키":값,...}. 키 삽입 순서와 무관하다.
 * - 배열: [값,...]. 빈 항목(희소 배열)은 hole 표시로 남긴다.
 * - 문자열: JSON 문자열 표기. 숫자: 유한하면 JSON 표기(-0은 "-0"), NaN·Infinity·-Infinity는 따옴표 없는 표시.
 * - undefined는 undefined 표시, bigint는 정수 뒤에 n. 그래서 JSON.stringify와 달리 NaN과 null, 없는 키와
 *   undefined 값을 구별한다.
 * - 함수, 심벌, Map, Set, 순환 참조, 일반 객체·배열이 아닌 객체(Date 등)는 지문을 정의할 수 없어 TypeError.
 *
 * SHA-256은 FIPS 180-4를 그대로 구현했다(UTF-8 바이트 기준). Node의 crypto 결과와 같은지 테스트로 확인한다.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const utf8 = new TextEncoder();

/**
 * SHA-256 (16진수 소문자 64자리)
 * @param {string | Uint8Array} input 문자열이면 UTF-8로 바꾼다
 */
export function sha256Hex(input) {
  const bytes = typeof input === 'string' ? utf8.encode(input) : input;
  if (!(bytes instanceof Uint8Array)) throw new TypeError('sha256Hex의 입력은 문자열 또는 Uint8Array여야 합니다.');
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  // 메시지 길이(비트)를 마지막 8바이트에 big-endian으로 쓴다(2^53 미만이므로 상위·하위 32비트로 나눠 정확히 쓸 수 있다).
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);

  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t++) W[t] = view.getUint32(offset + t * 4);
    for (let t = 16; t < 64; t++) {
      const w15 = W[t - 15];
      const w2 = W[t - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let a = H[0];
    let b = H[1];
    let c = H[2];
    let d = H[3];
    let e = H[4];
    let f = H[5];
    let g = H[6];
    let h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  let hex = '';
  for (const word of H) hex += word.toString(16).padStart(8, '0');
  return hex;
}

/** 정규화 직렬화 (위 규칙) */
export function canonicalStringify(value) {
  const parts = [];
  const stack = new Set();
  const write = (v) => {
    if (v === null) return void parts.push('null');
    switch (typeof v) {
      case 'undefined':
        return void parts.push('undefined');
      case 'boolean':
        return void parts.push(v ? 'true' : 'false');
      case 'number':
        if (Number.isFinite(v)) return void parts.push(Object.is(v, -0) ? '-0' : JSON.stringify(v));
        return void parts.push(Number.isNaN(v) ? 'NaN' : v > 0 ? 'Infinity' : '-Infinity');
      case 'bigint':
        return void parts.push(`${v}n`);
      case 'string':
        return void parts.push(JSON.stringify(v));
      case 'object':
        break;
      default:
        throw new TypeError(`지문을 만들 수 없는 값입니다: ${typeof v}`);
    }
    if (stack.has(v)) throw new TypeError('순환 참조가 있는 값은 지문을 만들 수 없습니다.');
    const isArray = Array.isArray(v);
    if (!isArray) {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new TypeError(`일반 객체나 배열이 아닌 값은 지문을 만들 수 없습니다: ${Object.prototype.toString.call(v)}`);
    }
    stack.add(v);
    if (isArray) {
      parts.push('[');
      for (let i = 0; i < v.length; i++) {
        if (i > 0) parts.push(',');
        if (i in v) write(v[i]);
        else parts.push('hole');
      }
      parts.push(']');
    } else {
      if (Object.getOwnPropertySymbols(v).length) throw new TypeError('심벌 키가 있는 객체는 지문을 만들 수 없습니다.');
      const keys = Object.keys(v).sort();
      parts.push('{');
      keys.forEach((k, i) => {
        if (i > 0) parts.push(',');
        parts.push(JSON.stringify(k), ':');
        write(v[k]);
      });
      parts.push('}');
    }
    stack.delete(v);
  };
  write(value);
  return parts.join('');
}

/** 값 전체의 지문: SHA-256(정규화 직렬화) */
export function fingerprint(value) {
  return sha256Hex(canonicalStringify(value));
}
