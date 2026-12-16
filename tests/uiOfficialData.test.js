/**
 * 공식 평가 결과 화면용 경량 데이터(src/ui/officialData.js) 테스트
 *
 * 1) 항상 실행: 승인 해시·실행 수·시드 구성, 시드별 값과 요약의 일치, 부트스트랩 구간 재계산, AC1~AC5 규칙 재판정,
 *    화면 핵심 수치, 고정(freeze), 단일 시뮬레이션과의 분리.
 * 2) 원본 JSON이 있을 때만 실행: 확정된 원본 결과 파일과 값을 직접 대조한다. 원본 파일은 크기 때문에 저장소에 넣지 않았으므로
 *    환경 변수로 경로를 줄 때만 실행하고, 없으면 건너뛴다(건너뛴 사실이 테스트 결과에 skipped로 표시된다).
 *      UI_OFFICIAL_EVALUATION_JSON, UI_OFFICIAL_SENSITIVITY_JSON, UI_OFFICIAL_AC4_JSON, UI_OFFICIAL_SELECTION_JSON
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { OFFICIAL_RESULTS as O } from '../src/ui/officialData.js';
import {
  criteriaRows,
  comparisonRows,
  officialHeadline,
  officialOverview,
  officialSeedName,
  selectedVsDefaultRows,
  conditionByKey,
} from '../src/ui/officialViewModel.js';
import { bootstrapMeanInterval, mean, median, sampleStandardDeviation } from '../src/experiment/statistics.js';
import { SEED_SETS } from '../src/experiment/seeds.js';
import { PRODUCT_IDS } from '../src/config/products.js';
import { UI_SEED_PREFIX, UI_SELECTED_PARAMS } from '../src/ui/simulationRunner.js';

const APPROVED = Object.freeze({
  selection: 'b548fe86666a397a68555e24c6198c0293390eeca97a949f81ccdb2dfe8bf725',
  evaluation: 'ebe84669bc0de8f979166b93d923a94091e7eb3a845c276b0908dd05a24ced15',
  sensitivity: '1cdebef59502d60f323fb0edf53b7fdf1d9dc9367de24de483c0c0d74158303a',
  closingDiscountDetail: '75c53c7987eb70203c780d59b6d72be7aaa7dff948ba34e837865e11d462858a',
});
const BASE_COMMIT = '5f65d19a70e784fcda9d94fa2493d083c1dcaf76';
const MAIN = [
  'fixedOrder-selected',
  'targetStock-selected',
  'movingAverage-selected',
  'adaptiveAgent-selected',
  'adaptiveAgent-selected-no-stockout-correction',
  'adaptiveAgent-selected-closing-discount',
];
const SUPP = ['fixedOrder-default', 'targetStock-default', 'movingAverage-default', 'adaptiveAgent-default'];

test('승인된 결과 해시·기준 커밋과 평가 구성(시드 100개, 60일, 6+4조건, 1,000회 + 재현성 1,000회)', () => {
  assert.deepEqual({ ...O.meta.hashes }, APPROVED);
  assert.equal(O.meta.baseCommit, BASE_COMMIT);
  assert.equal(O.selection.resultSha256, APPROVED.selection);
  assert.equal(O.selection.approvedSha256, APPROVED.selection);
  assert.equal(O.sensitivity.officialEvaluationResultSha256, APPROVED.evaluation);
  assert.equal(O.closingDiscountDetail.officialEvaluationResultSha256, APPROVED.evaluation);
  assert.equal(O.durationDays, 60);
  assert.equal(O.executionCount, 1000);
  assert.equal(O.reproducibilityExecutionCount, 1000);
  assert.equal(O.reproducibility.passed, true);
  assert.equal(O.reproducibility.differingRuns.length, 0);
  assert.deepEqual(O.conditions.filter((c) => c.role === 'main').map((c) => c.key), MAIN);
  assert.deepEqual(O.conditions.filter((c) => c.role === 'supplementary').map((c) => c.key), SUPP);
  assert.equal(O.overallStatus, 'PASS');
});

test('평가 시드는 공식 평가 시드 목록과 같고, 웹 시뮬레이션 시드와 겹치지 않는다', () => {
  const names = O.seeds.numbers.map((n) => officialSeedName(n));
  assert.deepEqual(names, [...SEED_SETS.evaluation]);
  assert.ok(names.every((s) => !s.startsWith(UI_SEED_PREFIX)));
  const ov = officialOverview();
  assert.equal(ov.seedCount, 100);
  assert.equal(ov.firstSeed, SEED_SETS.evaluation[0]);
  assert.equal(ov.lastSeed, SEED_SETS.evaluation[99]);
});

test('웹 시뮬레이션 파라미터와 공식 평가 파라미터는 같은 값(같은 데이터에서 읽음)', () => {
  assert.equal(UI_SELECTED_PARAMS, O.selectedParams);
  for (const [key, params] of Object.entries(O.selectedParams)) {
    assert.deepEqual({ ...conditionByKey(`${key}-selected`).params }, { ...params });
  }
});

test('조건별 요약(평균·표준편차·최소·중앙·최대)은 시드별 운영이익 100개에서 다시 계산한 값과 같다', () => {
  for (const c of O.conditions) {
    const v = c.summary.bySeed.operatingProfit;
    assert.equal(v.length, 100, c.key);
    assert.ok(v.every(Number.isFinite));
    const p = c.summary.profit;
    assert.equal(p.sum, v.reduce((a, b) => a + b, 0));
    assert.equal(p.mean, mean(v));
    assert.equal(p.standardDeviation, sampleStandardDeviation(v));
    assert.equal(p.median, median(v));
    assert.equal(p.min, Math.min(...v));
    assert.equal(p.max, Math.max(...v));
  }
});

test('대응 비교: 평균 차이·승무패를 시드별 값으로 다시 계산하고, 부트스트랩 95% 구간을 같은 방법으로 재현한다', () => {
  for (const [name, c] of Object.entries(O.comparisons)) {
    const a = conditionByKey(c.challenger).summary.bySeed.operatingProfit;
    const b = conditionByKey(c.baseline).summary.bySeed.operatingProfit;
    const diff = a.map((v, i) => v - b[i]);
    assert.equal(c.meanProfitDifference, mean(diff), name);
    assert.equal(c.wins, diff.filter((d) => d > 0).length, name);
    assert.equal(c.ties, diff.filter((d) => d === 0).length, name);
    assert.equal(c.losses, diff.filter((d) => d < 0).length, name);
    const ci = bootstrapMeanInterval(diff, { stream: c.bootstrap.stream });
    assert.equal(ci.lower, c.bootstrap.lower, name);
    assert.equal(ci.upper, c.bootstrap.upper, name);
    assert.equal(ci.estimate, c.bootstrap.estimate, name);
  }
  for (const [key, v] of Object.entries(O.selectedVsDefault)) {
    const a = conditionByKey(v.selectedKey).summary.bySeed.operatingProfit;
    const b = conditionByKey(v.defaultKey).summary.bySeed.operatingProfit;
    const diff = a.map((x, i) => x - b[i]);
    assert.equal(v.meanProfitDifference, mean(diff), key);
    const ci = bootstrapMeanInterval(diff, { stream: v.bootstrap.stream });
    assert.equal(ci.lower, v.bootstrap.lower, key);
    assert.equal(ci.upper, v.bootstrap.upper, key);
  }
  assert.equal(comparisonRows().length, 6);
  assert.equal(selectedVsDefaultRows().length, 4);
});

test('AC1~AC5: 저장된 판정이 모두 PASS이고, 요약 값으로 규칙을 다시 적용해도 PASS', () => {
  assert.deepEqual(
    O.criteria.map((c) => [c.id, c.status]),
    ['AC1', 'AC2', 'AC3', 'AC4', 'AC5'].map((id) => [id, 'PASS']),
  );
  const agent = conditionByKey('adaptiveAgent-selected').summary;
  const ma = conditionByKey('movingAverage-selected').summary;
  const disc = conditionByKey('adaptiveAgent-selected-closing-discount').summary;
  // AC1: 100 × Σ에이전트 ≥ 103 × Σ이동평균 (정수 비교)
  assert.ok(100 * agent.profit.sum >= 103 * ma.profit.sum);
  // AC2: 합산 폐기율 에이전트 < 이동평균, 정가 수요 충족률 ≥ 90%
  assert.ok(agent.ratios.wasteRate < ma.ratios.wasteRate);
  assert.ok(agent.ratios.fillRate >= 0.9);
  // AC3: 후기 MAE < 초기 MAE
  assert.ok(agent.forecast.late.mae < agent.forecast.early.mae);
  // AC4: 할인 켬 폐기율 < 끔, 평균 운영이익 켬 ≥ 끔
  assert.ok(disc.ratios.wasteRate < agent.ratios.wasteRate);
  assert.ok(disc.profit.sum >= agent.profit.sum);
  // AC5: 정보 접근 테스트 전부 통과, 재현성, 결정 이유 기록
  assert.equal(O.meta.informationAccessTests.fail, 0);
  const r = O.criteria.find((c) => c.id === 'AC5').subChecks.decisionReasons;
  assert.equal(r.orderDecisionsRecorded, r.orderDecisionsExpected);
  assert.equal(r.ordersWithReason, r.orderDecisionsExpected);
  assert.equal(r.discountsWithReason, r.discountDecisionsExpected);
  // 화면 표 행
  const rows = criteriaRows();
  assert.deepEqual(rows.map((x) => x.id), ['AC1', 'AC2', 'AC3', 'AC4', 'AC5']);
  for (const row of rows) for (const a of row.actual) assert.notEqual(a.value, undefined, `${row.id} ${a.label}`);
});

test('화면 핵심 수치는 승인된 결과의 원래 정밀도 값이다 (반올림은 표시 단계에서만)', () => {
  const hl = officialHeadline();
  assert.equal(hl.agentMeanProfit, 9761712);
  assert.equal(hl.discountMeanProfit, 9993668);
  assert.equal(hl.improvementVsMovingAverage.toFixed(4), '0.1031');
  assert.equal(hl.improvementVsFixedOrder.toFixed(4), '0.0770');
  assert.equal(hl.wasteRate.toFixed(6), '0.029458');
  assert.equal(hl.fillRate.toFixed(5), '0.97491');
  assert.equal(hl.earlyMae.toFixed(5), '4.00909');
  assert.equal(hl.lateMae.toFixed(5), '2.84319');
  assert.equal(hl.maeImprovement.toFixed(4), '0.2908');
  assert.equal(hl.discountWasteRate.toFixed(6), '0.013454');
  for (const k of ['fixedOrder', 'targetStock', 'movingAverage']) assert.deepEqual({ ...hl.winsVs[k] }, { wins: 100, ties: 0, losses: 0 });
  assert.equal(hl.strongestBaselineKey, 'fixedOrder-selected');
  // 반올림하지 않은 값이 그대로 들어 있다(소수 자릿수가 표시 자릿수보다 많음)
  assert.ok(String(hl.wasteRate).length > 8);
});

test('상품별 데이터와 마감 할인 세부 결과의 합계가 맞는다', () => {
  const d = O.closingDiscountDetail;
  const sum = (f) => PRODUCT_IDS.reduce((s, id) => s + f(d.byProduct[id]), 0);
  assert.equal(sum((p) => p.profitIncrease), d.totals.profitIncrease);
  assert.equal(sum((p) => p.discountSold), d.totals.discountSold);
  assert.equal(sum((p) => p.disposedReduction), d.totals.disposedReduction);
  assert.equal(d.ordersIdentical.mismatches, 0);
  assert.equal(d.fullPriceSalesIdentical.mismatches, 0);
  const off = conditionByKey('adaptiveAgent-selected').summary.profit.sum;
  const on = conditionByKey('adaptiveAgent-selected-closing-discount').summary.profit.sum;
  assert.equal(on - off, d.totals.profitIncrease);
  for (const c of O.conditions) for (const id of PRODUCT_IDS) assert.ok(c.summary.byProduct[id], `${c.key} ${id}`);
});

test('공식 결과 데이터는 깊게 고정되어 있어 화면 코드가 바꿀 수 없다', () => {
  const frozenDeep = (v, path = 'O') => {
    if (v === null || typeof v !== 'object') return;
    assert.ok(Object.isFrozen(v), path);
    for (const [k, x] of Object.entries(v)) frozenDeep(x, `${path}.${k}`);
  };
  frozenDeep(O);
  assert.throws(() => {
    O.conditions[0].summary.profit.mean = 1; // ES 모듈은 엄격 모드이므로 고정된 객체에 쓰면 TypeError
  }, TypeError);
});

// ── 원본 결과 JSON과 직접 대조 (경로를 줄 때만) ──
const SRC = {
  evaluation: process.env.UI_OFFICIAL_EVALUATION_JSON,
  sensitivity: process.env.UI_OFFICIAL_SENSITIVITY_JSON,
  closingDiscountDetail: process.env.UI_OFFICIAL_AC4_JSON,
  selection: process.env.UI_OFFICIAL_SELECTION_JSON,
};
const haveOriginals = Object.values(SRC).every(Boolean);
const skipReason = haveOriginals ? false : '원본 결과 JSON 경로(UI_OFFICIAL_*_JSON 환경 변수)가 없어 원본 대조를 건너뜀';

function loadOriginal(path, approved) {
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const hash = createHash('sha256').update(JSON.stringify(doc.result)).digest('hex');
  assert.equal(hash, approved, `원본 해시: ${path}`);
  assert.equal(doc.resultSha256, approved);
  return doc.result;
}

test('원본 대조: 해시를 다시 계산하고, 조건별 요약·시드별 값·대응 비교·판정·민감도·할인 세부가 원본과 같다', { skip: skipReason }, () => {
  const E = loadOriginal(SRC.evaluation, APPROVED.evaluation);
  const S = loadOriginal(SRC.sensitivity, APPROVED.sensitivity);
  const A = loadOriginal(SRC.closingDiscountDetail, APPROVED.closingDiscountDetail);
  const T = loadOriginal(SRC.selection, APPROVED.selection);
  assert.deepEqual(E.seeds, O.seeds.numbers.map((n) => officialSeedName(n)));
  assert.deepEqual(E.selectedParams, JSON.parse(JSON.stringify(O.selectedParams)));
  assert.deepEqual(T.selectedParams, E.selectedParams);
  for (const c of E.conditions) {
    const mine = conditionByKey(c.key).summary;
    assert.deepEqual(mine.profit, c.summary.profit, c.key);
    assert.deepEqual(mine.ratios, c.summary.ratios, c.key);
    assert.deepEqual(mine.means, c.summary.means, c.key);
    const bySeed = Object.fromEntries(c.summary.bySeed.map((r) => [r.seed, r]));
    for (const field of ['operatingProfit', 'wasteRate', 'fillRate', 'earlyMae', 'lateMae']) {
      assert.deepEqual(
        mine.bySeed[field],
        E.seeds.map((s) => bySeed[s][field]),
        `${c.key} ${field}`,
      );
    }
  }
  for (const [name, c] of Object.entries(E.comparisons)) {
    const mine = O.comparisons[name];
    for (const k of ['meanProfitDifference', 'improvementOfMeanProfit', 'wins', 'ties', 'losses']) assert.equal(mine[k], c[k], `${name} ${k}`);
    assert.equal(mine.bootstrap.lower, c.bootstrap.lower);
    assert.equal(mine.bootstrap.upper, c.bootstrap.upper);
  }
  assert.deepEqual(O.criteria.map((c) => c.status), E.criteria.map((c) => c.status));
  assert.equal(O.overallStatus, E.overallStatus);
  for (const p of S.percents) {
    for (const k of ['fixedOrder', 'targetStock', 'movingAverage']) {
      assert.equal(O.sensitivity.byPercent[p].agentVs[k].meanProfitDifference, S.byPercent[p].agentVs[k].meanProfitDifference);
      assert.equal(O.sensitivity.byPercent[p].agentVs[k].wins, S.byPercent[p].agentVs[k].wins);
    }
  }
  assert.deepEqual(JSON.parse(JSON.stringify(O.closingDiscountDetail.totals)), A.totals);
  assert.deepEqual(JSON.parse(JSON.stringify(O.closingDiscountDetail.byProduct)), A.byProduct);
});
