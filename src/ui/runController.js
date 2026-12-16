/**
 * 시뮬레이션 실행 상태 관리 (DOM 비의존: 브라우저와 Node 테스트에서 같은 코드)
 *
 * 화면이 구분해야 하는 상태를 서로 섞지 않고 따로 보관한다.
 *   - lastGood: 마지막 정상 실행 결과(설정 + 화면 준비까지 끝난 결과 묶음). 실행이 끝까지 성공해야만 바뀐다.
 *   - running:  지금 실행 중인가
 *   - attempt:  가장 최근 실행 시도(설정, 진행 단계, 성공·실패, 오류)
 * 현재 입력 설정은 화면(폼)이 가지고 있으며, describeRunState()에 넘겨 결과가 "현재 결과"인지
 * "이전 결과"인지 판단한다.
 *
 * 실행은 세 단계다.
 *   1) execute(settings): 기존 운영 엔진으로 시뮬레이션 실행 (비동기)
 *   2) prepare(run, settings): 대시보드 데이터 만들기와 화면 그리기 준비. 확정된 상태를 바꾸지 않고
 *      새 결과 묶음을 돌려줘야 한다(실패하면 예외).
 *   3) commit(bundle, settings) (선택): 준비한 결과를 실제 화면에 적용한다. 실패하면 화면을 적용 전 상태로 되돌린 뒤
 *      예외를 던져야 한다(되돌리기는 화면 쪽 책임).
 * 세 단계가 모두 성공한 뒤에만 lastGood을 새 묶음으로 바꾼다. 어느 단계에서든 실패하면 lastGood은 그대로 두고
 * attempt를 실패로 기록한다. 그래서 lastGood과 실제 화면에 보이는 결과가 어긋나지 않는다. 실패 기록은 다음 실행이 성공할 때까지 유지된다(입력값을 되돌려도 사라지지 않음).
 * 실행 중에 다시 start()를 부르면 아무것도 하지 않는다(중복 실행 방지).
 */

/**
 * @param {{
 *   execute: (settings: object, options: { onProgress?: Function }) => Promise<object>,
 *   prepare: (run: object, settings: object) => object,
 *   commit?: (bundle: object, settings: object) => void,
 * }} deps
 */
export function createRunController({ execute, prepare, commit }) {
  const state = { lastGood: null, running: false, attempt: null, attemptCount: 0 };

  async function start(settings, { onProgress } = {}) {
    if (state.running) return Object.freeze({ status: 'ignored', reason: 'running' });
    state.running = true;
    state.attemptCount += 1;
    const id = state.attemptCount;
    let stage = 'execute';
    state.attempt = Object.freeze({ id, settings, status: 'running', stage, error: null });
    try {
      const run = await execute(settings, { onProgress });
      stage = 'prepare';
      state.attempt = Object.freeze({ id, settings, status: 'running', stage, error: null });
      const bundle = prepare(run, settings);
      if (!bundle || typeof bundle !== 'object') throw new Error('결과 화면을 준비하지 못했습니다.');
      if (commit) {
        stage = 'commit';
        state.attempt = Object.freeze({ id, settings, status: 'running', stage, error: null });
        commit(bundle, settings);
      }
      state.lastGood = Object.freeze({ attemptId: id, settings, bundle });
      state.attempt = Object.freeze({ id, settings, status: 'succeeded', stage: null, error: null });
      return Object.freeze({ status: 'succeeded', bundle });
    } catch (error) {
      state.attempt = Object.freeze({ id, settings, status: 'failed', stage, error });
      return Object.freeze({ status: 'failed', stage, error });
    } finally {
      state.running = false;
    }
  }

  return {
    start,
    isRunning: () => state.running,
    getLastGood: () => state.lastGood,
    getAttempt: () => state.attempt,
    getState: () => Object.freeze({ ...state }),
  };
}

/**
 * 화면 표시 상태를 정한다.
 * @param {{ lastGood: object | null, running: boolean, attempt: object | null }} state createRunController().getState()
 * @param {{ ok: boolean, settings?: object }} formValidation 현재 입력값 검사 결과 (validateSettings)
 * @param {(a: object, b: object) => boolean} sameSettings
 * @returns {{
 *   phase: 'idle' | 'running' | 'succeeded' | 'failed',
 *   hasResult: boolean,
 *   resultIsCurrent: boolean,
 *   staleReason: null | 'running' | 'last-run-failed' | 'invalid-input' | 'settings-changed',
 *   failure: null | { stage: string, error: unknown, settings: object },
 * }}
 *   resultIsCurrent: 표시 중인 결과가 현재 입력 설정의 최신 정상 결과인가.
 *   staleReason: 결과가 있지만 현재 결과가 아닌 이유. 우선순위: 실행 중 > 최근 실행 실패 > 입력 오류 > 설정 변경.
 */
export function describeRunState(state, formValidation, sameSettings) {
  const { lastGood, running, attempt } = state;
  const phase = running ? 'running' : attempt ? attempt.status : 'idle';
  const failure = !running && attempt && attempt.status === 'failed' ? Object.freeze({ stage: attempt.stage, error: attempt.error, settings: attempt.settings }) : null;
  if (!lastGood) return Object.freeze({ phase, hasResult: false, resultIsCurrent: false, staleReason: null, failure });
  let staleReason = null;
  if (running) staleReason = 'running';
  else if (failure) staleReason = 'last-run-failed';
  else if (!formValidation || !formValidation.ok) staleReason = 'invalid-input';
  else if (!sameSettings(formValidation.settings, lastGood.settings)) staleReason = 'settings-changed';
  return Object.freeze({ phase, hasResult: true, resultIsCurrent: staleReason === null, staleReason, failure });
}
