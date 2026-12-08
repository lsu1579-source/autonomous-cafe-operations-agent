import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCTS,
  PRODUCT_IDS,
  getProduct,
  hasProduct,
  getUnitMargin,
  getMarginRate,
  validateProduct,
  validateProductCatalog,
} from '../src/config/products.js';

const EXPECTED = [
  ['sandwich', '샌드위치', 3000, 6000, 1],
  ['bagel', '베이글', 1800, 4000, 2],
  ['cake', '조각 케이크', 3500, 7000, 3],
  ['pudding', '푸딩', 1500, 4000, 5],
  ['cookie', '쿠키', 1000, 2800, 7],
];

test('요구된 5개 상품이 순서대로 정의되어 있다', () => {
  assert.equal(PRODUCTS.length, 5);
  assert.deepEqual(PRODUCT_IDS, EXPECTED.map((e) => e[0]));
});

for (const [id, name, unitCost, unitPrice, shelfLifeDays] of EXPECTED) {
  test(`${name}: 매입가 ${unitCost} / 판매가 ${unitPrice} / 보관기한 ${shelfLifeDays}일`, () => {
    assert.deepEqual({ ...getProduct(id) }, { id, name, unitCost, unitPrice, shelfLifeDays });
  });
}

test('정의된 상품 목록 전체가 검증을 통과한다', () => {
  assert.deepEqual(validateProductCatalog([...PRODUCTS]), []);
});

test('상품 목록과 각 상품은 변경할 수 없다', () => {
  assert.ok(Object.isFrozen(PRODUCTS));
  assert.ok(Object.isFrozen(PRODUCT_IDS));
  for (const p of PRODUCTS) assert.ok(Object.isFrozen(p));
  assert.throws(() => {
    'use strict';
    PRODUCTS[0].unitPrice = 1;
  }, TypeError);
  assert.equal(getProduct('sandwich').unitPrice, 6000);
});

test('getProduct / hasProduct: 없는 id 처리', () => {
  assert.equal(hasProduct('bagel'), true);
  assert.equal(hasProduct('coffee'), false);
  assert.throws(() => getProduct('coffee'), /알 수 없는 상품 id/);
});

test('개당 이익과 마진율을 계산한다', () => {
  assert.equal(getUnitMargin('sandwich'), 3000);
  assert.equal(getUnitMargin('cookie'), 1800);
  assert.equal(getMarginRate('sandwich'), 0.5);
  assert.equal(getMarginRate('pudding'), 0.625);
});

test('validateProduct: 잘못된 설정을 찾아낸다', () => {
  const ok = { id: 'muffin', name: '머핀', unitCost: 1000, unitPrice: 3000, shelfLifeDays: 2 };
  assert.deepEqual(validateProduct(ok), []);
  assert.ok(validateProduct(null).length > 0);
  assert.ok(validateProduct({ ...ok, id: 'Muffin' }).length > 0);
  assert.ok(validateProduct({ ...ok, name: ' ' }).length > 0);
  assert.ok(validateProduct({ ...ok, unitCost: -1 }).length > 0);
  assert.ok(validateProduct({ ...ok, unitPrice: 1000.5 }).length > 0);
  assert.ok(validateProduct({ ...ok, shelfLifeDays: 0 }).length > 0);
  assert.match(validateProduct({ ...ok, unitPrice: 1000 }).join(), /판매가/);
});

test('validateProductCatalog: 빈 목록과 중복 id를 거부한다', () => {
  assert.ok(validateProductCatalog([]).length > 0);
  assert.ok(validateProductCatalog('x').length > 0);
  const p = { id: 'a', name: 'A', unitCost: 1, unitPrice: 2, shelfLifeDays: 1 };
  assert.match(validateProductCatalog([p, { ...p }]).join(), /중복/);
});
