# Autonomous Café Operations Agent

가상의 대학가 카페에서 **적응형 에이전트의 자율 발주 및 마감 할인 전략**을
기존 발주 전략 3종(고정 발주, 목표 재고 보충, 이동평균 발주)과 비교하는 웹 기반 시뮬레이터입니다.

- 순수 HTML / CSS / JavaScript, 빌드 과정 없음 (GitHub Pages 배포 가능)
- 외부 AI API를 쓰지 않고, 모든 의사결정을 브라우저 안의 로컬 알고리즘으로 처리
- 사용자가 직접 발주하는 기능 없음. 전략과 에이전트만 발주

## 진행 상황

- [x] 프로젝트 구조 설계, 상품 설정 모듈, 테스트 환경
- [ ] 시뮬레이션 엔진
- [ ] 기존 발주 전략 3종
- [ ] 적응형 에이전트
- [ ] 웹 UI 및 GitHub Pages 배포

자세한 구조는 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)를 참고하세요.

## 테스트

Node.js 20 이상이 필요하며, 설치할 의존성은 없습니다.

```bash
npm test
```
