// 진입점. 싱글플레이: 사람 입력(home) + AI → 로컬 sim 고정 스텝 → 렌더.
// 온라인: 서버가 sim 을 돌리고 스냅샷을 보냄 → 보간해서 렌더, 내 입력만 서버로 보냄 (src/online.js).
import { createMatch, step, DT, TEAM_NAMES, gameMinute } from './sim.js';
import { aiInputs } from './ai.js';
import { createInput, KEY_HELP, keyLabel } from './input.js';
import { createRenderer } from './render.js';
import { createOnline } from './online.js';

const $ = id => document.getElementById(id);

let state = createMatch((Date.now() & 0xffff) || 1);
let prev = snap(state);
// menu | playing | paused | ended  (싱글)   lobby | net | netEnded  (온라인)
let mode = 'menu';
let side = 'home';               // 내가 맡은 자리 (싱글은 항상 home)
let online = null, roomCode = null, roomPhase = null, netPaused = false;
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
const OVERLAYS = ['menu', 'lobby', 'pause', 'end'];
function show(id, on) { $(id).classList.toggle('hidden', !on); }
function only(id) { for (const o of OVERLAYS) show(o, o === id); }

function start() {
  leaveOnline();
  side = 'home'; view.setFlip(false);
  state = createMatch((Date.now() & 0xffff) || 1);
  prev = snap(state);
  mode = 'playing';
  only(null); show('hud', true); show('pauseNote', false);
  input.setEnabled(true);
  banner('KICK OFF', '', 1200);
}
function togglePause() {
  if (mode === 'playing') { mode = 'paused'; show('pause', true); input.setEnabled(false); }
  else if (mode === 'paused') { mode = 'playing'; show('pause', false); input.setEnabled(true); }
  else if (mode === 'net') {
    netPaused = !netPaused;
    show('pause', netPaused); show('pauseNote', true); input.setEnabled(!netPaused);
  }
}
function toMenu() {
  leaveOnline();
  mode = 'menu'; view.setFlip(false); side = 'home';
  state = createMatch((Date.now() & 0xffff) || 1); prev = snap(state);
  only('menu'); show('hud', false); input.setEnabled(false);
  history.replaceState(null, '', location.pathname);
}
function verdict([h, a], mine) {
  const my = mine === 'home' ? h : a, their = mine === 'home' ? a : h;
  return my > their ? '승리! 🏆' : my < their ? '패배… 다시 도전해 보세요' : '무승부';
}
function endMatch() {
  if (mode !== 'playing' && mode !== 'net') return;
  const sc = mode === 'net' ? online.latest().score : state.score;
  const wasNet = mode === 'net';
  mode = wasNet ? 'netEnded' : 'ended';
  input.setEnabled(false); netPaused = false; show('pause', false);
  $('final').textContent = `${TEAM_NAMES[0]} ${sc[0]} - ${sc[1]} ${TEAM_NAMES[1]}`;
  $('verdict').textContent = verdict(sc, side);
  $('againBtn').textContent = wasNet ? '재경기 준비 (Enter)' : '다시 하기 (Enter)';
  $('endMsg').textContent = '';
  only('end');
}
$('startBtn').onclick = start;
$('againBtn').onclick = () => (mode === 'netEnded' ? readyUp() : start());
$('menuBtn').onclick = toMenu;
$('resumeBtn').onclick = togglePause;
$('quitBtn').onclick = toMenu;
addEventListener('keydown', e => {
  if (e.code !== 'Enter' || e.target.tagName === 'INPUT') return;
  if (mode === 'menu' || mode === 'ended') start();
  else if (mode === 'lobby' || mode === 'netEnded') readyUp();
});

// ---- 온라인
function leaveOnline() {
  if (online) { online.close(); online = null; }
  roomCode = null; roomPhase = null; netPaused = false;
}
function ensureOnline() {
  if (online) return online;
  online = createOnline({
    onJoined(m) {
      side = m.side; roomCode = m.room;
      view.setFlip(side === 'away');
      history.replaceState(null, '', `?room=${m.room}`);
      $('roomCode').textContent = m.room;
      $('roomLink').value = `${location.origin}${location.pathname}?room=${m.room}`;
      $('youAre').innerHTML = `당신은 <b class="${side === 'home' ? 'c-home' : 'c-away'}">${TEAM_NAMES[side === 'home' ? 0 : 1]}</b> 입니다.`;
    },
    onRoom(m) {
      const was = roomPhase; roomPhase = m.phase;
      const seatText = s => (!m.seats[s] ? '<span class="sub">비어 있음 (AI)</span>' : m.ready[s] ? '✅ 준비 완료' : '⏳ 준비 중') + (s === side ? ' (나)' : '');
      $('seatHome').innerHTML = seatText('home'); $('seatAway').innerHTML = seatText('away');
      const other = side === 'home' ? 'away' : 'home';
      if (m.phase === 'lobby' && mode !== 'netEnded') {
        mode = 'lobby'; only('lobby'); show('hud', false); input.setEnabled(false);
        $('lobbyMsg').textContent = !m.seats[other] ? '상대를 기다리는 중…' : m.ready[side] ? '상대가 준비하면 시작합니다.' : '';
      }
      if (m.phase === 'playing' && was !== 'playing') {
        mode = 'net'; netPaused = false; online.resetSnaps();
        only(null); show('hud', true); show('pauseNote', true); input.setEnabled(true);
        banner('KICK OFF', `${TEAM_NAMES[0]} vs ${TEAM_NAMES[1]}`, 1400);
      }
      if (mode === 'netEnded') {
        $('endMsg').textContent = !m.seats[other] ? '상대가 나갔습니다. 새 상대가 들어오면 재경기할 수 있어요.'
          : m.ready[side] ? (m.ready[other] ? '' : '상대의 재경기 준비를 기다리는 중…') : m.ready[other] ? '상대가 재경기를 원합니다!' : '';
      }
    },
    onEvents(evs, s) { if (mode === 'net') handleEvents(evs, s); },
    onNotice(text) { toast(text, 3000); if (mode === 'lobby') $('lobbyMsg').textContent = text; },
    onError(m) {
      $('menuMsg').textContent = m.text;
      if (mode !== 'menu') toMenu(), ($('menuMsg').textContent = m.text);
    },
    onClose() {
      const was = mode;
      online = null;
      if (was === 'lobby' || was === 'net' || was === 'netEnded') { toMenu(); $('menuMsg').textContent = '서버와 연결이 끊겼습니다.'; }
    },
  });
  return online;
}
function readyUp() { if (online) { online.ready(); $('lobbyMsg').textContent = '준비 완료. 상대를 기다리는 중…'; } }
$('createBtn').onclick = () => { $('menuMsg').textContent = '방을 만드는 중…'; ensureOnline().create(); };
$('joinBtn').onclick = () => {
  const code = $('codeIn').value.trim().toUpperCase();
  if (!/^[A-Z2-9]{4,5}$/.test(code)) { $('menuMsg').textContent = '방 코드는 4~5자입니다.'; return; }
  $('menuMsg').textContent = '참가하는 중…';
  ensureOnline().join(code);
};
$('codeIn').addEventListener('keydown', e => { if (e.code === 'Enter') $('joinBtn').onclick(); });
$('readyBtn').onclick = readyUp;
$('leaveBtn').onclick = toMenu;
$('copyBtn').onclick = () => { $('roomLink').select(); navigator.clipboard?.writeText($('roomLink').value); toast('링크를 복사했습니다'); };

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
function handleEvents(events, s) {
  for (const e of events) {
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

  let shown = state, shownPrev = prev, alpha = 1, controlled = null;
  if (mode === 'playing') {
    acc += dt;
    while (acc >= DT) {
      prev = snap(state);
      const human = input.consume(state, 'home');
      step(state, { ...aiInputs(state), home: human }, DT);
      handleEvents(state.events, state);
      acc -= DT;
    }
    shownPrev = prev; alpha = acc / DT; controlled = state.slots.home.active;
  } else if (mode === 'menu') {
    // 메뉴 뒤로 AI끼리 경기
    acc += dt;
    while (acc >= DT) { prev = snap(state); step(state, aiInputs(state), DT); acc -= DT; if (state.phase === 'fulltime') state = createMatch(state.tick); }
    shownPrev = prev; alpha = acc / DT;
  } else if ((mode === 'net' || mode === 'netEnded' || mode === 'lobby') && online && online.latest()) {
    // 입력은 60Hz 로 만들어 보내고, 화면은 서버 스냅샷 보간본
    if (mode === 'net') {
      acc += dt;
      while (acc >= DT) { online.sendCmd(input.consume(online.latest(), side, { flip: side === 'away' })); acc -= DT; }
    }
    shown = online.view(); shownPrev = null;
    controlled = mode === 'net' ? shown.slots[side].active : null;
  }
  view.render(shown, shownPrev, alpha, mode === 'paused' ? 0 : dt, controlled);

  $('score').textContent = `${shown.score[0]} - ${shown.score[1]}`;
  $('clock').textContent = `${gameMinute(shown)}'`;
  const c = input.charge();
  $('power').classList.toggle('on', c > 0);
  $('powerFill').style.width = `${c * 100}%`;
  $('net').textContent = online && (mode === 'net' || mode === 'netEnded')
    ? `온라인 ${roomCode} · ${side === 'home' ? 'Red Comets' : 'Blue Harbors'} · 핑 ${online.rtt == null ? '-' : Math.round(online.rtt) + 'ms'}` : '';
}
requestAnimationFrame(frame);

// 탭이 숨겨지면 rAF 가 멈춰 입력이 안 나간다 → 정지 입력을 한 번 보내 둔다 (서버도 0.5초 뒤 놓은 것으로 처리)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && online && mode === 'net') { input.setEnabled(false); online.sendCmd({}); }
  else if (!document.hidden && mode === 'net' && !netPaused) input.setEnabled(true);
});

// 링크로 들어오면 바로 참가
const linkRoom = new URLSearchParams(location.search).get('room');
if (linkRoom) { $('menuMsg').textContent = '참가하는 중…'; ensureOnline().join(linkRoom.toUpperCase()); }

window.__game = { get state() { return state; }, get mode() { return mode; }, get online() { return online; }, start, view };
