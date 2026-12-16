/**
 * 웹 UI 진입점 (브라우저 전용)
 *
 * 세 화면(시뮬레이션 / 공식 평가 결과 / 모델 및 전략 설명)을 탭으로 바꾼다. 주소의 #simulation, #official, #model로도 바로 열 수 있다.
 * 공식 평가 결과와 모델 설명은 처음 열 때 한 번만 그린다. 페이지를 열어도 시뮬레이션이나 공식 평가를 자동으로 실행하지 않는다.
 * 핵심 코드(src/sim, src/agent, src/strategies, src/config, src/experiment)는 이 파일과 src/ui를 import하지 않는다.
 */
import { createSimulationView } from './ui/views/simulationView.js';
import { renderOfficialView } from './ui/views/officialView.js';
import { renderModelView } from './ui/views/modelView.js';

const TABS = Object.freeze(['simulation', 'official', 'model']);

function start() {
  const tabs = TABS.map((id) => document.getElementById(`tab-${id}`));
  const panels = TABS.map((id) => document.getElementById(`panel-${id}`));
  const rendered = new Set();
  let simulation = null;
  let current = null;

  function ensureRendered(id) {
    if (rendered.has(id)) return;
    const panel = document.getElementById(`panel-${id}`);
    try {
      if (id === 'simulation') simulation = createSimulationView(panel);
      else if (id === 'official') renderOfficialView(panel);
      else renderModelView(panel);
      rendered.add(id);
    } catch (error) {
      panel.textContent = '';
      const p = document.createElement('p');
      p.className = 'callout callout-error';
      p.setAttribute('role', 'alert');
      p.textContent = '화면을 표시하는 중 오류가 발생했습니다. 페이지를 새로 고쳐 주세요.';
      panel.append(p);
      console.error(error);
    }
  }

  function activate(id, { focus = false, updateHash = true } = {}) {
    if (!TABS.includes(id)) id = 'simulation';
    if (current === id) return;
    if (current === 'simulation' && simulation) simulation.deactivate(); // 일별 재생 타이머 정리
    current = id;
    TABS.forEach((tid, i) => {
      const selected = tid === id;
      tabs[i].setAttribute('aria-selected', String(selected));
      tabs[i].tabIndex = selected ? 0 : -1;
      panels[i].hidden = !selected;
    });
    ensureRendered(id);
    if (updateHash && location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
    if (focus) tabs[TABS.indexOf(id)].focus();
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => activate(TABS[i]));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = (i + 1) % TABS.length;
      else if (event.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = TABS.length - 1;
      if (next === null) return;
      event.preventDefault();
      activate(TABS[next], { focus: true });
    });
  });

  window.addEventListener('hashchange', () => activate(location.hash.slice(1), { updateHash: false }));

  const boot = document.getElementById('boot-message');
  if (boot) boot.hidden = true;
  document.getElementById('app').hidden = false;
  activate(location.hash.slice(1) || 'simulation', { updateHash: Boolean(location.hash) });
}

start();
