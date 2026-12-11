/**
 * 적응형 에이전트: 수요 학습 · 수요 예측 · 자율 발주 · 자율 마감 할인
 *
 * 매 발주 결정(decideOrders)마다 다음 순서로 움직인다.
 *   1. 관측: 운영 엔진이 넘긴 공개 context만 읽는다(자기 운영 기록, 재고 묶음, 날씨 예보, 학사일정, 접수된 단체 주문).
 *   2. 학습: 아직 배우지 않은 운영 기록(날짜가 마지막으로 배운 날보다 큰 기록)만 배운다. 품절일은 판매량을 수요의 하한으로 보정한다.
 *            (demandLearner.js: 음이항 회귀 + 정규화 사전분포)
 *   3. 예측: 다음 날(arrivalDay)의 요일·공개 날씨 예보·시험기간으로 상품별 매장 수요 분포(평균, 표준편차)를 만든다.
 *   4. 판단: 발주 후보 0 ~ Q개의 기대이익을 계산해 가장 큰 후보를 고른다(orderEvaluator.js).
 *            판매가·매입가, 보관기한, 기존 묶음의 만료일과 FIFO, 단체 주문 우선, 수요 불확실성, 운영 종료일을 반영한다.
 *   5. 실행: 발주량, 예측(forecast = 예상 매장 수요 + 다음 날 납품 단체 주문), 핵심 근거(reason)를 돌려준다.
 *
 * 마감 할인(decideDiscounts, 운영 엔진이 마감 할인을 켠 경우에만 호출): 정가 판매 뒤 당일 만료 예정 재고마다
 *   공개 할인 고객 가정으로 할인율 후보(0~50%)의 기대 할인 매출을 계산해 가장 큰 후보를 고른다(discountEvaluator.js).
 *   할인 결정은 수요 학습과 발주에 영향을 주지 않는다(할인 판매량은 학습하지 않고, 발주 목적함수도 그대로다).
 *
 * 학습 상태는 create()가 만드는 인스턴스 안에만 있다. 시뮬레이션마다 새 인스턴스가 만들어지므로 학습 결과를 공유하지 않는다.
 * 난수를 쓰지 않으므로 같은 초기 조건과 관측에서는 항상 같은 결정을 내린다.
 *
 * 화면 설명용 기록: 인스턴스의 getTrace()는 발주 결정마다 학습 결과(상품별 관측 처리 방식)와 예측·후보 평가 요약을,
 * getDiscountTrace()는 할인 결정마다 상품별 만료 예정 재고·선택 할인율·할인율 후보 평가를 돌려준다.
 * 이 기록은 에이전트 인스턴스의 추가 메서드이며 운영 엔진이 읽지 않는다. 화면은 전략 정의의 create()를 감싸 인스턴스를 받아 두면 읽을 수 있다.
 * (발주 인터페이스 decideOrders는 6단계와 같다. 마감 할인을 위해 운영 엔진과 공통 인터페이스에 선택 함수 decideDiscounts,
 *  할인 context, 할인 결정 검증이 7단계에서 추가되었다.)
 *
 * 정보 접근: 공개 모듈(상품 설정, 환경 설정, 결정 검증 상수, 전략 공통 검사)만 import한다.
 */
import { PRODUCT_IDS } from '../config/products.js';
import { discountedPrice } from '../config/discount.js';
import { DAY_NAMES, WEATHER_TYPES, getDayOfWeek, getExamPeriod } from '../config/simulation.js';
import { MAX_REASON_LENGTH } from '../sim/decision.js';
import { assertOptions } from '../strategies/common.js';
import { createDemandLearner } from './demandLearner.js';
import { discreteNormal } from './distribution.js';
import { evaluateOrderCandidates, futureDemandDistribution } from './orderEvaluator.js';
import { evaluateDiscountCandidates } from './discountEvaluator.js';

export const ADAPTIVE_AGENT_ID = 'adaptive-agent';
export const ADAPTIVE_AGENT_NO_CORRECTION_ID = 'adaptive-agent-no-correction';

/**
 * 기본 파라미터. 개발용 시드 결과로 고른 최적값이 아니라 일반적인 가정이다(docs/ARCHITECTURE.md "적응형 에이전트").
 * - stockoutCorrection: 품절일 판매량을 수요의 하한으로 보고 보정할지 (끄면 판매량을 그대로 수요로 배운다)
 * - maxStockoutUplift: 품절일 보정 수요의 상한 = 판매량 × (1 + 이 값)
 * - baseLevelPriorSd: 개업 전 참고 판매량을 얼마나 믿는지 (로그 기준 표준편차. 0.3이면 ±1 표준편차가 배율 exp(±0.3) ≈ 0.74 ~ 1.35)
 * - effectPriorSd: 요일·날씨·시험기간 효과의 사전 표준편차 (로그 기준, 0.2 ≈ ±20%. 중심은 '차이 없음')
 * - initialCv: 학습 전 음이항 과분산 초기값 φ₀ = initialCv² (모든 상품 같은 값). 예측 분포 전체의 변동계수가 아니다
 *   (예측 분산에는 포아송 항 μ와 모수 불확실성 항도 더해져 전체 변동계수는 이보다 크다)
 */
export const ADAPTIVE_AGENT_DEFAULTS = Object.freeze({
  stockoutCorrection: true,
  maxStockoutUplift: 0.5,
  baseLevelPriorSd: 0.3,
  effectPriorSd: 0.2,
  initialCv: 0.3,
});

/** 파라미터 허용 범위 [최소, 최대] (양 끝 포함) */
export const ADAPTIVE_AGENT_RANGES = Object.freeze({
  maxStockoutUplift: Object.freeze([0.05, 2]),
  baseLevelPriorSd: Object.freeze([0.05, 1]),
  effectPriorSd: Object.freeze([0.05, 1]),
  initialCv: Object.freeze([0.05, 1]),
});

const WEATHER_NAMES = Object.freeze(Object.fromEntries(WEATHER_TYPES.map((w) => [w.id, w.name])));

function validateParams(options, label) {
  assertOptions(options, Object.keys(ADAPTIVE_AGENT_DEFAULTS), label);
  const params = { ...ADAPTIVE_AGENT_DEFAULTS, ...options };
  if (typeof params.stockoutCorrection !== 'boolean') {
    throw new TypeError(`${label}: stockoutCorrection은 true 또는 false여야 합니다: ${String(params.stockoutCorrection)}`);
  }
  for (const [key, [min, max]] of Object.entries(ADAPTIVE_AGENT_RANGES)) {
    const v = params[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new RangeError(`${label}: ${key}는 ${min} 이상 ${max} 이하의 수여야 합니다: ${String(v)}`);
    }
  }
  return Object.freeze(params);
}

const fmt = (v, digits = 1) => (Number.isInteger(v) ? String(v) : v.toFixed(digits));

/** 날짜 day의 공개 환경. 날씨는 공개 예보에 있으면 그 값, 없으면 null(모름). */
function environmentOf(day, observation) {
  const forecast = observation.weatherForecast.find((f) => f.day === day);
  return {
    dayOfWeek: getDayOfWeek(day),
    isExamPeriod: getExamPeriod(day) !== null,
    weather: forecast ? forecast.weather : null,
  };
}

/** 납품일별 접수된 단체 주문 합계 (dueDay === day인 주문만) */
function groupDemandOn(observation, productId, day) {
  return observation.knownGroupOrders
    .filter((o) => o.productId === productId && o.dueDay === day)
    .reduce((s, o) => s + o.quantity, 0);
}

/**
 * 적응형 에이전트 정의를 만든다.
 * @param {Partial<typeof ADAPTIVE_AGENT_DEFAULTS>} [options]
 */
export function createAdaptiveAgent(options = {}) {
  const label = '적응형 에이전트';
  const params = validateParams(options, label);
  const corrected = params.stockoutCorrection;

  return Object.freeze({
    id: corrected ? ADAPTIVE_AGENT_ID : ADAPTIVE_AGENT_NO_CORRECTION_ID,
    name: corrected ? '적응형 에이전트' : '적응형 에이전트(품절 보정 끔)',
    params,
    create() {
      let learner = null;
      const trace = [];
      const discountTrace = [];

      /** 마감 할인 결정: 상품마다 기대 할인 매출이 가장 큰 할인율 */
      function decideDiscounts(context) {
        const { rateOptions, customerModel } = context.discountPolicy;
        const discounts = {};
        const products = {};
        for (const product of context.products) {
          const id = product.id;
          const expiring = context.expiringStock[id];
          const evaluation = evaluateDiscountCandidates({
            expiring,
            rateOptions,
            meanCustomers: customerModel.meanCustomers[id],
            maxRequiredDiscount: customerModel.maxRequiredDiscount,
            priceOf: (rate) => discountedPrice(product.unitPrice, rate),
          });
          discounts[id] = {
            rate: evaluation.best.rate,
            reason: buildDiscountReason({
              name: product.name,
              day: context.day,
              unitPrice: product.unitPrice,
              expiring,
              meanCustomers: customerModel.meanCustomers[id],
              maxRequiredDiscount: customerModel.maxRequiredDiscount,
              evaluation,
            }),
          };
          // 결정 시점의 후보 평가만 둔다(실제 판매량·매출·폐기는 운영 엔진 기록에 있다).
          products[id] = Object.freeze({
            expiring,
            rate: evaluation.best.rate,
            candidates: Object.freeze(evaluation.candidates.map((c) => Object.freeze({ ...c }))),
          });
        }
        discountTrace.push(Object.freeze({ day: context.day, products: Object.freeze(products) }));
        return { discounts };
      }

      function decideOrders(context) {
        if (learner === null) {
          learner = createDemandLearner({ referenceSales: context.openingReferenceSales, ...params });
        }
        const learned = learner.learnHistory(context.history);
        const { observation, arrivalDay } = context;
        const lastDay = observation.durationDays - 1;
        const arrivalEnv = environmentOf(arrivalDay, observation);
        const snapshot = learner.snapshot();
        const orders = {};
        const products = {};

        for (const product of context.products) {
          const id = product.id;
          const p = PRODUCT_IDS.indexOf(id);
          // 3. 예측: 다음 날 매장 수요
          const prediction =
            arrivalEnv.weather === null
              ? { ...learner.predictWithUnknownWeather(id, arrivalEnv), multipliers: null }
              : learner.predict(id, arrivalEnv);
          const groupDemand = groupDemandOn(observation, id, arrivalDay);

          // 새 묶음의 만료일과 이후 판매 기간: a+1 ~ min(만료일, 운영 마지막 날)
          const newLotExpiryDay = arrivalDay + product.shelfLifeDays - 1;
          const lifeEnd = Math.min(newLotExpiryDay, lastDay);
          const futureDays = [];
          for (let day = arrivalDay + 1; day <= lifeEnd; day++) {
            const env = environmentOf(day, observation);
            const f = env.weather === null ? learner.predictWithUnknownWeather(id, env) : learner.predict(id, env);
            futureDays.push({ day, groupDemand: groupDemandOn(observation, id, day), mean: f.mean, sd: f.sd });
          }

          // 다음 날 판매 가능한 기존 묶음 (FIFO 순서)
          const lots = context.inventory.lots
            .filter((l) => l.productId === id && l.receivedDay <= arrivalDay && arrivalDay <= l.expiryDay && l.quantity > 0)
            .map((l) => ({ receivedDay: l.receivedDay, expiryDay: l.expiryDay, quantity: l.quantity }))
            .sort((x, y) => x.receivedDay - y.receivedDay || x.expiryDay - y.expiryDay);

          // 4. 판단: 후보별 기대이익
          const evaluation = evaluateOrderCandidates({
            price: product.unitPrice,
            cost: product.unitCost,
            arrivalDay,
            expiryDay: newLotExpiryDay,
            lastDay,
            lots,
            groupDemand,
            demand: discreteNormal(prediction.mean, prediction.sd),
            future: futureDemandDistribution(futureDays),
          });
          const best = evaluation.best;
          const sellable = evaluation.oldStock;
          const expiringOnArrival = lots.filter((l) => l.expiryDay === arrivalDay).reduce((s, l) => s + l.quantity, 0);
          const counts = snapshot.counts[p];

          const facts = {
            name: product.name,
            arrivalDay,
            env: arrivalEnv,
            prediction,
            groupDemand,
            sellable,
            expiringOnArrival,
            best,
            range: evaluation.range,
            futureDays: futureDays.length,
            shelfLifeDays: product.shelfLifeDays,
            newLotExpiryDay,
            lastDay,
            learnedDays: snapshot.learnedThroughDay === null ? 0 : snapshot.learnedThroughDay + 1,
            correctedDays: counts.corrected,
            rawCensoredDays: corrected ? 0 : counts.censored,
            noStockDays: counts.noStock,
            referenceSales: context.openingReferenceSales[id],
          };
          orders[id] = {
            quantity: best.quantity,
            forecast: prediction.mean + groupDemand,
            reason: buildReason(facts),
          };
          products[id] = Object.freeze({
            forecastWalkIn: prediction.mean,
            forecastSd: prediction.sd,
            multipliers: prediction.multipliers ? Object.freeze({ ...prediction.multipliers }) : null,
            groupDemand,
            sellableStock: sellable,
            expiringOnArrival,
            futureSaleDays: futureDays.length,
            candidateMax: evaluation.range.max,
            quantity: best.quantity,
            expectedProfit: best.expectedProfit,
            expectedSoldOnArrival: best.soldOnArrival,
            expectedSoldLater: best.soldLater,
            newLotExpiryDay,
            expectedUnsold: best.expectedUnsold,
            expectedWaste: best.expectedWaste,
            expectedEndingStock: best.expectedEndingStock,
            learning: Object.freeze({ ...counts }),
          });
        }

        trace.push(
          Object.freeze({
            day: context.day,
            arrivalDay,
            phase: context.phase,
            learnedRecords: Object.freeze(
              learned.map((l) => Object.freeze({ day: l.day, outcome: Object.freeze(mapValues(l.outcome, Object.freeze)) })),
            ),
            products: Object.freeze(products),
          }),
        );
        return { orders };
      }

      return Object.freeze({
        decideOrders,
        decideDiscounts,
        /** 마감 할인 결정별 후보 평가 기록 (화면 설명용, 고정 객체). 실제 할인 판매 결과는 운영 엔진의 dailyLog[day].discount */
        getDiscountTrace: () => Object.freeze([...discountTrace]),
        /** 결정별 학습·예측·후보 평가 기록 (화면 설명용, 고정 객체) */
        getTrace: () => Object.freeze([...trace]),
        /** 현재 학습 상태 요약 (화면 설명·테스트용 복사본). 첫 결정 전에는 null */
        getLearningSnapshot: () => (learner ? learner.snapshot() : null),
      });
    },
  });
}

function mapValues(obj, fn) {
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn({ ...v })]));
}

/**
 * 발주 이유: 그날 결정에 영향을 준 핵심 근거만 간결하게 (MAX_REASON_LENGTH 이하).
 * 길면 덜 중요한 부분(효과 배율 상세)부터 뺀다.
 */
export function buildReason(f) {
  const envText = `${DAY_NAMES[f.env.dayOfWeek]}·${f.env.weather ? WEATHER_NAMES[f.env.weather] : '날씨 모름'}${f.env.isExamPeriod ? '·시험' : ''}`;
  const head = `${f.name} ${f.arrivalDay}일차(${envText}) 예상 매장 수요 ${fmt(f.prediction.mean)}±${fmt(f.prediction.sd)}개`;
  const m = f.prediction.multipliers;
  const detail = m
    ? `[기본 ${fmt(m.base)}×요일 ${m.dayOfWeek.toFixed(2)}×날씨 ${m.weather.toFixed(2)}${f.env.isExamPeriod ? `×시험 ${m.exam.toFixed(2)}` : ''}]`
    : '';
  let learning;
  if (f.learnedDays === 0) learning = `판매 기록 없음: 참고 판매량 ${f.referenceSales}개에서 출발.`;
  else {
    const notes = [];
    if (f.correctedDays > 0) notes.push(`품절 보정 ${f.correctedDays}일`);
    if (f.rawCensoredDays > 0) notes.push(`품절일 ${f.rawCensoredDays}일 보정 없이 학습`);
    if (f.noStockDays > 0) notes.push(`재고 없던 ${f.noStockDays}일 제외`);
    learning = `학습 ${f.learnedDays}일${notes.length ? `(${notes.join(', ')})` : ''}.`;
  }
  const group = f.groupDemand > 0 ? ` 단체 ${f.groupDemand}개.` : '';
  const stock = ` 판매 가능 재고 ${f.sellable}개${f.expiringOnArrival > 0 ? `(${f.expiringOnArrival}개 그날 만료)` : ''}.`;
  // 새 묶음이 운영 종료 뒤에 만료되면 미판매분은 폐기가 아니라 종료 재고(가치 0)다.
  const endsUnexpired = f.newLotExpiryDay > f.lastDay;
  let life;
  if (f.futureDays > 0) life = ` 남는 분은 ${f.futureDays}일 더 판매 가능(이월 판매 확률 반영${endsUnexpired ? ', 운영 종료까지' : ''}).`;
  else if (endsUnexpired) life = ' 운영 마지막 날이라 남으면 종료 재고(가치 0).';
  else life = ' 남으면 당일 폐기.';
  const leftover = endsUnexpired
    ? `예상 종료 재고 ${fmt(f.best.expectedEndingStock)}개`
    : `예상 폐기 ${fmt(f.best.expectedWaste)}개`;
  const choice =
    f.best.quantity === 0
      ? ` 후보 0~${f.range.max}개 중 0개보다 기대이익이 큰 수량이 없어 0개(차이 10⁻⁶원 이하는 동점, 동점이면 적은 수량).`
      : ` 후보 0~${f.range.max}개 중 기대이익 최대 ${f.best.quantity}개(기대 판매 ${fmt(f.best.soldOnArrival + f.best.soldLater)}개, ${leftover}).`;
  const full = `${head}${detail} ${learning}${group}${stock}${life}${choice}`;
  if (full.length <= MAX_REASON_LENGTH) return full;
  const short = `${head} ${learning}${group}${stock}${life}${choice}`;
  return short.length <= MAX_REASON_LENGTH ? short : short.slice(0, MAX_REASON_LENGTH);
}

const won = (v) => `${Math.round(v).toLocaleString('en-US')}원`;

/**
 * 할인 이유: 당일 만료 예정 재고, 공개 가정, 후보별 기대 매출, 선택 (MAX_REASON_LENGTH 이하).
 * 길면 후보별 기대 매출 목록을 뺀다.
 */
export function buildDiscountReason(f) {
  const head = `${f.name} ${f.day}일차 마감: 오늘 만료 재고 ${f.expiring}개`;
  if (f.expiring === 0) return `${head}라 할인하지 않음.`;
  const assumption = ` 공개 가정(잠재 고객 평균 ${fmt(f.meanCustomers)}명, 필요 할인율 1~${f.maxRequiredDiscount}% 균등)으로`;
  const list = f.evaluation.candidates
    .filter((c) => c.rate > 0)
    .map((c) => `${c.rate}% ${won(c.expectedRevenue)}`)
    .join('·');
  const best = f.evaluation.best;
  const choice =
    best.rate === 0
      ? ' 기대 매출이 0원보다 큰 할인율이 없어 할인하지 않음(남은 재고는 폐기).'
      : ` → ${best.rate}%(${won(best.price)}, 기대 판매 ${best.expectedSold.toFixed(2)}개, 기대 매출 ${won(best.expectedRevenue)}). 매입 비용은 매몰 비용이라 빼지 않음.`;
  const full = `${head}(정가 ${won(f.unitPrice)}).${assumption} 기대 매출 비교 ${list}${choice}`;
  if (full.length <= MAX_REASON_LENGTH) return full;
  const short = `${head}(정가 ${won(f.unitPrice)}).${assumption} 후보 ${f.evaluation.candidates.length}개 비교${choice}`;
  return short.length <= MAX_REASON_LENGTH ? short : short.slice(0, MAX_REASON_LENGTH);
}
