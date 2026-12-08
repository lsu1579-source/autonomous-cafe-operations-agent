# 프로젝트 구조 설계

가상의 대학가 카페에서 **적응형 에이전트의 자율 발주·마감 할인 전략**을
**기존 발주 전략 3종**(고정 발주, 목표 재고 보충, 이동평균 발주)과 비교하는 웹 시뮬레이터.

## 설계 원칙

- **순수 HTML / CSS / JavaScript(ES 모듈)**: 빌드 도구와 번들러 없이 브라우저가 `src/`를 직접 불러온다.
  그래서 저장소 루트를 그대로 GitHub Pages로 배포할 수 있다.
- **외부 AI API 미사용**: 에이전트는 규칙과 통계(이동평균, 오차 보정 등)를 쓰는 로컬 알고리즘으로 만든다.
- **직접 발주 기능 제외**: 사용자가 수량을 입력해 발주하는 기능은 두지 않는다. 발주는 전략과 에이전트만 결정한다.
- **로직과 화면 분리**: `src/ui/`를 뺀 모든 모듈은 DOM에 의존하지 않는다. 그래서 Node.js 테스트에서 그대로 검증할 수 있다.
- **결정론적 재현**: 난수는 시드 기반 생성기 하나로만 만들어, 모든 전략을 같은 수요 시나리오에서 비교한다.
- **테스트 의존성 0**: Node.js 내장 테스트 러너(`node:test`)를 쓴다. `npm install`이 필요 없다.

## 디렉터리 구조

✅ = 구현됨, ⏳ = 이후 단계

```
/
├─ index.html                  ⏳ GitHub Pages 진입점
├─ css/
│  └─ style.css                ⏳ 화면 스타일
├─ src/
│  ├─ config/
│  │  ├─ products.js           ✅ 상품 정보(매입가/판매가/보관기한)와 검증
│  │  └─ simulation.js         ⏳ 시뮬레이션 기본 설정(기간, 시드, 할인 규칙 등)
│  ├─ sim/                     ⏳ 시뮬레이션 엔진 (DOM 비의존)
│  │  ├─ random.js             ⏳ 시드 기반 난수 생성기
│  │  ├─ demand.js             ⏳ 대학가 수요 모델(요일, 시험기간, 방학 등)
│  │  ├─ inventory.js          ⏳ 입고일별 재고 묶음(FIFO), 유통기한 폐기
│  │  ├─ engine.js             ⏳ 일 단위 루프: 입고 → 판매 → 마감 할인 → 폐기 → 발주
│  │  └─ metrics.js            ⏳ 매출, 이익, 폐기율, 품절률 등 지표
│  ├─ strategies/              ⏳ 비교 대상 전략 (공통 인터페이스)
│  │  ├─ fixedOrder.js         ⏳ 고정 발주
│  │  ├─ targetStock.js        ⏳ 목표 재고 보충
│  │  └─ movingAverage.js      ⏳ 이동평균 발주
│  ├─ agent/
│  │  └─ adaptiveAgent.js      ⏳ 적응형 자율 발주 + 마감 할인 에이전트
│  ├─ ui/                      ⏳ DOM 렌더링, 차트, 이벤트 처리
│  └─ main.js                  ⏳ 브라우저 진입 모듈
├─ tests/
│  └─ products.test.js         ✅ 상품 설정 검증 테스트
├─ docs/
│  └─ ARCHITECTURE.md          ✅ 이 문서
└─ package.json                ✅ 테스트 스크립트 (의존성 없음)
```

## 모듈 의존 방향

```
config ← sim ← strategies / agent ← ui ← main.js
```

아래 계층은 위 계층을 모른다. 전략과 에이전트는 같은 인터페이스
(예: `decideOrders(state) → { [productId]: qty }`, 에이전트는 마감 할인 결정도 추가)를 구현한다.
그래서 엔진은 어떤 전략이 들어와도 똑같이 실행한다. 인터페이스 세부는 엔진 단계에서 확정한다.

## 상품 설정 (`src/config/products.js`)

| id | 상품 | 매입가 | 판매가 | 보관기한 |
|---|---|---:|---:|---:|
| sandwich | 샌드위치 | 3,000원 | 6,000원 | 1일 |
| bagel | 베이글 | 1,800원 | 4,000원 | 2일 |
| cake | 조각 케이크 | 3,500원 | 7,000원 | 3일 |
| pudding | 푸딩 | 1,500원 | 4,000원 | 5일 |
| cookie | 쿠키 | 1,000원 | 2,800원 | 7일 |

- `shelfLifeDays`는 **입고일을 포함해 판매할 수 있는 일수**다. 1일이면 입고 당일 마감 후 폐기한다.
- 모듈을 불러올 때 설정을 검증하고, 잘못된 값이면 즉시 예외를 던진다.
- 내보내는 목록과 객체는 `Object.freeze`로 고정해, 다른 모듈이 실수로 바꾸지 못하게 한다.
- 제공 API: `PRODUCTS`, `PRODUCT_IDS`, `getProduct`, `hasProduct`, `getUnitMargin`, `getMarginRate`,
  `validateProduct`, `validateProductCatalog`

## 테스트

```bash
npm test
```
