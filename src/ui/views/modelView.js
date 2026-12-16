/**
 * 모델 및 전략 설명 화면 (브라우저 전용). 설정값은 modelInfo.js가 기존 설정 모듈에서 읽은 값을 쓴다.
 */
import { h, replaceChildren } from '../dom.js';
import { productInfo, environmentInfo } from '../modelInfo.js';
import { OFFICIAL } from '../officialViewModel.js';
import { formatNumber, formatPercent, formatWon } from '../format.js';
import { BASIC_TERMS, callout, details, glossary, section, strategyName, table } from './common.js';

const mult = (v) => `× ${formatNumber(v, 2)}`;

function strategyCard(key, title, summary, formulas, notes, params) {
  return h(
    'article',
    { class: 'card strategy-card' },
    h('h4', null, strategyName(key, title)),
    h('p', { class: 'plain-summary' }, h('span', { class: 'mini-label' }, '쉽게 말하면'), summary),
    h('p', { class: 'mini-label' }, '실제 계산 방식'),
    h('ol', { class: 'formula-list' }, formulas.map((f) => h('li', null, f))),
    notes.length ? h('ul', { class: 'plain-list muted small' }, notes.map((n) => h('li', null, n))) : null,
    h('p', { class: 'param-line' }, h('span', { class: 'muted small' }, '공식 평가에 쓴 선정 파라미터: '), params),
  );
}

export function renderModelView(root) {
  const products = productInfo();
  const env = environmentInfo();
  const sp = OFFICIAL.selectedParams;

  const productTable = table({
    caption: '판매 상품 5종 (설정 모듈 값)',
    columns: [
      { label: '상품', cell: (r) => r.name },
      { label: '판매가', num: true, cell: (r) => formatWon(r.unitPrice) },
      { label: '매입가', num: true, cell: (r) => formatWon(r.unitCost) },
      { label: '1개 판매 시 마진', num: true, cell: (r) => formatWon(r.margin) },
      { label: '보관기한', num: true, cell: (r) => `${r.shelfLifeDays}일` },
      { label: '개업 전 참고 판매량', num: true, cell: (r) => `${r.referenceSales}개/일` },
      { label: '시험 기간 수요 배율', num: true, cell: (r) => mult(r.examMultiplier) },
      { label: '마감 할인 잠재 고객 평균', num: true, cell: (r) => `${r.discountMeanCustomers}명/일` },
    ],
    rows: products,
  });

  const demandTable = table({
    caption: '시뮬레이터 내부 수요 모형 (에이전트·전략에는 공개되지 않음)',
    columns: [
      { label: '상품', cell: (r) => r.name },
      { label: '기본 매장 수요 (평균)', num: true, cell: (r) => `${formatNumber(r.baseDemand, 1)}개/일` },
      { label: '무작위 변동 (변동계수)', num: true, cell: (r) => formatNumber(r.cv, 2) },
      { label: '개업 전 참고 판매량', num: true, cell: (r) => `${r.referenceSales}개/일` },
    ],
    rows: products,
  });

  const dowTable = table({
    caption: '요일별 수요 배율',
    columns: env.dayOfWeek.map((d, i) => ({ label: d.name, num: true, rowHeader: i === 0 ? false : undefined, cell: () => mult(d.multiplier) })),
    rows: [{}],
  });

  const weatherTable = table({
    caption: '날씨별 발생 확률과 수요 배율',
    columns: [
      { label: '날씨', cell: (r) => r.name },
      { label: '발생 확률', num: true, cell: (r) => formatPercent(r.probability, 0) },
      { label: '수요 배율', num: true, cell: (r) => mult(r.multiplier) },
    ],
    rows: env.weather,
  });

  const go = env.groupOrders;
  const groupTable = table({
    caption: '사전 예약 단체 주문 설정',
    columns: [
      { label: '상품', cell: (r) => r.name },
      { label: '주문이 이 상품일 비중', num: true, cell: (r) => formatPercent(go.productWeights[r.id], 0) },
      { label: '1건당 수량', num: true, cell: (r) => `${go.quantityRanges[r.id].min} ~ ${go.quantityRanges[r.id].max}개` },
    ],
    rows: products,
  });

  const discountTable = table({
    caption: '마감 할인 가격 (원 미만 버림)',
    columns: [
      { label: '상품', cell: (r) => r.name },
      { label: '정가', num: true, cell: (r) => formatWon(r.unitPrice) },
      ...products[0].discountPrices.map((dp, i) => ({ label: `${dp.rate}% 할인`, num: true, cell: (r) => formatWon(r.discountPrices[i].price) })),
    ],
    rows: products,
  });

  const flow = [
    ['개업 전 발주', '개업 전 참고 판매량과 첫 영업일(0일차) 정보(요일·날씨 예보·시험 기간·접수된 단체 주문)만으로 0일차 입고분을 발주합니다. 판매 기록이 없으므로 학습 전 사전 지식만 씁니다.'],
    ['입고', '전날 발주한 수량이 아침에 입고됩니다. 새 묶음의 만료일 = 입고일 + 보관기한 − 1.'],
    ['판매', '단체 주문을 먼저 납품하고 매장 고객에게 정가로 팝니다. 모두 먼저 입고된 묶음부터(FIFO) 팝니다.'],
    ['마감 할인 (켠 경우)', '정가 판매가 끝난 뒤 당일 만료 예정 재고에 대해 할인율(0~50%) 후보별 기대 할인 매출을 계산해 가장 큰 것을 고릅니다.'],
    ['폐기', '만료일이 된 재고 중 팔리지 않은 수량을 폐기합니다.'],
    ['관측', '그날의 정가 판매량과 품절 여부(판매를 마쳤을 때 재고 0개)를 자기 운영 기록으로 봅니다. 실제 수요는 볼 수 없습니다.'],
    ['수요 학습', '아직 배우지 않은 기록을 배웁니다. 품절된 날의 판매량은 실제 수요보다 작을 수 있으므로 수요의 하한으로 보고 보정합니다(품절 보정).'],
    ['예상 수요 계산', '다음 날의 요일·날씨 예보·시험 기간으로 상품별 매장 수요 분포(평균과 불확실성)를 만들고, 접수된 단체 주문을 더합니다.'],
    ['후보 발주량 평가', '발주량 후보 0개, 1개, 2개 …마다 판매가·매입가, 보관기한, 남은 재고의 만료일, 수요 불확실성, 운영 종료일을 넣어 발주 평가 점수(이번 결정의 근사 기대이익)를 계산합니다.'],
    ['발주 결정', '점수가 가장 큰 발주량을 고르고(같으면 더 적은 수량), 예측 수요와 이유를 기록합니다. 마지막 날에는 발주하지 않습니다. 다음 날 입고 단계로 돌아갑니다.'],
  ];

  const metrics = [
    ['운영이익 (원)', '판매 매출(정가 + 할인) − 전체 매입 비용 (개업 전 발주 포함)', '모형 내부 지표입니다. 임대료·인건비·전기료 등은 없으며 실제 카페의 순이익이 아닙니다. 폐기분의 매입 비용은 이미 매입 비용에 들어 있고, 운영 종료 시 남은 재고의 잔존가치는 더하지 않습니다.'],
    ['폐기율 (%)', '폐기 수량 ÷ 입고 수량', '기간 전체 수량 합으로 계산합니다(일별 비율의 평균이 아님). 입고가 없으면 정의되지 않습니다.'],
    ['정가 수요 충족률 (%)', '정가 판매 수량(단체 납품 + 매장 정가 판매) ÷ 실제 총수요(매장 수요 + 단체 주문)', '실제 수요를 쓰는 평가 지표로, 운영 중 전략과 에이전트는 볼 수 없습니다. 할인 판매는 넣지 않습니다.'],
    ['단체 주문 충족률 (%)', '단체 주문 납품 수량 ÷ 단체 주문 수량', '단체 주문이 없으면 정의되지 않습니다.'],
    ['품절 관측 (상품·일)', '정가 판매를 마쳤을 때 판매 가능 재고가 0개였던 상품·일 수', '운영 중 관측할 수 있는 정보입니다. 품절이 관측된 날의 판매량은 실제 수요보다 작거나 같습니다.'],
    ['예측 오차 MAE (개)', '|예측 수요 − 실제 총수요|의 평균 (모든 상품·날짜 쌍)', '초기 = 처음 7일(0~6일차), 후기 = 마지막 30일. 감소율 = (초기 − 후기) ÷ 초기. 30일 운영에서는 두 구간이 겹칩니다.'],
    ['할인 판매율 (%)', '할인 판매 수량 ÷ 당일 만료 예정 재고', '만료 예정 재고가 없으면 정의되지 않습니다.'],
  ];

  replaceChildren(
    root,
    h('p', { class: 'eyebrow' }, '모델 및 전략 설명'),
    h('h2', { class: 'panel-title' }, '이 프로젝트와 에이전트, 비교 전략을 설명합니다'),
    h('p', { class: 'lead' }, '대학가 근처의 가상 카페가 유통기한이 짧은 상품 5종을 매일 발주하고 판매합니다. 날마다 오늘 마감 후 내일 아침 입고할 수량을 정해야 하며, 너무 많이 사면 폐기가 생기고 너무 적게 사면 품절로 판매 기회를 놓칩니다.'),
    h(
      'nav',
      { class: 'toc toc-inline', 'aria-label': '모델 설명 목차' },
      h(
        'ol',
        null,
        ['1. 이 프로젝트는 무엇인가요?', '2. 에이전트는 하루를 어떻게 보내나요?', '3. 발주 전략 4가지는 무엇이 다른가요?', '4. 가상 카페 운영 환경', '5. 주요 지표의 의미', '6. 상세 수요 모형과 통계적 가정'].map((t) =>
          h('li', null, h('button', { type: 'button', class: 'toc-link', onclick: () => [...root.querySelectorAll('.block-title')].find((el) => el.textContent === t)?.scrollIntoView({ block: 'start' }) }, t)),
        ),
      ),
    ),
    section(
      '1. 이 프로젝트는 무엇인가요?',
      '대학가 가상 카페의 매일 발주(와 선택적으로 마감 할인)를 스스로 결정하는 적응형 에이전트를 만들고, 기존 발주 방식 3가지와 같은 조건에서 비교합니다.',
      h(
        'ul',
        { class: 'plain-list' },
        h('li', null, '외부 대형 언어 모델(LLM) API를 부르는 챗봇이 아닙니다. 대화나 문장 생성 기능은 없습니다.'),
        h('li', null, '운영 중 관측한 정보로 수요를 스스로 학습하고, 운영이익이라는 목표에 따라 매일의 발주량과 마감 할인율을 자율적으로 선택하는 의사결정 에이전트입니다.'),
        h('li', null, '통계적 수요 학습(개업 전 참고 판매량을 사전분포로 둔 정규화 음이항 회귀)과 발주 평가 점수(근사 기대이익) 계산을 씁니다. 강화학습이나 생성형 AI 기술은 쓰지 않았습니다.'),
        h('li', null, '모든 계산은 브라우저 안에서 실행되며 외부 서버나 데이터베이스와 통신하지 않습니다.'),
      ),
      h('h4', { class: 'sub-title' }, '먼저 알아 둘 용어'),
      glossary(BASIC_TERMS),
    ),
    section(
      '2. 에이전트는 하루를 어떻게 보내나요?',
      '실제 운영 엔진이 처리하는 순서입니다. 발주는 하루 마감 후에 하고, 그 수량은 다음 날 아침에 입고됩니다.',
      h(
        'ol',
        { class: 'flow-steps' },
        flow.map(([t, d], i) => h('li', { class: `flow-step${i === 0 ? ' flow-step-pre' : ''}` }, h('span', { class: 'flow-num', 'aria-hidden': 'true' }, String(i + 1)), h('div', null, h('strong', null, t), h('p', null, d)))),
      ),
    ),
    section(
      '발주 평가 점수: 에이전트가 발주량을 고르는 방법',
      null,
      h(
        'div',
        { class: 'card formula-card' },
        h('p', { class: 'formula num' }, 'J(q) = p × E[S₁] + c × E[S₂] − c × q'),
        h(
          'ul',
          { class: 'plain-list small' },
          h('li', null, 'q: 후보 발주 수량 (0개부터 팔 수 있는 최대량까지 하나씩 검토)'),
          h('li', null, 'p: 판매가, c: 매입가'),
          h('li', null, 'E[S₁]: 입고일에 새로 산 묶음에서 팔릴 기대 수량. 입고일 수요(단체 주문 먼저, 그다음 매장 고객)가 먼저 들어온 기존 재고부터 쓰고 남은 만큼만 새 묶음에서 팝니다.'),
          h('li', null, 'E[S₂]: 입고일 다음 날부터 새 묶음의 만료일(또는 운영 마지막 날)까지 새 묶음에서 팔릴 기대 수량. 그 기간의 예측 수요와 이미 접수된 단체 주문으로 계산합니다.'),
        ),
        h(
          'p',
          { class: 'small' },
          '입고일 뒤에 팔릴 수량은 그날 새로 사야 할 수량을 대신하므로 미래 판매가가 아니라 매입가 c로 가치를 매기는 근사 방식입니다. ' +
            '팔리지 못할 것으로 예상되는 수량은 가치 0입니다. 이 값은 이번 결정 하나를 비교하기 위한 "발주 평가 점수"이며, 전체 운영 기간의 실제 운영이익이나 완전한 미래 이익이 아닙니다(근시안적 근사). ' +
            '점수가 같은 후보가 여럿이면 더 적은 수량을 고릅니다. 이미 사 둔 재고의 비용은 매몰 비용이라 점수에 넣지 않습니다.',
        ),
      ),
    ),
    section(
      '3. 발주 전략 4가지는 무엇이 다른가요?',
      '세 가지 기존 전략과 적응형 에이전트는 같은 공개 정보를 받습니다. 기존 전략도 파라미터를 같은 선정 절차로 골라 공정하게 비교했습니다. 모든 전략은 접수된 다음 날 단체 주문 수량을 반영합니다.',
      h(
        'div',
        { class: 'strategy-grid' },
        strategyCard(
          'fixedOrder',
          '고정 발주',
          '매일 같은 양을 삽니다. 다음 날 단체 주문이 있으면 그만큼만 더 삽니다.',
          ['기본 발주량 = 올림(개업 전 참고 판매량 × 발주 계수) — 운영 기간 내내 같음', '발주량 = 기본 발주량 + 다음 날 납품 단체 주문 수량'],
          ['현재 재고, 최근 판매량, 요일·날씨·시험 기간은 반영하지 않습니다.'],
          `발주 계수 ${sp.fixedOrder.orderFactor}`,
        ),
        strategyCard(
          'targetStock',
          '목표 재고 보충',
          '정해 둔 목표 재고까지, 다음 날 팔 수 있는 재고가 모자란 만큼만 채웁니다.',
          ['목표 재고 = 올림(개업 전 참고 판매량 × 발주 계수) + 다음 날 납품 단체 주문 수량', '발주량 = max(0, 목표 재고 − 다음 날에도 팔 수 있는 남은 재고)'],
          ['남은 재고 중 다음 날 전에 만료되는 묶음은 세지 않습니다. 목표 재고는 최근 판매량이나 요일·날씨·시험 기간에 따라 바뀌지 않습니다.'],
          `발주 계수 ${sp.targetStock.orderFactor}`,
        ),
        strategyCard(
          'movingAverage',
          '이동평균 발주',
          '최근 며칠 동안 팔린 양의 평균을 다음 날 수요로 보고, 그만큼 재고를 채웁니다.',
          [
            '예상 매장 수요 = 최근 N일 매장 정가 판매량의 평균 (기록이 N일보다 적으면 모자란 날은 참고 판매량으로 채움)',
            '목표 재고 = 올림(예상 매장 수요 × 발주 계수) + 다음 날 납품 단체 주문 수량',
            '발주량 = max(0, 목표 재고 − 다음 날에도 팔 수 있는 남은 재고)',
          ],
          ['단체 납품과 할인 판매는 평균에 넣지 않습니다. 품절된 날의 판매량을 그대로 쓰므로 품절이 잦으면 수요를 낮게 볼 수 있습니다(품절 보정 없음).'],
          `발주 계수 ${sp.movingAverage.orderFactor} · 기간 ${sp.movingAverage.windowDays}일`,
        ),
        strategyCard(
          'adaptiveAgent',
          '적응형 에이전트',
          '판매·품절 기록으로 요일·날씨·시험 기간별 수요를 배우고, 발주량 후보마다 "팔릴 것으로 기대되는 가치 − 사는 비용"을 계산해 가장 좋은 수량을 스스로 고릅니다.',
          [
            '수요 학습: 판매 기록으로 상품별 기본 수요와 요일·날씨·시험 기간 효과를 추정 (음이항 회귀 + 개업 전 참고 판매량을 중심으로 한 사전분포)',
            '품절 보정: 품절된 날은 판매량을 수요의 하한으로 보고, 그날 예측 분포에서 "수요 ≥ 판매량"일 때의 기대 수요로 올려 학습 (단, 판매량 × (1 + 보정 상한)을 넘지 않음)',
            '발주: 후보 수량 q = 0, 1, 2, …마다 발주 평가 점수 J(q) = p × E[S₁] + c × E[S₂] − c × q를 계산해 가장 큰 수량 선택 (점수가 같으면 더 적은 수량)',
            '마감 할인(켠 경우): 할인율 후보마다 기대 할인 매출을 계산해 가장 큰 할인율 선택',
          ],
          [
            '난수를 쓰지 않으므로 같은 시나리오에서는 항상 같은 결정을 내립니다.',
            '그날 결정 하나의 기대이익을 최대화하는 근사(근시안적)이며 운영 기간 전체의 최적 계획을 보장하지 않습니다.',
            '할인 판매량은 학습하지 않으며, 할인을 켜도 발주 결정은 바뀌지 않습니다.',
          ],
          `품절 보정 ${sp.adaptiveAgent.stockoutCorrection ? '켬' : '끔'} · 최대 보정률 ${sp.adaptiveAgent.maxStockoutUplift} · 기본 수요 사전 표준편차 ${sp.adaptiveAgent.baseLevelPriorSd} · 효과 사전 표준편차 ${sp.adaptiveAgent.effectPriorSd} · 초기 변동계수 ${sp.adaptiveAgent.initialCv}`,
        ),
      ),
    ),
    section(
      '4. 가상 카페 운영 환경',
      `운영 기간은 ${env.durationOptions.join(' · ')}일 중에서 고릅니다. 날짜는 운영 기록과 같이 첫 영업일을 0일차로 셉니다(개업 전 발주는 −1일차). 하루 예상 방문객은 ${formatNumber(env.expectedDailyVisitors)}명으로 가정합니다. 아래 값은 실제 카페 데이터가 아니라 시뮬레이션을 위한 가정입니다.`,
      productTable,
      h('div', { class: 'two-col' }, h('div', null, dowTable), h('div', null, weatherTable)),
      h(
        'ul',
        { class: 'plain-list' },
        h(
          'li',
          null,
          `날씨: 매일의 날씨는 위 확률로 정해집니다. 전략과 에이전트는 결정일부터 ${env.forecastHorizonDays}일 뒤까지의 날씨 예보를 볼 수 있습니다. ` +
            '현재 시뮬레이션에서는 공개된 범위의 날씨 예보가 실제 날씨와 일치한다고 가정합니다. 예보 오차는 모형에 포함하지 않습니다. ' +
            '예보 범위 밖의 미래 날씨는 에이전트가 알 수 없으며, 그런 날의 수요는 날씨를 모르는 상태로 예측합니다.',
        ),
        h('li', null, `시험 기간: ${env.examPeriods.map((e) => `${e.name} ${e.startDay}~${e.endDay}일차`).join(', ')}. 학사 일정은 미리 공개되어 있으며, 상품별 수요 배율은 위 상품 표에 있습니다.`),
        h('li', null, `사전 예약 단체 주문: 납품일이 평일이면 ${formatPercent(go.weekdayProbability, 0)}, 주말이면 ${formatPercent(go.weekendProbability, 0)} 확률로 생기며 납품 ${go.leadDays.min}~${go.leadDays.max}일 전에 접수됩니다. 접수된 주문은 모든 전략이 볼 수 있습니다.`),
        h('li', null, `마감 할인 고객: 정가 고객과 별개인 마감 시간대 잠재 고객입니다. 고객마다 구매에 필요한 최소 할인율(1~${env.discount.maxRequiredDiscount}% 중 하나)이 있어 할인율이 높을수록 더 많이 삽니다. 정가 고객이 할인을 기다리는 행동, 할인 운영 추가 비용은 모형에 없습니다.`),
      ),
      groupTable,
      discountTable,
    ),
    section(
      '5. 주요 지표의 의미',
      '단일 시뮬레이션과 공식 평가 모두 같은 정의를 씁니다. 운영이익, 폐기율, 수요 충족률은 서로 상충할 수 있습니다. 많이 사면 품절이 줄어 충족률은 오르지만 폐기율이 오르고, 적게 사면 반대가 됩니다. 운영이익은 둘 사이의 균형을 돈으로 본 지표입니다.',
      table({
        caption: '지표 정의',
        columns: [
          { label: '지표', cell: (r) => r[0] },
          { label: '계산 (분자 ÷ 분모)', cell: (r) => r[1], className: 'wrap' },
          { label: '설명', cell: (r) => r[2], className: 'wrap' },
        ],
        rows: metrics,
        className: 'metric-table',
      }),
    ),
    section(
      '6. 상세 수요 모형과 통계적 가정',
      '아래 값은 시뮬레이터가 실제 수요를 만들 때만 쓰는 내부 모형입니다. 전략과 에이전트에게는 공개되지 않습니다.',
      demandTable,
      callout('info', '시뮬레이터 내부 수요 모형의 값(기본 수요, 요일·날씨 배율)은 실제 수요를 만드는 데만 쓰입니다. 전략과 에이전트는 이 값을 직접 받지 않고, 자기 판매 기록·재고·날씨 예보·학사 일정·접수된 단체 주문 같은 공개 정보만 봅니다.'),
      h(
        'ul',
        { class: 'plain-list' },
        h('li', null, '에이전트의 수요 학습: 상품별 기본 수요와 요일·날씨·시험 기간 효과(모든 상품 공통 효과 + 상품별 편차)를 곱셈형으로 두고, 개업 전 참고 판매량을 중심으로 한 사전분포를 더한 음이항 회귀(정규화)로 매일 다시 추정합니다.'),
        h('li', null, '예측 분포: 평균과 함께 수요의 무작위 변동과 모수 불확실성을 더한 분산을 씁니다. 관측이 적거나 처음 보는 환경일수록 예측이 넓어집니다.'),
        h('li', null, '발주 평가의 근사: 이후 기간의 매장 수요는 날짜별 예측의 평균·분산을 더한 정규분포로 근사하고(날짜 간 독립 가정), 아직 접수되지 않은 미래 단체 주문은 0으로 봅니다.'),
        h('li', null, `날씨 예보: 공개 범위(결정일부터 ${env.forecastHorizonDays}일 뒤까지)의 예보는 실제 날씨와 일치한다고 가정합니다(예보 오차 없음).`),
        h('li', null, '마감 할인: 할인 고객은 정가 고객과 별개의 잠재 고객이며, 할인이 정가 수요를 빼앗지 않고 추가 운영 비용이 없다고 가정합니다. 에이전트는 할인 판매량을 학습하지 않습니다.'),
      ),
    ),
    details(
      '정보 접근 제한',
      h('p', null, '전략과 에이전트는 실제 수요, 미래 날씨, 아직 접수되지 않은 단체 주문, 시뮬레이터 내부 수요 모형을 볼 수 없습니다. 이 제한은 자동 테스트로 검사합니다. 화면의 "실제 수요"는 운영이 끝난 뒤 평가 목적으로만 보여 주는 값입니다.'),
    ),

  );
}
