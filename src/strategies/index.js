/**
 * 기존 발주 전략 3종 (적응형 에이전트의 비교 대상)
 *
 * 기본 파라미터: 발주 계수 1.15(세 전략 공통), 이동평균 기간 7일.
 * 이 값은 초기 설계 가정이며 최적값이 아니다. 반복 실험 단계에서 파라미터 선정용 시드와
 * 최종 평가용 시드를 나눠 검토한다(docs/ARCHITECTURE.md "공정한 비교와 파라미터 관리").
 */
import { assertOptions } from './common.js';
import { createFixedOrderStrategy } from './fixedOrder.js';
import { createMovingAverageStrategy } from './movingAverage.js';
import { createTargetStockStrategy } from './targetStock.js';

export { createFixedOrderStrategy, fixedOrderStrategy } from './fixedOrder.js';
export { createTargetStockStrategy, targetStockStrategy } from './targetStock.js';
export { createMovingAverageStrategy, movingAverageStrategy } from './movingAverage.js';

/**
 * 비교용 기존 전략 3종의 정의를 만든다. 파라미터를 주지 않으면 기본값을 쓴다.
 * @param {{ fixedOrder?: object, targetStock?: object, movingAverage?: object }} [params] 전략별 설정
 */
export function createBaselineStrategies(params = {}) {
  assertOptions(params, ['fixedOrder', 'targetStock', 'movingAverage'], '기존 전략 목록');
  return Object.freeze([
    createFixedOrderStrategy(params.fixedOrder),
    createTargetStockStrategy(params.targetStock),
    createMovingAverageStrategy(params.movingAverage),
  ]);
}
