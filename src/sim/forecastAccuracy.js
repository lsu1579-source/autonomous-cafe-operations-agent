/**
 * 수요 예측 정확도 평가 (평가자 전용)
 *
 * 운영 결과(runSimulation의 결과)에 기록된 발주 결정의 forecast를 실제 총수요와 비교한다.
 * 실제 수요를 쓰므로 평가자만 쓴다. 전략과 에이전트는 이 모듈을 import하지 않는다
 * (tests/agentIntegration.test.js의 import 허용 목록 검사). 예측 오차는 전략에 넘기지 않는다.
 *
 * 정의
 * - 예측 대상: 상품별 다음 날 정가 총수요. 결정 날짜가 아니라 그 결정의 arrivalDay(= 결정일 + 1)에 연결한다.
 *   개업 전(-1일차) 발주의 forecast는 0일차, d일차 결정의 forecast는 d + 1일차 예측이다.
 * - 실제값: 그날의 실제 총수요 = 실제 매장 수요 + 그날 납품할 단체 주문 수량(운영 기록의 단체 주문 수량 합).
 *   forecast의 단체 주문 정의(납품일이 arrivalDay인 접수 주문)와 같은 기준이다.
 * - 절대 오차 = |forecast − 실제 총수요|, 평균 절대 오차(MAE) = 절대 오차의 평균
 * - 예측값 0은 유효한 예측이다. forecast가 null(예측 없음)이면 오차를 계산하지 않고 missing으로 센다
 *   (누락을 0으로 바꿔 평가하지 않는다). 유효한 예측이 하나도 없으면 MAE는 null이다.
 * - 전체 MAE는 기간 안 (상품, 날짜) 쌍 전체의 평균이다(상품별 MAE의 단순 평균이 아니다).
 */
import { PRODUCT_IDS } from '../config/products.js';

/**
 * 결과의 모든 발주 결정을 arrivalDay 기준으로 모은다.
 * @returns {Map<number, { decisionDay: number, forecasts: Record<string, number | null> }>}
 */
export function forecastsByArrivalDay(result) {
  const decisions = [result.preOpening.decision, ...result.dailyLog.map((d) => d.decision)].filter(Boolean);
  const map = new Map();
  for (const decision of decisions) {
    if (map.has(decision.arrivalDay)) throw new Error(`${decision.arrivalDay}일차 예측이 두 번 기록되었습니다.`);
    map.set(decision.arrivalDay, {
      decisionDay: decision.day,
      forecasts: Object.fromEntries(PRODUCT_IDS.map((id) => [id, decision.orders[id].forecast])),
    });
  }
  return map;
}

/** 운영 기록 하루치의 실제 총수요 = 실제 매장 수요 + 그날 납품할 단체 주문 수량 */
export function actualTotalDemand(dayLog, productId) {
  const group = dayLog.groupOrders.filter((g) => g.productId === productId).reduce((s, g) => s + g.quantity, 0);
  return dayLog.walkIn.demand[productId] + group;
}

/**
 * fromDay ~ toDay(양 끝 포함)의 상품별·전체 MAE
 * @param {object} result runSimulation 결과
 * @param {{ fromDay: number, toDay: number }} range
 */
export function computeForecastErrors(result, { fromDay, toDay }) {
  const lastDay = result.dailyLog.length - 1;
  if (!Number.isInteger(fromDay) || !Number.isInteger(toDay) || fromDay < 0 || toDay > lastDay || fromDay > toDay) {
    throw new RangeError(`평가 기간은 0 ~ ${lastDay}일 안이어야 합니다: ${fromDay} ~ ${toDay}`);
  }
  const forecasts = forecastsByArrivalDay(result);
  const byProduct = {};
  let totalError = 0;
  let totalCount = 0;
  let totalMissing = 0;
  for (const id of PRODUCT_IDS) {
    let error = 0;
    let count = 0;
    let missing = 0;
    for (let day = fromDay; day <= toDay; day++) {
      const forecast = forecasts.get(day)?.forecasts[id];
      if (forecast === null || forecast === undefined) {
        missing += 1;
        continue;
      }
      error += Math.abs(forecast - actualTotalDemand(result.dailyLog[day], id));
      count += 1;
    }
    byProduct[id] = { mae: count ? error / count : null, count, missing };
    totalError += error;
    totalCount += count;
    totalMissing += missing;
  }
  return {
    fromDay,
    toDay,
    byProduct,
    overall: { mae: totalCount ? totalError / totalCount : null, count: totalCount, missing: totalMissing },
  };
}

/**
 * 학습 초기와 후기의 예측 오차 비교: 최초 earlyDays일(0 ~ earlyDays − 1)과 마지막 lateDays일.
 * 기본값은 제안서 기준(최초 7일, 마지막 30일). 60일 운영이면 0~6일차와 30~59일차다.
 * improvement = (초기 MAE − 후기 MAE) / 초기 MAE (양수면 후기 오차가 작음). 계산할 수 없으면 null.
 */
export function compareForecastPeriods(result, { earlyDays = 7, lateDays = 30 } = {}) {
  const n = result.dailyLog.length;
  if (!(Number.isInteger(earlyDays) && earlyDays >= 1 && Number.isInteger(lateDays) && lateDays >= 1 && earlyDays <= n && lateDays <= n)) {
    throw new RangeError(`비교 기간이 운영 기간(${n}일)을 벗어났습니다: ${earlyDays}, ${lateDays}`);
  }
  const early = computeForecastErrors(result, { fromDay: 0, toDay: earlyDays - 1 });
  const late = computeForecastErrors(result, { fromDay: n - lateDays, toDay: n - 1 });
  const change = (a, b) => (a === null || b === null || a === 0 ? null : (a - b) / a);
  return {
    early,
    late,
    overlapping: earlyDays > n - lateDays,
    improvement: {
      overall: change(early.overall.mae, late.overall.mae),
      byProduct: Object.fromEntries(PRODUCT_IDS.map((id) => [id, change(early.byProduct[id].mae, late.byProduct[id].mae)])),
    },
  };
}
