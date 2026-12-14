/**
 * 개업 전 참고 판매량 민감도 분석용 평가 전용 전략 래퍼 (이번 단계에서는 대규모 실험을 하지 않는다)
 *
 * withScaledReferenceSales(definition, percent)는 전략 정의를 감싸, 발주 context의 공개 항목
 * openingReferenceSales만 모든 상품에 같은 비율(percent %)로 바꾼 새 고정 context를 넘긴다.
 * - 운영 엔진, 수요 모델, 실제 고객 수요, 시나리오는 바꾸지 않는다. 숨은 정보를 더 넘기지도 않는다
 *   (원래 context의 항목을 그대로 복사하고 참고 판매량 값만 바꾼다).
 * - 정수 반올림: 참고 판매량 × percent / 100을 반올림(0.5는 올림), 정수 연산 floor((ref × percent + 50) / 100).
 *   기본 참고 판매량(18, 12, 6, 8, 22) 기준 80% → 14, 10, 5, 6, 18 / 120% → 22, 14, 7, 10, 26.
 *   결과가 0이 되면 거부한다(전략이 0으로 나누는 등의 문제를 막음).
 * - 100%이면 원래 전략과 결정이 완전히 같다(테스트로 확인).
 * - 래퍼 id는 '<원래 id>-ref<percent>'. 할인 결정(decideDiscounts)은 참고 판매량을 쓰지 않으므로 그대로 넘긴다.
 * - 한계: 에이전트의 getTrace 같은 추가 메서드는 감싼 인스턴스에서 노출하지 않는다(실험 집계에는 쓰지 않음).
 */
import { PRODUCT_IDS } from '../config/products.js';

export const REFERENCE_SALES_SENSITIVITY_PERCENTS = Object.freeze([80, 100, 120]);

/** 정수 반올림: floor((ref × percent + 50) / 100) */
export function scaleReferenceSales(referenceSales, percent) {
  if (!Number.isSafeInteger(percent) || percent < 1 || percent > 300) throw new RangeError(`비율은 1 ~ 300 정수(%)여야 합니다: ${String(percent)}`);
  const out = {};
  for (const id of PRODUCT_IDS) {
    const ref = referenceSales[id];
    if (!Number.isSafeInteger(ref) || ref < 0) throw new TypeError(`${id} 참고 판매량 오류: ${String(ref)}`);
    out[id] = Math.floor((ref * percent + 50) / 100);
    if (out[id] < 1) throw new RangeError(`${id} 참고 판매량이 ${percent}%에서 0이 됩니다.`);
  }
  return Object.freeze(out);
}

/**
 * @param {{ id: string, name: string, params?: object, create: Function }} definition
 * @param {number} percent
 */
export function withScaledReferenceSales(definition, percent) {
  if (definition === null || typeof definition !== 'object' || typeof definition.create !== 'function') throw new TypeError('전략 정의가 필요합니다.');
  if (!Number.isSafeInteger(percent) || percent < 1 || percent > 300) throw new RangeError(`비율은 1 ~ 300 정수(%)여야 합니다: ${String(percent)}`);
  return Object.freeze({
    id: `${definition.id}-ref${percent}`,
    name: `${definition.name} (참고 판매량 ${percent}%)`,
    params: definition.params,
    referenceSalesPercent: percent,
    create() {
      const inner = definition.create();
      const instance = {
        decideOrders(context) {
          // 원래 context의 모든 항목을 같은 순서로 복사하고 참고 판매량만 바꾼다.
          const scaled = Object.freeze({ ...context, openingReferenceSales: scaleReferenceSales(context.openingReferenceSales, percent) });
          return inner.decideOrders(scaled);
        },
      };
      // 할인 결정 함수는 있는 그대로 넘긴다(함수가 아니면 엔진이 원래 전략과 똑같이 거부한다).
      if (inner.decideDiscounts !== undefined) {
        instance.decideDiscounts = typeof inner.decideDiscounts === 'function' ? (context) => inner.decideDiscounts(context) : inner.decideDiscounts;
      }
      return instance;
    },
  });
}
