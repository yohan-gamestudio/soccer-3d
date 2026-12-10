// 키보드 → 액션 이름 Cmd. 키 배치는 여기 KEYMAP 한 곳에서만 정한다.
// KeyboardEvent.code 를 쓰므로 한글 입력기 상태와 상관없이 동작한다.

export const KEYMAP = {
  up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
  pass: ['KeyS'],      // 공격: 땅볼 패스          / 수비: 탭 = 서서 태클, 누름 = 견제(붙어 따라가기)
  lob: ['KeyA'],       // 공격: 로빙 패스·크로스     / 수비: 누름 = 동료 압박
  through: ['KeyW'],   // 공격: 스루패스
  shoot: ['KeyD'],     // 공격: 슛 (누른 시간 = 파워) / 수비: 슬라이딩 태클
  sprint: ['KeyE'],    // 누르는 동안 전력질주
  switch: ['KeyQ'],    // 선수 전환
  pause: ['Escape'],
};

// 시작·일시정지 화면 표: [동작 키, 공격, 수비]
export const KEY_HELP = [
  ['move', '이동', '이동'],
  ['pass', '땅볼 패스', '탭: 태클 / 누름: 견제'],
  ['lob', '로빙 패스·크로스', '누름: 동료 압박'],
  ['through', '스루패스', '-'],
  ['shoot', '슛 (누른 만큼 파워)', '슬라이딩 태클'],
  ['sprint', '전력질주 (누르는 동안)', '전력질주'],
  ['switch', '-', '선수 전환'],
  ['pause', '일시정지', '일시정지'],
];

export function keyLabel(action) {
  if (action === 'move') return '← ↑ → ↓';
  return (KEYMAP[action] || []).map(c => c.replace(/^Key/, '').replace(/^Digit/, '').replace('Escape', 'Esc')
    .replace('ShiftLeft', 'Shift').replace('Space', 'Space')).join(' / ');
}

const SHOT_FULL_MS = 1000;
const TAP_MS = 220;

export function createInput(target = window, { onPause } = {}) {
  const byCode = {};
  for (const [a, codes] of Object.entries(KEYMAP)) for (const c of codes) byCode[c] = a;
  const held = new Set();     // 눌린 액션
  const downAt = {};          // 액션별 누른 시각
  const raw = [];             // {action, type:'down'|'up', ms}
  let enabled = true;

  target.addEventListener('keydown', e => {
    const a = byCode[e.code];
    if (!a) return;
    e.preventDefault();
    if (e.repeat) return;
    if (a === 'pause') { onPause && onPause(); return; }
    if (!enabled) return;
    held.add(a); downAt[a] = performance.now();
    raw.push({ action: a, type: 'down' });
  });
  target.addEventListener('keyup', e => {
    const a = byCode[e.code];
    if (!a || !held.has(a)) return;
    held.delete(a);
    raw.push({ action: a, type: 'up', ms: performance.now() - downAt[a] });
  });
  target.addEventListener('blur', () => { held.clear(); raw.length = 0; });

  let charging = false;

  // 한 시뮬레이션 틱마다 한 번 부른다. 공격/수비 맥락에 따라 키를 액션으로 바꾼다.
  // flip: 카메라를 반대편 사이드라인에 둔 경우(온라인 away). 화면 기준 방향키를 경기장 좌표로 뒤집는다.
  function consume(state, slotName = 'home', { flip = false } = {}) {
    const slot = state.slots[slotName];
    const me = state.players[slot.active];
    const b = state.ball;
    const owner = b.owner >= 0 ? state.players[b.owner] : null;
    const attacking = owner ? owner.team === slot.team : Math.hypot(b.x - me.x, b.y - me.y) < 1.6;

    const f = flip ? -1 : 1;
    const cmd = {
      moveX: f * ((held.has('right') ? 1 : 0) - (held.has('left') ? 1 : 0)),
      moveY: f * ((held.has('down') ? 1 : 0) - (held.has('up') ? 1 : 0)),
      sprint: held.has('sprint'),
    };
    if (!attacking) {
      cmd.contain = held.has('pass') && performance.now() - downAt.pass > TAP_MS;
      cmd.teammateContain = held.has('lob');
    }
    for (const ev of raw) {
      const { action: a, type } = ev;
      if (a === 'switch' && type === 'down') cmd.switch = true;
      if (attacking) {
        if (type === 'down' && (a === 'pass' || a === 'lob' || a === 'through')) cmd[a] = true;
        if (a === 'shoot' && type === 'down') charging = true;
        if (a === 'shoot' && type === 'up' && charging) { cmd.shoot = Math.max(0.15, Math.min(1, ev.ms / SHOT_FULL_MS)); charging = false; }
      } else {
        if (a === 'pass' && type === 'up' && ev.ms <= TAP_MS) cmd.tackle = true;
        if (a === 'shoot' && type === 'down') { cmd.slide = true; charging = false; }
        if (a === 'shoot' && type === 'up') charging = false;
      }
    }
    raw.length = 0;
    return cmd;
  }

  return {
    consume,
    charge: () => (charging && held.has('shoot') ? Math.min(1, (performance.now() - downAt.shoot) / SHOT_FULL_MS) : 0),
    setEnabled(v) { enabled = v; if (!v) { held.clear(); raw.length = 0; charging = false; } },
  };
}
