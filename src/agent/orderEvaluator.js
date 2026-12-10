/**
 * 적응형 에이전트의 발주 후보 평가 (기대이익 최대화, 순수 계산)
 *
 * 결정 시점 t에 발주한 q개는 다음 날 a = t + 1에 입고되어 a일부터 만료일 a + 보관기한 − 1까지 팔 수 있다.
 * 후보 q = 0, 1, …, Q마다 "이번 결정이 바꾸는 기대이익"을 계산하고 가장 큰 후보를 고른다.
 *
 *   J(q) = Σ_d P(D_a = d) · [ p · 새 묶음의 a일 판매량(q, d) + c · E_X[ 새 묶음의 이후 판매량(q, d, X) ] ] − c · q
 *
 *   - p: 판매가, c: 매입가, D_a: a일 매장 수요(학습한 예측 분포), G_a: a일 납품 단체 주문(확정)
 *   - a일 판매 순서는 운영 엔진과 같다: 단체 주문 → 매장 고객, 각각 FIFO(먼저 입고된 묶음부터).
 *     그래서 a일 총수요 T = G_a + d는 기존 재고(입고 순서대로)부터 쓰고, 남은 수요 R = max(0, T − 기존 재고)만 새 묶음에서 팔린다.
 *     새 묶음의 a일 판매량 = min(q, R)
 *   - 새 묶음의 남은 수량 n = q − min(q, R)은 a + 1일 ~ min(새 묶음 만료일 E, 운영 마지막 날 T)에 팔릴 수 있다.
 *     그 기간의 총수요 X = (학습한 매장 수요 합 W) + (이미 접수된 단체 주문 합 G_후)의 분포로
 *       이후 판매량 = E[min(n, (X − O)⁺)],  O = a일 뒤에도 남는 기존 재고(새 묶음보다 먼저 팔리는 수량)
 *     W는 날짜별 예측의 평균·분산을 더한 정규분포를 이산화하고, 확정된 G_후는 불확실성 없이 그만큼 분포를 옮긴다
 *     (X < G_후일 확률 0. futureDemandDistribution).
 *     이렇게 나중에 팔리는 1개는 그날 새로 사야 할 1개를 대신하므로 매입가 c만큼의 가치로 센다(추정 가치, 판단용).
 *     그 기간에 팔리지 못할 수량(예상 미판매)은 가치 0이다. 미판매는 둘로 나눠 기록만 한다(J에는 영향 없음).
 *       E ≤ T: 만료일 마감 때 폐기 → 예상 폐기 (E = T이면 마지막 날 마감 때 폐기되는 기존 규칙과 같다)
 *       E > T: 운영 종료 때 만료되지 않은 채 남음 → 예상 종료 재고 (폐기가 아니다. 지표처럼 잔존가치 0)
 *   - 이미 매입한 기존 재고의 비용은 매몰 비용이라 J에 넣지 않는다. 기존 재고는 새 묶음보다 먼저 팔리는 수량으로만 영향을 준다.
 *   - 이 추정 가치는 발주 판단에만 쓰고, 실제 운영이익 지표(매출 − 매입 비용)에는 넣지 않는다.
 *
 * 후보 범위: 0 ~ min(1000, R의 최댓값 + X의 최댓값). 그보다 많이 사면 어떤 경우에도 팔 수 없어 J가 줄어든다.
 * 같은 점수의 후보가 여럿이면 가장 적은 수량을 고른다(재고 위험이 작은 쪽): 작은 수량부터 보며,
 * 지금까지의 최선보다 기대이익이 10⁻⁶원을 넘게 클 때만 바꾼다. 그래서 0개는 "어떤 후보도 0개보다 기대이익이
 * 10⁻⁶원을 넘게 크지 않을 때" 선택된다.
 * 이 평가는 그날 결정 하나에 대한 근사 기대이익을 최대화한다(근시안적). 운영 기간 전체의 최적 발주 계획을 보장하지 않는다.
 *
 * 근사와 한계
 * - 이후 기간의 매장 수요는 날짜별 예측의 평균·분산을 더한 정규분포로 근사한다(날짜 간 독립 가정).
 * - 이산화한 분포의 기댓값은 모형 평균과 조금 다를 수 있다(0 아래 확률을 0개에 모으므로 평균이 작을수록 커진다).
 * - O는 a일에 만료되지 않는 기존 재고 전부로 둔다. 그 일부가 이후에 먼저 만료되면 실제로는 새 묶음이 더 팔릴 수 있다(보수적).
 * - 아직 접수되지 않은 미래 단체 주문은 0으로 본다(보수적).
 */
import { MAX_ORDER_QUANTITY } from '../sim/decision.js';
import { discreteNormal, prefixAt, survivalPrefix } from './distribution.js';

/** 같은 점수로 보는 기대이익 차이(원) */
export const SCORE_TOLERANCE = 1e-6;

/**
 * @param {{
 *   price: number, cost: number, arrivalDay: number,
 *   expiryDay: number,                                              // 새 묶음 만료일 = arrivalDay + 보관기한 − 1
 *   lastDay: number,                                                // 운영 마지막 날
 *   lots: ReadonlyArray<{ expiryDay: number, quantity: number }>,  // a일에 팔 수 있는 기존 재고 (FIFO 순서)
 *   groupDemand: number,                                            // a일 납품 단체 주문
 *   demand: { pmf: number[] },                                      // a일 매장 수요 분포
 *   future: { pmf: number[] } | null,                               // 새 묶음의 이후 판매 기간 총수요 분포 (없으면 null)
 * }} input
 */
export function evaluateOrderCandidates({ price, cost, arrivalDay, expiryDay, lastDay, lots, groupDemand, demand, future }) {
  if (!Number.isInteger(arrivalDay) || !Number.isInteger(expiryDay) || !Number.isInteger(lastDay) || expiryDay < arrivalDay || lastDay < arrivalDay) {
    throw new RangeError(`입고일·만료일·운영 마지막 날이 올바르지 않습니다: ${arrivalDay}, ${expiryDay}, ${lastDay}`);
  }
  // 새 묶음의 미판매분: 만료일이 운영 기간 안이면 폐기, 운영 종료 뒤면 종료 재고
  const unsoldIsWaste = expiryDay <= lastDay;
  const oldStock = lots.reduce((s, l) => s + l.quantity, 0);
  const prefix = future ? survivalPrefix(future.pmf) : [0];
  const futureMax = future ? future.pmf.length - 1 : 0;

  // a일 매장 수요 d마다: 새 묶음에 남는 수요 R(d), a일 뒤에도 남는 기존 재고 O(d)
  const scenarios = demand.pmf.map((probability, d) => {
    let need = groupDemand + d;
    let carried = 0;
    for (const lot of lots) {
      const used = Math.min(lot.quantity, need);
      need -= used;
      if (lot.expiryDay > arrivalDay) carried += lot.quantity - used;
    }
    return { probability, remaining: need, carried };
  });
  const maxRemaining = Math.max(0, groupDemand + demand.pmf.length - 1 - oldStock);
  const upper = Math.min(MAX_ORDER_QUANTITY, maxRemaining + futureMax);

  const candidates = [];
  for (let q = 0; q <= upper; q++) {
    let soldOnArrival = 0;
    let soldLater = 0;
    for (const s of scenarios) {
      if (s.probability === 0) continue;
      const sold = Math.min(q, s.remaining);
      const left = q - sold;
      const later = left > 0 ? prefixAt(prefix, s.carried + left) - prefixAt(prefix, s.carried) : 0;
      soldOnArrival += s.probability * sold;
      soldLater += s.probability * later;
    }
    const expectedProfit = price * soldOnArrival + cost * soldLater - cost * q;
    // 부동소수점 오차로 아주 작은 음수가 되는 것을 막는다(판단·지표에는 쓰지 않는 기록용 값).
    const expectedUnsold = Math.max(0, q - soldOnArrival - soldLater);
    candidates.push({
      quantity: q,
      expectedProfit,
      soldOnArrival,
      soldLater,
      expectedUnsold,
      expectedWaste: unsoldIsWaste ? expectedUnsold : 0,
      expectedEndingStock: unsoldIsWaste ? 0 : expectedUnsold,
    });
  }

  let best = candidates[0];
  for (const c of candidates) if (c.expectedProfit > best.expectedProfit + SCORE_TOLERANCE) best = c;
  return {
    best,
    candidates,
    range: { min: 0, max: upper },
    oldStock,
    expectedOldCarried: scenarios.reduce((s, x) => s + x.probability * x.carried, 0),
  };
}

/**
 * 이후 판매 기간 총수요 X = W + G의 분포.
 *   W: 매장 수요 합. 날짜별 예측 평균·분산을 더한 정규분포(날짜 간 독립 가정)를 이산화한다: W ~ 이산화 N(Σ평균, √Σ분산)
 *   G: 이미 접수된 단체 주문 합(확정 수량). 불확실성이 없으므로 W의 분포를 G만큼 옮긴다: P(X = G + k) = P(W = k)
 * 그래서 P(X < G) = 0이고, 지지 범위는 G ~ G + W 최댓값, 확률 합은 W와 같이 1이다. G = 0이면 W의 분포 그대로다.
 * days가 비어 있으면 null(이후 판매 기간 없음: 보관기한 1일이거나 운영 마지막 날).
 * @param {ReadonlyArray<{ groupDemand: number, mean: number, sd: number }>} days
 * @returns {{ mean: number, sd: number, groupDemand: number, walkInMean: number, pmf: number[] } | null}
 *   mean = 모형 평균(Σ매장 평균 + G). 이산화한 pmf의 기댓값과는 조금 다를 수 있다.
 */
export function futureDemandDistribution(days) {
  if (days.length === 0) return null;
  const group = days.reduce((s, d) => s + d.groupDemand, 0);
  if (!Number.isInteger(group) || group < 0) {
    throw new RangeError(`단체 주문 수량은 0 이상의 정수여야 합니다: ${group}`);
  }
  const walkInMean = days.reduce((s, d) => s + d.mean, 0);
  const walkIn = discreteNormal(walkInMean, Math.sqrt(days.reduce((s, d) => s + d.sd ** 2, 0)));
  const pmf = group === 0 ? walkIn.pmf : [...new Array(group).fill(0), ...walkIn.pmf];
  return { mean: walkInMean + group, sd: walkIn.sd, groupDemand: group, walkInMean, pmf };
}

