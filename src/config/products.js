/**
 * 상품 설정 공통 모듈
 *
 * 시뮬레이션 엔진, 기존 발주 전략, 적응형 에이전트, 웹 UI가 모두 이 모듈에서
 * 상품 정보를 읽는다. 브라우저(ES 모듈)와 Node.js 테스트에서 그대로 쓸 수 있도록
 * 외부 의존성 없이 작성한다.
 *
 * 단위
 * - unitCost / unitPrice: 원(KRW), 1개 기준 정수
 * - shelfLifeDays: 입고일을 포함해 판매할 수 있는 일수
 *   (1이면 입고 당일까지만 판매 가능하고 당일 마감 후 폐기)
 */

/** @typedef {{ id: string, name: string, unitCost: number, unitPrice: number, shelfLifeDays: number }} Product */

const RAW_PRODUCTS = [
  { id: 'sandwich', name: '샌드위치', unitCost: 3000, unitPrice: 6000, shelfLifeDays: 1 },
  { id: 'bagel', name: '베이글', unitCost: 1800, unitPrice: 4000, shelfLifeDays: 2 },
  { id: 'cake', name: '조각 케이크', unitCost: 3500, unitPrice: 7000, shelfLifeDays: 3 },
  { id: 'pudding', name: '푸딩', unitCost: 1500, unitPrice: 4000, shelfLifeDays: 5 },
  { id: 'cookie', name: '쿠키', unitCost: 1000, unitPrice: 2800, shelfLifeDays: 7 },
];

/**
 * 상품 하나의 설정이 올바른지 검사한다.
 * @param {unknown} product
 * @returns {string[]} 오류 메시지 목록 (비어 있으면 정상)
 */
export function validateProduct(product) {
  const errors = [];
  if (product === null || typeof product !== 'object') {
    return ['상품은 객체여야 합니다.'];
  }
  const p = /** @type {Record<string, unknown>} */ (product);
  const label = typeof p.id === 'string' && p.id ? p.id : '(id 없음)';

  if (typeof p.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(p.id)) {
    errors.push(`${label}: id는 영문 소문자로 시작하는 문자열이어야 합니다.`);
  }
  if (typeof p.name !== 'string' || p.name.trim() === '') {
    errors.push(`${label}: name은 비어 있지 않은 문자열이어야 합니다.`);
  }
  for (const key of ['unitCost', 'unitPrice', 'shelfLifeDays']) {
    const v = p[key];
    if (!Number.isInteger(v) || /** @type {number} */ (v) <= 0) {
      errors.push(`${label}: ${key}는 양의 정수여야 합니다.`);
    }
  }
  if (
    Number.isInteger(p.unitCost) &&
    Number.isInteger(p.unitPrice) &&
    /** @type {number} */ (p.unitPrice) <= /** @type {number} */ (p.unitCost)
  ) {
    errors.push(`${label}: 판매가(unitPrice)는 매입가(unitCost)보다 커야 합니다.`);
  }
  return errors;
}

/**
 * 상품 목록 전체를 검사한다. 개별 검사에 더해 id 중복도 확인한다.
 * @param {unknown} products
 * @returns {string[]}
 */
export function validateProductCatalog(products) {
  if (!Array.isArray(products) || products.length === 0) {
    return ['상품 목록은 비어 있지 않은 배열이어야 합니다.'];
  }
  const errors = products.flatMap(validateProduct);
  const seen = new Set();
  for (const p of products) {
    if (p && typeof p === 'object' && typeof p.id === 'string') {
      if (seen.has(p.id)) errors.push(`${p.id}: id가 중복되었습니다.`);
      seen.add(p.id);
    }
  }
  return errors;
}

const catalogErrors = validateProductCatalog(RAW_PRODUCTS);
if (catalogErrors.length > 0) {
  throw new Error(`상품 설정 오류:\n${catalogErrors.join('\n')}`);
}

/** 읽기 전용 상품 목록 (표시 순서 유지) @type {ReadonlyArray<Readonly<Product>>} */
export const PRODUCTS = Object.freeze(RAW_PRODUCTS.map((p) => Object.freeze({ ...p })));

/** 상품 id 목록 @type {ReadonlyArray<string>} */
export const PRODUCT_IDS = Object.freeze(PRODUCTS.map((p) => p.id));

const PRODUCT_MAP = new Map(PRODUCTS.map((p) => [p.id, p]));

/**
 * id로 상품을 찾는다. 없으면 예외를 던진다.
 * @param {string} id
 * @returns {Readonly<Product>}
 */
export function getProduct(id) {
  const product = PRODUCT_MAP.get(id);
  if (!product) throw new Error(`알 수 없는 상품 id: ${id}`);
  return product;
}

/** @param {string} id */
export function hasProduct(id) {
  return PRODUCT_MAP.has(id);
}

/**
 * 1개당 정가 판매 이익(판매가 - 매입가)
 * @param {string} id
 */
export function getUnitMargin(id) {
  const p = getProduct(id);
  return p.unitPrice - p.unitCost;
}

/**
 * 정가 대비 마진율(0~1)
 * @param {string} id
 */
export function getMarginRate(id) {
  const p = getProduct(id);
  return (p.unitPrice - p.unitCost) / p.unitPrice;
}
