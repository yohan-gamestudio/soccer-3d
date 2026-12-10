// 싱글플레이 진입점: 사람 입력(home 슬롯) + AI(나머지 전원) → sim 고정 스텝 → 렌더.
import { createMatch, step, DT, TEAM_NAMES, gameMinute } from './sim.js';
import { aiInputs } from './ai.js';
import { createInput, KEY_HELP, keyLabel } from './input.js';
import { createRenderer } from './render.js';

const $ = id => document.getElementById(id);
const HUMAN_SLOT = 'home';

let state = createMatch((Date.now() & 0xffff) || 1);
let prev = snap(state);
let mode = 'menu'; // menu | playing | paused | ended
const view = createRenderer($('view'), state);
const input = createInput(window, { onPause: togglePause });
input.setEnabled(false);

function snap(s) {
  return { players: s.players.map(p => ({ x: p.x, y: p.y, dir: p.dir })), ball: { x: s.ball.x, y: s.ball.y, z: s.ball.z } };
}

// ---- 키 표
function fillKeys(table) {
  table.innerHTML = '<tr><th>키</th><th>공격</th><th>수비</th></tr>' +
    KEY_HELP.map(([a, att, def]) => `<tr><td><kbd>${keyLabel(a)}</kbd></td><td>${att}</td><td>${def}</td></tr>`).join('');
}
fillKeys($('keysStart')); fillKeys($('keysPause'));

// ---- 화면 전환
function show(id, on) { $(id).classList.toggle('hidden', !on); }
function start() {
  state = createMatch((Date.now() & 0xffff) || 1);
  prev = snap(state);
  mode = 'playing';
  show('menu', false); show('end', false); show('pause', false); show('hud', true);
  input.setEnabled(true);
  banner('KICK OFF', '', 1200);
}
function togglePause() {
  if (mode === 'playing') { mode = 'paused'; show('pause', true); input.setEnabled(false); }
  else if (mode === 'paused') { mode = 'playing'; show('pause', false); input.setEnabled(true); }
}
function endMatch() {
  mode = 'ended'; input.setEnabled(false);
  const [h, a] = state.score;
  $('final').textContent = `${TEAM_NAMES[0]} ${h} - ${a} ${TEAM_NAMES[1]}`;
  $('verdict').textContent = h > a ? '승리! 🏆' : h < a ? '패배… 다시 도전해 보세요' : '무승부';
  show('end', true);
}
$('startBtn').onclick = start;
$('againBtn').onclick = start;
$('resumeBtn').onclick = togglePause;
$('quitBtn').onclick = () => { mode = 'menu'; show('pause', false); show('hud', false); show('menu', true); };
addEventListener('keydown', e => {
  if (e.code === 'Enter' && (mode === 'menu' || mode === 'ended')) start();
});

// ---- 연출
let bannerTimer = 0, toastTimer = 0;
function banner(text, small = '', ms = 2200) {
  $('banner').innerHTML = text + (small ? `<small>${small}</small>` : '');
  $('banner').classList.add('on'); clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => $('banner').classList.remove('on'), ms);
}
function toast(text, ms = 1300) {
  $('toast').textContent = text; $('toast').classList.add('on'); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}
const RESTART_NAMES = { throwin: '스로인', corner: '코너킥', goalkick: '골킥' };
function handleEvents(s) {
  for (const e of s.events) {
    if (e.type === 'goal') {
      const scorer = s.players[e.scorer];
      const who = scorer ? `${TEAM_NAMES[scorer.team]} #${scorer.num}` + (scorer.team !== e.team ? ' (자책골)' : '') : '';
      banner('GOAL!', `${TEAM_NAMES[e.team]} · ${who} · ${gameMinute(s)}'`, 2600);
    } else if (e.type === 'restart') toast(`${RESTART_NAMES[e.kind]} — ${TEAM_NAMES[e.team]}`);
    else if (e.type === 'save' && !e.parry) toast('세이브!');
    else if (e.type === 'post') toast('골대 맞고 나옴!');
    else if (e.type === 'fulltime') setTimeout(endMatch, 1200);
  }
}

// ---- 루프
let acc = 0, last = performance.now(), fpsN = 0, fpsT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  fpsN++; fpsT += dt; if (fpsT > 1) { $('fps').textContent = `${fpsN} fps`; fpsN = 0; fpsT = 0; }

  if (mode === 'playing') {
    acc += dt;
    while (acc >= DT) {
      prev = snap(state);
      const human = input.consume(state, HUMAN_SLOT);
      step(state, { ...aiInputs(state), [HUMAN_SLOT]: human }, DT);
      handleEvents(state);
      acc -= DT;
    }
  } else if (mode === 'menu') {
    // 메뉴 뒤로 AI끼리 경기
    acc += dt;
    while (acc >= DT) { prev = snap(state); step(state, aiInputs(state), DT); acc -= DT; if (state.phase === 'fulltime') state = createMatch(state.tick); }
  }
  const alpha = mode === 'playing' || mode === 'menu' ? acc / DT : 1;
  view.render(state, prev, alpha, mode === 'paused' ? 0 : dt, mode === 'playing' ? state.slots[HUMAN_SLOT].active : null);

  $('score').textContent = `${state.score[0]} - ${state.score[1]}`;
  $('clock').textContent = `${gameMinute(state)}'`;
  const c = input.charge();
  $('power').classList.toggle('on', c > 0);
  $('powerFill').style.width = `${c * 100}%`;
}
requestAnimationFrame(frame);
window.__game = { get state() { return state; }, start, view };
