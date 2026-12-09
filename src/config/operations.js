/**
 * 운영 공개 설정: 개업 전 초기 참고 판매량
 *
 * 개업 전에는 판매 기록이 없으므로, 모든 발주 전략과 적응형 에이전트가 똑같이 받는
 * 상품별 "개업 전 참고 판매량"(하루 개수)을 여기에 공개 설정으로 둔다.
 *
 * 이 값은 비공개 수요 모델(src/sim/demandModel.js)이나 시뮬레이션 결과에서 계산하지 않는다.
 * 가상 카페 사장이 개업 전에 세운 운영 계획(예상 방문 고객 수 × 상품별 구매 비율)이라는
 * 별도의 가정에서 만든다. 실제 수요와 차이가 나는 것은 의도된 것이다(개업 전 추정에는 오차가 있다).
 * 모든 전략이 같은 값에서 출발하므로 비교의 공정성은 유지된다.
 *
 * 이 값은 실제 통계가 아닌 공통 가정값이다. 설계 과정에서 비공개 수요 모델의 수치를 이미 본 상태에서
 * 정했으므로, 수요 모델과 완전히 독립적으로 선정했다고 주장하지 않는다.
 * 값을 바꿨을 때 결과가 얼마나 달라지는지(민감도)는 추후 반복 실험 단계에서 확인한다.
 */
import { PRODUCT_IDS } from './products.js';

/**
 * 개업 전 운영 계획 (가정)
 * - expectedDailyVisitors: 하루 예상 방문 고객 수. 대학가 소형 카페가 평일에 음료 손님을 포함해
 *   약 120명을 받는다고 가정했다.
 * - purchaseRates: 방문 고객 중 각 상품을 1개 사는 비율.
 *   - 샌드위치 15%: 점심 식사 대용으로 가장 많이 팔릴 것으로 예상
 *   - 쿠키 18%: 음료와 함께 사는 저가 간식
 *   - 베이글 10%: 아침 식사 대용, 샌드위치보다 적게 예상
 *   - 푸딩 7%: 디저트
 *   - 조각 케이크 5%: 가장 비싼 디저트라 가장 적게 예상
 */
export const OPENING_PLAN = Object.freeze({
  expectedDailyVisitors: 120,
  purchaseRates: Object.freeze({
    sandwich: 0.15,
    bagel: 0.1,
    cake: 0.05,
    pudding: 0.07,
    cookie: 0.18,
  }),
});

/**
 * 상품별 개업 전 참고 판매량(하루 개수) = round(예상 방문 고객 수 × 구매 비율)
 * sandwich 18, bagel 12, cake 6, pudding 8, cookie 22
 * @type {Readonly<Record<string, number>>}
 */
export const OPENING_REFERENCE_SALES = Object.freeze(
  Object.fromEntries(
    PRODUCT_IDS.map((id) => [id, Math.round(OPENING_PLAN.expectedDailyVisitors * OPENING_PLAN.purchaseRates[id])]),
  ),
);

function assertOpeningReference() {
  const errors = [];
  for (const id of PRODUCT_IDS) {
    const rate = OPENING_PLAN.purchaseRates[id];
    if (!(typeof rate === 'number' && rate > 0 && rate < 1)) errors.push(`${id}: 구매 비율은 0과 1 사이여야 합니다.`);
    if (!(Number.isInteger(OPENING_REFERENCE_SALES[id]) && OPENING_REFERENCE_SALES[id] > 0)) {
      errors.push(`${id}: 참고 판매량은 양의 정수여야 합니다.`);
    }
  }
  const extra = Object.keys(OPENING_PLAN.purchaseRates).filter((id) => !PRODUCT_IDS.includes(id));
  if (extra.length) errors.push(`알 수 없는 상품: ${extra.join(', ')}`);
  if (errors.length) throw new Error(`운영 설정 오류:\n${errors.join('\n')}`);
}
assertOpeningReference();
