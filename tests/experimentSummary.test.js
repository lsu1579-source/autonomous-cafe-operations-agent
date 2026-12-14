import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_IDS } from '../src/config/products.js';
import { summarizeCondition } from '../src/experiment/summary.js';
import { compareSeeds, comparePaired, pairRecords } from '../src/experiment/paired.js';
import { makeRunRecord, profitRecord } from './support/experimentFixtures.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

test('조건 집계(손 계산): 이익 통계, 합산 비율과 시드별 비율 평균, 단체 주문 없는 시드, 시드당 평균', () => {
  const records = [
    makeRunRecord('s-1', {
      products: {
        sandwich: { operatingProfit: 100, revenue: 400, purchaseCost: 300, receivedQuantity: 10, disposedQuantity: 1, fullPriceSoldQuantity: 9, totalDemand: 10, stockoutDays: 2, endingStock: 0 },
        cookie: { operatingProfit: 50, revenue: 80, purchaseCost: 30, receivedQuantity: 10, disposedQuantity: 0, fullPriceSoldQuantity: 8, totalDemand: 8, groupOrderedQuantity: 4, groupDeliveredQuantity: 4, endingStock: 2 },
      },
    }),
    makeRunRecord('s-2', {
      products: {
        sandwich: { operatingProfit: 300, revenue: 900, purchaseCost: 600, receivedQuantity: 100, disposedQuantity: 30, fullPriceSoldQuantity: 60, totalDemand: 80, stockoutDays: 4, endingStock: 1 },
      },
    }),
  ];
  const s = summarizeCondition(records);
  assert.equal(s.seedCount, 2);
  // 이익: 150, 300 → 합 450, 평균 225, 표본 표준편차 √(2 × 75²) = 106.066…
  assert.equal(s.profit.sum, 450);
  assert.equal(s.profit.mean, 225);
  close(s.profit.standardDeviation, Math.sqrt(75 ** 2 * 2));
  assert.equal(s.profit.min, 150);
  assert.equal(s.profit.median, 225);
  assert.equal(s.profit.max, 300);
  // 폐기율: 합산 31/120, 시드별 (1/20 + 30/100)/2
  close(s.ratios.wasteRate, 31 / 120);
  close(s.seedRatioMeans.wasteRate.mean, (1 / 20 + 30 / 100) / 2);
  // 충족률: 합산 77/98, 시드별 (17/18 + 60/80)/2
  close(s.ratios.fillRate, 77 / 98);
  close(s.seedRatioMeans.fillRate.mean, (17 / 18 + 0.75) / 2);
  // 단체 주문: 시드 2는 없음(0/0) → 시드별 평균에서 제외, 합산 4/4
  assert.equal(s.ratios.groupFillRate, 1);
  assert.equal(s.seedRatioMeans.groupFillRate.includedSeeds, 1);
  assert.equal(s.seedRatioMeans.groupFillRate.excludedSeeds, 1);
  assert.equal(s.bySeed[1].groupFillRate, null, '단체 주문이 없는 시드는 null (0%·100%로 바꾸지 않음)');
  // 할인 없음: 소진율 분모 0 → null
  assert.equal(s.ratios.discountSellThroughRate, null);
  // 시드당 평균
  assert.equal(s.means.revenue, (480 + 900) / 2);
  assert.equal(s.means.purchaseCost, (330 + 600) / 2);
  assert.equal(s.means.stockoutDays, 3);
  assert.equal(s.means.endingStock, 1.5);
  // 합계
  assert.equal(s.sums.receivedQuantity, 120);
  assert.equal(s.sums.fullPriceSoldQuantity, 77);
  // 상품별 합 = 전체
  for (const k of ['operatingProfit', 'receivedQuantity', 'disposedQuantity', 'fullPriceSoldQuantity', 'totalDemand', 'stockoutDays', 'endingStock']) {
    assert.equal(PRODUCT_IDS.reduce((x, id) => x + s.byProduct[id].sums[k], 0), s.sums[k], k);
  }
  assert.equal(s.byProduct.pudding.ratios.wasteRate, null, '입고 0인 상품의 폐기율은 null');
});

test('예측 오차 집계: 유효 예측 건수로 가중한 MAE, 누락 건수, 개선율, 악화 표시(상품별 포함)', () => {
  const records = [
    makeRunRecord('m-1', {
      forecast: {
        early: { sandwich: { absErrorSum: 30, count: 7 }, cake: { absErrorSum: 7, count: 6, missing: 1 } },
        late: { sandwich: { absErrorSum: 60, count: 30 }, cake: { absErrorSum: 60, count: 30 } },
      },
    }),
    makeRunRecord('m-2', {
      forecast: {
        early: { sandwich: { absErrorSum: 40, count: 7 }, cake: { absErrorSum: 7, count: 7 } },
        late: { sandwich: { absErrorSum: 90, count: 30 }, cake: { absErrorSum: 30, count: 30 } },
      },
    }),
  ];
  const s = summarizeCondition(records);
  // 초기: (30 + 7 + 40 + 7) / (7 + 6 + 7 + 7) = 84 / 27, 후기: 240 / 120 = 2
  close(s.forecast.early.mae, 84 / 27);
  assert.equal(s.forecast.early.count, 27);
  assert.equal(s.forecast.early.missing, 1);
  assert.equal(s.forecast.late.mae, 2);
  close(s.forecast.improvement, (84 / 27 - 2) / (84 / 27));
  assert.equal(s.forecast.worsened, false);
  // 시드별 MAE 평균이 아니라 건수 가중이다: 시드별 초기 MAE (37/13, 47/14)의 평균과 다르다
  assert.notEqual(s.forecast.early.mae, (37 / 13 + 47 / 14) / 2);
  // 케이크: 초기 14/13 ≈ 1.077, 후기 90/60 = 1.5 → 악화를 숨기지 않는다
  assert.equal(s.byProduct.cake.forecast.worsened, true);
  assert.ok(s.byProduct.cake.forecast.improvement < 0);
  // 예측이 하나도 없는 상품: MAE null, 개선율 null
  assert.equal(s.byProduct.pudding.forecast.early.mae, null);
  assert.equal(s.byProduct.pudding.forecast.improvement, null);
  assert.equal(s.byProduct.pudding.forecast.worsened, null);
});

test('집계 입력 검사: 빈 목록, 희소 배열, 시드 중복, 운영 기간이 다른 결과를 거부한다', () => {
  assert.throws(() => summarizeCondition([]), TypeError);
  assert.throws(() => summarizeCondition([profitRecord('a', 1), , profitRecord('c', 1)]), /비어 있습니다/); // eslint-disable-line no-sparse-arrays
  assert.throws(() => summarizeCondition([profitRecord('a', 1), profitRecord('a', 2)]), /중복/);
  assert.throws(() => summarizeCondition([profitRecord('a', 1), makeRunRecord('b', { durationDays: 30 })]), /운영 기간/);
});

test('대응 비교: 같은 시드끼리 맞추고(입력 순서 무관), 평균 이익 개선율과 시드별 개선율 평균을 구분한다', () => {
  // 시드별: (110 vs 100), (150 vs 300), (205 vs 200), (100 vs 100)
  const agent = [profitRecord('t-2', 150), profitRecord('t-1', 110), profitRecord('t-10', 100), profitRecord('t-3', 205)];
  const base = [profitRecord('t-1', 100), profitRecord('t-2', 300), profitRecord('t-3', 200), profitRecord('t-10', 100)];
  const r = comparePaired(agent, base);
  assert.deepEqual([...r.seeds], ['t-1', 't-2', 't-3', 't-10'], '자연 순서(끝 숫자 수 비교)');
  assert.equal(r.challengerMeanProfit, 565 / 4);
  assert.equal(r.baselineMeanProfit, 700 / 4);
  assert.equal(r.meanProfitDifference, -135 / 4);
  close(r.improvementOfMeanProfit, (565 - 700) / 700);
  assert.deepEqual(
    r.perSeed.map((p) => [p.seed, p.difference, p.outcome]),
    [
      ['t-1', 10, 'win'],
      ['t-2', -150, 'loss'],
      ['t-3', 5, 'win'],
      ['t-10', 0, 'tie'],
    ],
  );
  assert.equal(r.wins, 2);
  assert.equal(r.ties, 1);
  assert.equal(r.losses, 1);
  // 시드별 개선율 평균 = (0.1 − 0.5 + 0.025 + 0) / 4 = −0.09375 ≠ 평균 이익 기준 개선율 −0.192857…
  close(r.seedImprovementDistribution.mean, -0.09375);
  assert.notEqual(r.seedImprovementDistribution.mean, r.improvementOfMeanProfit);
  // 입력 순서를 바꿔도 결과(부트스트랩 포함)가 같다
  const shuffled = comparePaired([...agent].reverse(), [...base].reverse());
  assert.deepEqual(shuffled, r);
  // 대응이 유지된다: 부트스트랩 추정치 = 시드별 차이의 평균
  assert.equal(r.bootstrap.estimate, r.meanProfitDifference);
});

test('대응 비교 거부와 개선율 기준: 시드 누락·중복·운영 기간 차이는 거부, 비교 기준 이익 0 이하이면 개선율 null', () => {
  const a = [profitRecord('p-1', 10), profitRecord('p-2', 20)];
  assert.throws(() => pairRecords(a, [profitRecord('p-1', 10)]), /시드 집합이 다릅니다/);
  assert.throws(() => pairRecords(a, [profitRecord('p-1', 10), profitRecord('p-3', 10)]), /p-2.*p-3/);
  assert.throws(() => pairRecords(a, [profitRecord('p-1', 1), profitRecord('p-1', 2)]), /중복/);
  assert.throws(() => pairRecords([makeRunRecord('p-1', { durationDays: 30 })], [profitRecord('p-1', 1)]), /운영 기간/);
  const r = comparePaired([profitRecord('q-1', 50), profitRecord('q-2', 70)], [profitRecord('q-1', -10), profitRecord('q-2', 10)]);
  assert.equal(r.baselineMeanProfit, 0);
  assert.equal(r.improvementOfMeanProfit, null, '비교 기준 평균 이익 0 이하');
  assert.equal(r.meanProfitDifference, 60, '절대 차이는 제공');
  assert.equal(r.perSeed[0].improvement, null, '시드별 기준 이익이 0 이하인 시드');
  assert.equal(r.perSeed[1].improvement, 6);
  assert.equal(r.seedImprovementDistribution.excludedSeeds, 1);
  const neg = comparePaired([profitRecord('q-1', 5), profitRecord('q-2', 5)], [profitRecord('q-1', -10), profitRecord('q-2', -20)], { bootstrap: false });
  assert.equal(neg.baselineMeanProfit, -15);
  assert.equal(neg.improvementOfMeanProfit, null, '비교 기준 평균 이익이 음수이면 null (부호가 뒤집힌 개선율을 내지 않음)');
  assert.equal(neg.seedImprovementDistribution.excludedSeeds, 2);
  assert.ok(compareSeeds('x-9', 'x-10') < 0);
  assert.ok(compareSeeds('a-1', 'b-1') < 0);
});

test('대응 비교: 폐기율·충족률 차이는 합산 비율의 차이', () => {
  const a = [makeRunRecord('w-1', { products: { bagel: { receivedQuantity: 100, disposedQuantity: 5, fullPriceSoldQuantity: 90, totalDemand: 100 } } })];
  const b = [makeRunRecord('w-1', { products: { bagel: { receivedQuantity: 100, disposedQuantity: 15, fullPriceSoldQuantity: 85, totalDemand: 100 } } })];
  const r = comparePaired(a, b, { bootstrap: false });
  close(r.wasteRate.difference, -0.1);
  close(r.fillRate.difference, 0.05);
  assert.equal(r.bootstrap, null);
});
