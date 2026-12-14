/**
 * 반복 실험 실행기 (평가 도구 전용: 실제 수요를 쓰는 시나리오를 만들므로 전략·에이전트는 import하지 않는다)
 *
 * runExperiment({ durationDays, seeds, purpose, conditions, … })
 *   - 시드마다 시나리오를 한 번 만들어(깊게 고정된 객체) 모든 실행 조건이 같은 시나리오를 재사용한다.
 *   - 실행 조건마다 runSimulation을 새로 부른다. 엔진이 실행마다 전략 정의의 create()를 새로 불러
 *     전략 인스턴스·재고·학습 상태를 따로 만들므로, 시나리오 재사용으로 상태가 섞이지 않는다.
 *   - 일별 로그 전체는 보관하지 않고, 실행마다 집계에 필요한 요약(summarizeRun)과 지문(fingerprint.js)만 남긴다.
 *     지문: 시드마다 시나리오 전체의 지문, 실행마다 운영 결과 전체(일별 기록, 발주량·이유·예측값, 할인율·이유,
 *     공개 기록, 성과 지표)의 지문. 재실행 결과와 비교하면 요약에 드러나지 않는 차이(예: 이유 문장)도 찾는다.
 *   - 실제 실행 횟수(executionCount = 시드 수 × 조건 수)와 만든 시나리오 수를 기록한다.
 *   - 같은 설정이면 결과가 완전히 같다(난수는 시나리오 생성에만 있고, 전략·에이전트는 결정론적).
 *
 * 이 모듈은 Node 전용 기능(파일 쓰기, 프로세스)을 쓰지 않는다. 파일 출력은 scripts/experiment/에 있다.
 */
import { DURATION_OPTIONS } from '../config/simulation.js';
import { PRODUCT_IDS } from '../config/products.js';
import { generateScenario } from '../sim/scenario.js';
import { runSimulation } from '../sim/engine.js';
import { actualTotalDemand, forecastsByArrivalDay } from '../sim/forecastAccuracy.js';
import { assertSeedList } from './seeds.js';
import { fingerprint } from './fingerprint.js';

/** 예측 오차 비교 구간 (제안서 기준): 처음 7일, 마지막 30일 */
export const EARLY_DAYS = 7;
export const LATE_DAYS = 30;

/** 실행 요약에 남기는 상품별·전체 수량·금액 항목 */
export const RUN_TOTAL_KEYS = Object.freeze([
  'operatingProfit',
  'revenue',
  'purchaseCost',
  'orderedQuantity',
  'receivedQuantity',
  'soldQuantity',
  'fullPriceSoldQuantity',
  'walkInSoldQuantity',
  'groupDeliveredQuantity',
  'groupOrderedQuantity',
  'discountSoldQuantity',
  'discountRevenue',
  'disposedQuantity',
  'totalDemand',
  'unmetDemand',
  'stockoutDays',
  'endingStock',
]);

const CONDITION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * 예측 오차 합계: fromDay ~ toDay(양 끝 포함)의 |예측 − 실제 정가 총수요| 합과 유효·누락 건수.
 * forecastAccuracy.computeForecastErrors와 같은 정의이며, 여러 시드를 건수로 가중 합산하려고 합계를 그대로 남긴다.
 */
export function forecastErrorSums(result, fromDay, toDay) {
  const forecasts = forecastsByArrivalDay(result);
  const byProduct = {};
  let absErrorSum = 0;
  let count = 0;
  let missing = 0;
  for (const id of PRODUCT_IDS) {
    const p = { absErrorSum: 0, count: 0, missing: 0 };
    for (let day = fromDay; day <= toDay; day++) {
      const f = forecasts.get(day)?.forecasts[id];
      if (f === null || f === undefined) {
        p.missing += 1;
        continue;
      }
      p.absErrorSum += Math.abs(f - actualTotalDemand(result.dailyLog[day], id));
      p.count += 1;
    }
    byProduct[id] = Object.freeze(p);
    absErrorSum += p.absErrorSum;
    count += p.count;
    missing += p.missing;
  }
  return Object.freeze({ fromDay, toDay, absErrorSum, count, missing, byProduct: Object.freeze(byProduct) });
}

function pickTotals(metricsGroup, discountGroup) {
  const out = {};
  for (const k of RUN_TOTAL_KEYS) {
    out[k] = k === 'discountRevenue' ? discountGroup.discountRevenue : metricsGroup[k];
  }
  out.expiringQuantity = discountGroup.expiringQuantity;
  out.discountDecisionDays = discountGroup.discountDecisionDays;
  out.discountDays = discountGroup.discountDays;
  return Object.freeze(out);
}

const hasReason = (r) => typeof r === 'string' && r.trim() !== '';
const isEntry = (e) => e !== null && typeof e === 'object';

/**
 * 결정 이유 기록 점검 (AC5 근거). 실제로 남은 기록만 세면 기록이 통째로 빠졌을 때 분모도 같이 줄어드므로,
 * 실행 조건에서 정해지는 예상 건수(expected), 실제로 있는 기록 수(recorded), 이유가 있는 기록 수(withReason)를 나눈다.
 *
 * 발주: 개업 전 결정 1번 + 0 ~ (마지막 날 − 1)일차 결정. 마지막 운영일에는 다음 날 발주가 없다(정상).
 *       예상 = 운영 기간 × 상품 수 (60일 → 300). 마지막 날에 발주 기록이 있으면 unexpectedOrderDecisions로 센다.
 * 할인: 실행 조건이 할인을 켰고 전략 인스턴스가 만들어진 시점에 할인 결정을 지원할 때(discountExpected) 모든 운영일 × 상품.
 *       만료 예정 재고가 없는 상품의 0% 결정도 포함한다. 일별 기록의 supported 값을 믿지 않고 실행 조건으로 예상 건수를 정한다.
 *       할인을 끈 실행이나 할인 미지원 전략은 예상 0건(정상 제외).
 * 운영 성과 지표의 할인 판단 일수(discountDecisionDays)와는 별개의 점검 건수다.
 */
export function decisionRecordCounts(result, { durationDays, discountExpected }) {
  const P = PRODUCT_IDS.length;
  const log = result.dailyLog;
  const orderSlots = [result.preOpening?.decision, ...log.slice(0, durationDays - 1).map((d) => d?.decision)];
  let orderRecorded = 0;
  let ordersWithReason = 0;
  for (const d of orderSlots) {
    for (const id of PRODUCT_IDS) {
      const e = isEntry(d) && isEntry(d.orders) ? d.orders[id] : undefined;
      if (!isEntry(e)) continue;
      orderRecorded += 1;
      if (hasReason(e.reason)) ordersWithReason += 1;
    }
  }
  const last = log[durationDays - 1];
  const unexpectedOrderDecisions = last && last.decision !== null && last.decision !== undefined ? 1 : 0;
  let discountRecorded = 0;
  let discountsWithReason = 0;
  if (discountExpected) {
    for (let day = 0; day < durationDays; day++) {
      const disc = log[day]?.discount;
      if (!isEntry(disc) || disc.enabled !== true || disc.supported !== true || !isEntry(disc.decision)) continue;
      for (const id of PRODUCT_IDS) {
        const e = disc.decision[id];
        if (!isEntry(e)) continue;
        discountRecorded += 1;
        if (hasReason(e.reason)) discountsWithReason += 1;
      }
    }
  }
  return Object.freeze({
    orderDecisionsExpected: durationDays * P,
    orderDecisionsRecorded: orderRecorded,
    ordersWithReason,
    unexpectedOrderDecisions,
    discountDecisionsExpected: discountExpected ? durationDays * P : 0,
    discountDecisionsRecorded: discountRecorded,
    discountsWithReason,
  });
}

/**
 * runSimulation 결과 하나를 집계용 요약으로 줄인다(일별 로그 제외).
 * @param {object} result runSimulation 결과
 * @param {string} seed
 * @param {{ durationDays: number, discountExpected: boolean }} expectations 실행 조건에서 정해지는 예상값
 *   (운영 기간, 할인 결정 기록이 있어야 하는지). 결과 기록에서 거꾸로 추정하지 않는다.
 */
export function summarizeRun(result, seed, { durationDays, discountExpected } = {}) {
  if (!DURATION_OPTIONS.includes(durationDays)) throw new RangeError(`예상 운영 기간이 필요합니다(30, 60, 90): ${String(durationDays)}`);
  if (typeof discountExpected !== 'boolean') throw new TypeError('discountExpected(할인 결정 기록 예상 여부)는 true 또는 false여야 합니다.');
  const n = result.dailyLog.length;
  if (n !== durationDays) throw new RangeError(`운영 기록 일수(${n})가 실행 조건의 운영 기간(${durationDays})과 다릅니다.`);
  if (n < Math.max(EARLY_DAYS, LATE_DAYS)) throw new RangeError(`예측 오차 비교에는 ${Math.max(EARLY_DAYS, LATE_DAYS)}일 이상 운영이 필요합니다: ${n}일`);
  const m = result.metrics;
  return Object.freeze({
    seed,
    durationDays: n,
    closingDiscount: result.closingDiscount === true,
    totals: pickTotals(m.total, m.discount.total),
    byProduct: Object.freeze(Object.fromEntries(PRODUCT_IDS.map((id) => [id, pickTotals(m.byProduct[id], m.discount.byProduct[id])]))),
    forecast: Object.freeze({
      early: forecastErrorSums(result, 0, EARLY_DAYS - 1),
      late: forecastErrorSums(result, n - LATE_DAYS, n - 1),
    }),
    reasons: decisionRecordCounts(result, { durationDays, discountExpected }),
  });
}

/** 실행 조건 목록 검사 */
function assertConditions(conditions) {
  if (!Array.isArray(conditions) || conditions.length === 0) throw new TypeError('실행 조건은 1개 이상의 배열이어야 합니다.');
  const keys = new Set();
  for (let i = 0; i < conditions.length; i++) {
    if (!(i in conditions)) throw new TypeError(`실행 조건 ${i}번째 항목이 비어 있습니다(희소 배열).`);
    const c = conditions[i];
    if (c === null || typeof c !== 'object' || Array.isArray(c)) throw new TypeError(`실행 조건 ${i}번째 항목은 객체여야 합니다.`);
    const extra = Object.keys(c).filter((k) => !['key', 'strategy', 'closingDiscount'].includes(k));
    if (extra.length) throw new TypeError(`실행 조건 ${i}번째에 알 수 없는 항목: ${extra.join(', ')}`);
    if (typeof c.key !== 'string' || !CONDITION_KEY_PATTERN.test(c.key)) throw new TypeError(`실행 조건 키 형식 오류: ${String(c.key)}`);
    if (keys.has(c.key)) throw new RangeError(`실행 조건 키가 중복되었습니다: ${c.key}`);
    keys.add(c.key);
    if (c.strategy === null || typeof c.strategy !== 'object' || typeof c.strategy.create !== 'function') {
      throw new TypeError(`실행 조건 ${c.key}: 전략 정의(create 함수)가 필요합니다.`);
    }
    if (typeof c.closingDiscount !== 'boolean') throw new TypeError(`실행 조건 ${c.key}: closingDiscount는 true 또는 false여야 합니다.`);
  }
}

/**
 * 여러 시드 × 실행 조건을 운영하고 실행 요약을 모은다.
 * @param {{
 *   durationDays: number,
 *   seeds: string[],
 *   purpose: 'development' | 'tuning' | 'evaluation' | 'test',
 *   conditions: { key: string, strategy: object, closingDiscount: boolean }[],
 *   allowEvaluationSeeds?: boolean,
 *   generate?: (options: { seed: string, durationDays: number }) => object,
 *   onProgress?: (info: { done: number, total: number, seed: string, key: string }) => void,
 * }} options
 */
export function runExperiment({ durationDays, seeds, purpose, conditions, allowEvaluationSeeds = false, generate = generateScenario, onProgress } = {}) {
  if (!DURATION_OPTIONS.includes(durationDays)) throw new RangeError(`운영 기간은 ${DURATION_OPTIONS.join(', ')}일 중 하나여야 합니다: ${String(durationDays)}`);
  const seedList = assertSeedList(seeds, { purpose, allowEvaluationSeeds });
  assertConditions(conditions);
  if (typeof generate !== 'function') throw new TypeError('generate는 함수여야 합니다.');
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('onProgress는 함수여야 합니다.');

  const total = seedList.length * conditions.length;
  const runs = Object.fromEntries(conditions.map((c) => [c.key, []]));
  let executionCount = 0;
  let scenarioCount = 0;
  const scenarioFingerprints = {};
  for (const seed of seedList) {
    const scenario = generate({ seed, durationDays });
    scenarioCount += 1;
    const scenarioFingerprint = fingerprint(scenario);
    scenarioFingerprints[seed] = scenarioFingerprint;
    for (const c of conditions) {
      // 할인 결정 지원 여부는 전략 인스턴스를 만든 직후(운영 시작 전)에 정한다.
      // 운영 기록의 supported 값이나 실행이 끝난 뒤의 인스턴스 상태를 보지 않으므로, 실행 중에 할인 결정을 버린 전략도 기록 누락으로 드러난다.
      let supportsDiscounts = false;
      const strategy = Object.freeze({
        ...c.strategy,
        create() {
          const instance = c.strategy.create();
          supportsDiscounts = typeof instance?.decideDiscounts === 'function';
          return instance;
        },
      });
      const result = runSimulation({ scenario, strategy, closingDiscount: c.closingDiscount });
      executionCount += 1;
      const discountExpected = c.closingDiscount && supportsDiscounts;
      runs[c.key].push(
        Object.freeze({
          ...summarizeRun(result, seed, { durationDays, discountExpected }),
          fingerprints: Object.freeze({ scenario: scenarioFingerprint, result: fingerprint(result) }),
        }),
      );
      onProgress?.({ done: executionCount, total, seed, key: c.key });
    }
  }
  return Object.freeze({
    durationDays,
    purpose,
    seeds: seedList,
    conditions: Object.freeze(
      conditions.map((c) =>
        Object.freeze({ key: c.key, strategyId: c.strategy.id, params: c.strategy.params ?? null, closingDiscount: c.closingDiscount }),
      ),
    ),
    runs: Object.freeze(Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, Object.freeze(v)]))),
    executionCount,
    scenarioCount,
    scenarioFingerprints: Object.freeze(scenarioFingerprints),
  });
}
