// 멀티플레이 공용: 스냅샷 직렬화·해석, 입력 정리. 브라우저와 Node 서버가 같이 쓴다 (DOM·THREE 없음).
//
// 프로토콜 (JSON, WebSocket /ws)
//  클라 → 서버
//   {t:'create'}                         방 만들기 → home 자리
//   {t:'join', room}                     방 참가 → 빈 자리(보통 away)
//   {t:'ready'}                          준비 (둘 다 준비하면 킥오프, 경기 끝난 뒤엔 재경기)
//   {t:'input', seq, cmd}                액션 이름 기반 Cmd (input.js 가 만든 것). 클라가 60Hz 로 틱마다 1개씩 보내고,
//                                        서버는 사이드별 큐에 쌓아 시뮬 1틱에 1개씩 꺼내 쓴다 (큐가 비면 마지막 지속 키 유지).
//   {t:'input', seq, cmds:[...]}         여러 틱 묶음. seq 는 마지막 cmd 의 번호
//   {t:'ping', c}                        RTT 측정
//  서버 → 클라
//   {t:'joined', room, side}             side = 'home' | 'away'
//   {t:'room', room, phase, seats:{home,away}, ready:{home,away}}   방 상태 (lobby | playing | ended)
//   {t:'snap', ...encodeSnapshot}        30Hz. ack = [home, away] 각 사이드의 마지막으로 반영한 입력 seq (클라 예측 재조정용)
//   {t:'notice', text}                   알림 (상대 나감 등)
//   {t:'error', code, text}
//   {t:'pong', c}

export const SNAP_EVERY = 2;          // 60Hz 시뮬 기준 2틱마다 = 30Hz
export const HELD_KEYS = ['moveX', 'moveY', 'sprint', 'contain', 'teammateContain'];
export const PULSE_KEYS = ['pass', 'lob', 'through', 'switch', 'slide', 'tackle'];
export const SIDES = ['home', 'away'];

const r3 = v => Math.round(v * 1000) / 1000;
const r2 = v => Math.round(v * 100) / 100;

// 선수 한 명 = [x, y, dir, vx, vy, kickT, tackleT, stunT]
const PF = ['x', 'y', 'dir', 'vx', 'vy', 'kickT', 'tackleT', 'stunT'];

export function encodeSnapshot(state, events = [], ack = [0, 0]) {
  const p = [];
  for (const q of state.players) p.push(r3(q.x), r3(q.y), r3(q.dir), r2(q.vx), r2(q.vy), r3(q.kickT), r3(q.tackleT), r3(q.stunT));
  const b = state.ball;
  return {
    t: 'snap', tick: state.tick, ph: state.phase, time: r3(state.time), sc: state.score.slice(),
    b: [r3(b.x), r3(b.y), r3(b.z), b.owner, b.passTarget],
    p,
    sl: [state.slots.home.active, state.slots.away.active],
    ack: ack.slice(),
    ev: events,
  };
}

// roster = createMatch() 로 만든 state.players (역할·등번호·팀은 고정이라 보내지 않는다)
export function decodeSnapshot(msg, roster) {
  const players = roster.map((r, i) => {
    const o = { id: r.id, team: r.team, role: r.role, num: r.num, kickKind: '' };
    for (let k = 0; k < PF.length; k++) o[PF[k]] = msg.p[i * PF.length + k];
    return o;
  });
  const [x, y, z, owner, passTarget] = msg.b;
  return {
    tick: msg.tick, phase: msg.ph, time: msg.time, score: msg.sc,
    players,
    ball: { x, y, z, owner, passTarget },
    slots: { home: { team: 0, active: msg.sl[0] }, away: { team: 1, active: msg.sl[1] } },
    ack: msg.ack || [0, 0],
    events: msg.ev || [],
  };
}

// 두 스냅샷 사이 보간본 (렌더용). 위치·방향만 섞고 나머지는 뒤 스냅샷 값을 쓴다.
export function lerpSnapshot(a, b, t) {
  const lerpAngle = (x, y) => { let d = y - x; d = Math.atan2(Math.sin(d), Math.cos(d)); return x + d * t; };
  return {
    ...b,
    players: b.players.map((p, i) => {
      const q = a.players[i];
      return { ...p, x: q.x + (p.x - q.x) * t, y: q.y + (p.y - q.y) * t, dir: lerpAngle(q.dir, p.dir) };
    }),
    ball: { ...b.ball, x: a.ball.x + (b.ball.x - a.ball.x) * t, y: a.ball.y + (b.ball.y - a.ball.y) * t, z: a.ball.z + (b.ball.z - a.ball.z) * t },
  };
}

const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0);

// 클라가 보낸 cmd 를 믿지 않고 알려진 필드만 골라 범위를 자른다.
export function sanitizeCmd(c) {
  const out = { held: {}, pulse: {} };
  if (!c || typeof c !== 'object') return out;
  out.held.moveX = num(c.moveX, -1, 1);
  out.held.moveY = num(c.moveY, -1, 1);
  out.held.sprint = c.sprint === true;
  out.held.contain = c.contain === true;
  out.held.teammateContain = c.teammateContain === true;
  for (const k of PULSE_KEYS) if (c[k] === true) out.pulse[k] = true;
  const s = num(c.shoot, 0, 1);
  if (s > 0) out.pulse.shoot = Math.max(0.1, s);
  return out;
}

export function hasPulse(cmd) {
  return PULSE_KEYS.some(k => cmd[k]) || cmd.shoot > 0;
}

export function heldEqual(a, b) {
  return !!a && !!b && HELD_KEYS.every(k => (a[k] || 0) === (b[k] || 0));
}

// 헷갈리는 글자(0 O 1 I L)를 뺀 방 코드
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function makeRoomCode(rnd = Math.random, len = 4) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_CHARS[Math.floor(rnd() * CODE_CHARS.length)];
  return s;
}
export const isRoomCode = s => typeof s === 'string' && /^[A-Z2-9]{4,5}$/.test(s);

// ---------------------------------------------------------------- 클라 예측
// 서버 스냅샷의 내 선수(base)에서 시작해, 서버가 아직 반영하지 않은 입력(seq > ack)을 다시 적용한 위치.
// history = [{ seq, cmd }] (보낸 순서). env = 스냅샷 state ({phase, ball, players}).
// predictStep 은 sim.js 것을 넘겨받는다 (net.js 가 sim 에 묶이지 않게).
const PRED_FIELDS = ['id', 'team', 'role', 'x', 'y', 'dir', 'vx', 'vy', 'kickT', 'tackleT', 'stunT'];
export function reconcile(base, history, ack, env, predictStep, dt = 1 / 60) {
  const p = { noPickT: 0, kickKind: '' };
  for (const k of PRED_FIELDS) p[k] = base[k];
  for (const h of history) if (h.seq > ack) predictStep(p, h.cmd, dt, env);
  return p;
}
