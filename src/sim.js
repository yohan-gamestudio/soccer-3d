// 순수 축구 시뮬레이션. THREE·DOM 의존 없음 → 브라우저와 Node 서버에서 똑같이 돈다.
// 좌표: x = 경기장 길이(-30..30), y = 폭(-20..20), z = 높이. 홈(team 0)은 +x 쪽 골대를 공격한다.
// step(state, inputs, dt): inputs = { home: Cmd, away: Cmd, p3: Cmd, ... }
//   home/away = 그 팀 "조작 선수"의 사람 입력, pN = N번 선수용(AI) 입력. 같은 Cmd 형식.
// Cmd (액션 이름 기반, 키 매핑은 input.js 에서만):
//   이동·지속: moveX, moveY, sprint, contain(공 가진 상대에게 붙어 따라가기), teammateContain(동료 AI 압박 요청)
//   펄스(한 틱): pass(땅볼), lob(로빙·크로스), through(스루), shoot(0..1 차징값, 뗀 틱에만),
//                switch(선수 전환), slide(슬라이딩 태클), tackle(서서 태클)
//   AI 전용 보조: passTo(받을 선수 id), aimY(슛 겨냥 y)

export const DT = 1 / 60;
export const MATCH_SECONDS = 240;
export const F = {
  halfL: 30, halfW: 20, goalHalfW: 3, goalH: 2.2, netDepth: 1.6,
  penDepth: 9, penHalfW: 9, centerR: 6, ballR: 0.11, postR: 0.07,
};
export const TEAM_NAMES = ['Red Comets', 'Blue Harbors'];
export const ROLES = ['GK', 'DF', 'DF', 'MF', 'FW'];
const NUMBERS = [[1, 4, 5, 8, 10], [1, 3, 6, 7, 9]];
// 포메이션 (공격 방향 +x 기준). 팀 1은 x 를 뒤집어 쓴다.
export const BASE = [[-28, 0], [-17, -8], [-17, 8], [-8, 0], [2, 0]];
const KICK_ATT = [[-28, 0], [-16, -8], [-16, 8], [-8, 0], [-0.6, 0]];
const KICK_DEF = [[-28, 0], [-16, -8], [-16, 8], [-12, 0], [-7.5, 0]];

const GOAL_PAUSE = 3.0, KICKOFF_PAUSE = 1.2, RESTART_PAUSE = 0.8;
const KICK_ANIM = 0.3;

export const attackDir = team => (team === 0 ? 1 : -1);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const hyp = Math.hypot;

// 결정적 난수 (mulberry32). 상태는 state.rng 에 있다.
export function rand(state) {
  let t = (state.rng = (state.rng + 0x6D2B79F5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function createMatch(seed = 1) {
  const players = [];
  for (let team = 0; team < 2; team++) {
    for (let i = 0; i < 5; i++) {
      players.push({
        id: team * 5 + i, team, role: ROLES[i], num: NUMBERS[team][i],
        x: 0, y: 0, vx: 0, vy: 0, dir: 0,
        tackleT: 0, stunT: 0, kickT: 0, kickKind: '', noPickT: 0,
      });
    }
  }
  const state = {
    tick: 0, time: 0, phase: 'kickoff', phaseT: 0, score: [0, 0], rng: (seed >>> 0) || 1,
    players,
    ball: { x: 0, y: 0, z: F.ballR, vx: 0, vy: 0, vz: 0, owner: -1, ownedAt: 0, lastTouch: -1, lastTeam: 0, passTarget: -1 },
    slots: { home: { team: 0, active: 4, auto: true, cool: 0 }, away: { team: 1, active: 9, auto: true, cool: 0 } },
    restart: null, lastGoal: null, events: [],
  };
  setupKickoff(state, 0);
  return state;
}

export function setupKickoff(state, team) {
  for (const p of state.players) {
    const pos = (p.team === team ? KICK_ATT : KICK_DEF)[p.id % 5];
    const d = attackDir(p.team);
    p.x = pos[0] * d; p.y = pos[1]; p.vx = p.vy = 0;
    p.dir = d > 0 ? 0 : Math.PI;
    p.tackleT = p.stunT = p.kickT = p.noPickT = 0;
  }
  const b = state.ball;
  Object.assign(b, { x: 0, y: 0, z: F.ballR, vx: 0, vy: 0, vz: 0, owner: team * 5 + 4, ownedAt: state.tick, lastTouch: team * 5 + 4, lastTeam: team, passTarget: -1 });
  state.phase = 'kickoff'; state.phaseT = 0; state.restart = null;
  for (const s of Object.values(state.slots)) s.active = s.team * 5 + 4;
}

const IDLE = {};
function cmdFor(state, p, inputs) {
  for (const [name, s] of Object.entries(state.slots)) {
    if (s.team === p.team && s.active === p.id && inputs[name]) return inputs[name];
  }
  return inputs['p' + p.id] || IDLE;
}
const isHumanSlot = (state, team, inputs) =>
  Object.entries(state.slots).some(([n, s]) => s.team === team && inputs[n]);

function dist2(a, b) { return hyp(a.x - b.x, a.y - b.y); }

function nearestTo(state, team, x, y, { excludeGK = true, exclude = -1 } = {}) {
  let best = null, bd = Infinity;
  for (const p of state.players) {
    if (p.team !== team || p.id === exclude || (excludeGK && p.role === 'GK')) continue;
    const d = hyp(p.x - x, p.y - y);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

function inOwnBox(p, x, y) {
  const own = -attackDir(p.team);
  return x * own > F.halfL - F.penDepth && Math.abs(y) < F.penHalfW;
}

// ---------------------------------------------------------------- step
export function step(state, inputs = {}, dt = DT) {
  state.events = [];
  state.tick++;
  state.phaseT += dt;
  const ph = state.phase;
  if (ph === 'fulltime') return state;

  if (ph === 'kickoff') {
    if (state.phaseT >= KICKOFF_PAUSE) { state.phase = 'play'; state.phaseT = 0; state.events.push({ type: 'whistle' }); }
    attachBall(state);
    return state;
  }

  if (ph === 'play' || ph === 'restart') state.time += dt;
  if (ph === 'restart' && state.phaseT >= RESTART_PAUSE) { state.phase = 'play'; state.phaseT = 0; }

  updateSlots(state, inputs, dt);

  for (const p of state.players) {
    const cmd = ph === 'goal' ? IDLE : cmdFor(state, p, inputs);
    movePlayer(state, p, cmd, dt);
    if (state.phase === 'play') actions(state, p, cmd, inputs);
  }
  separate(state);
  updateBall(state, dt);

  if (state.phase === 'goal' && state.phaseT >= GOAL_PAUSE) {
    if (state.time >= MATCH_SECONDS) endMatch(state);
    else setupKickoff(state, 1 - state.lastGoal.team);
  } else if (state.time >= MATCH_SECONDS && state.phase === 'play') {
    endMatch(state);
  }
  return state;
}

function endMatch(state) {
  state.phase = 'fulltime'; state.phaseT = 0;
  state.ball.owner = -1;
  state.events.push({ type: 'fulltime' });
}

function updateSlots(state, inputs, dt) {
  const b = state.ball;
  for (const [name, s] of Object.entries(state.slots)) {
    s.cool = Math.max(0, s.cool - dt);
    const inp = inputs[name];
    s.press = !!(inp && inp.teammateContain);
    s.human = !!inp;
    if (!inp) continue;
    const owner = b.owner >= 0 ? state.players[b.owner] : null;
    if (owner && owner.team === s.team) { s.active = owner.id; continue; }
    if (inp.switch) {
      const n = nearestTo(state, s.team, b.x, b.y, { exclude: s.active });
      if (n) { s.active = n.id; s.cool = 0.6; }
      continue;
    }
    if (s.auto && s.cool <= 0) {
      if (b.passTarget >= 0 && state.players[b.passTarget].team === s.team) { s.active = b.passTarget; continue; }
      const n = nearestTo(state, s.team, b.x, b.y);
      const cur = state.players[s.active];
      if (n && n.id !== cur.id && (cur.role === 'GK' || dist2(cur, b) - dist2(n, b) > 3)) { s.active = n.id; s.cool = 0.5; }
    }
  }
}

function movePlayer(state, p, cmd, dt) { stepPlayerMove(p, cmd, dt, state); }

// 선수 한 명의 이동 물리 (가속·최고속·스프린트·방향 전환·태클 돌진·경계).
// env 는 { phase, ball, players } 만 읽는다 → 서버 sim 과 클라 예측(online.js)이 같은 코드를 쓴다.
export function stepPlayerMove(p, cmd, dt, env) {
  const state = env;
  p.kickT = Math.max(0, p.kickT - dt);
  p.noPickT = Math.max(0, p.noPickT - dt);
  const frozen = (state.phase === 'restart' && state.ball.owner === p.id);
  let tx = 0, ty = 0, acc = 24;
  if (p.stunT > 0) { p.stunT -= dt; acc = 10; }
  else if (p.tackleT > 0) {
    p.tackleT -= dt;
    const sp = 4 + 10 * Math.max(0, p.tackleT);
    tx = Math.cos(p.dir) * sp; ty = Math.sin(p.dir) * sp; acc = 40;
  } else if (!frozen) {
    let mx = cmd.moveX || 0, my = cmd.moveY || 0;
    const b = state.ball;
    if (cmd.contain && b.owner >= 0 && state.players[b.owner].team !== p.team) {
      // 견제: 공과 우리 골대 사이, 공에서 1.3m 지점으로 붙는다
      const gx = -attackDir(p.team) * F.halfL;
      const ox = gx - b.x, oy = -b.y, ol = hyp(ox, oy) || 1;
      const cx = b.x + (ox / ol) * 1.3, cy = b.y + (oy / ol) * 1.3;
      const dx = cx - p.x, dy = cy - p.y, dl = hyp(dx, dy);
      if (dl > 0.15) { const k = Math.min(1, dl / 1.5); mx = (dx / dl) * k; my = (dy / dl) * k; } else { mx = my = 0; }
    }
    const m = hyp(mx, my);
    if (m > 1) { mx /= m; my /= m; }
    let max = cmd.sprint ? 7.6 : 5.4;
    if (state.ball.owner === p.id) max *= 0.88;
    if (p.role === 'GK') max = Math.min(max, 6.4);
    tx = mx * max; ty = my * max;
    if (m > 0.1) {
      const want = Math.atan2(my, mx);
      let d = want - p.dir;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const turn = 14 * dt;
      p.dir += clamp(d, -turn, turn);
    }
  }
  if (frozen) { p.vx = p.vy = 0; return; }
  let dvx = tx - p.vx, dvy = ty - p.vy;
  const dl = hyp(dvx, dvy), lim = acc * dt;
  if (dl > lim) { dvx *= lim / dl; dvy *= lim / dl; }
  p.vx += dvx; p.vy += dvy;
  p.x = clamp(p.x + p.vx * dt, -F.halfL - 1.5, F.halfL + 1.5);
  p.y = clamp(p.y + p.vy * dt, -F.halfW - 1.5, F.halfW + 1.5);
}

function separate(state) {
  const ps = state.players;
  for (let i = 0; i < ps.length; i++) {
    for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      const dx = b.x - a.x, dy = b.y - a.y, d = hyp(dx, dy);
      if (d > 0 && d < 0.7) {
        const push = (0.7 - d) / 2, nx = dx / d, ny = dy / d;
        a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
      }
    }
  }
}

// 클라 예측용 한 틱: 서버 step 의 "그 선수 몫"만 흉내 낸다 (이동 → 슬라이딩 시작·킥 동작 표시).
// 공·다른 선수·판정은 건드리지 않는다. 결과는 서버 스냅샷으로 다시 맞춘다.
export function predictStep(p, cmd, dt, env) {
  const ph = env.phase;
  if (ph === 'kickoff' || ph === 'fulltime') return p;
  const c = ph === 'goal' ? IDLE : cmd;
  stepPlayerMove(p, c, dt, env);
  if (ph !== 'play' || p.stunT > 0 || p.tackleT > 0 || p.kickT > 0) return p;
  const b = env.ball;
  const owns = b.owner === p.id;
  const loose = b.owner < 0 && hyp(b.x - p.x, b.y - p.y) < 1.1 && b.z < 1.2;
  if ((owns || loose) && (c.shoot > 0 || c.pass || c.lob || c.through)) {
    p.kickT = KICK_ANIM; p.kickKind = c.shoot > 0 ? 'shot' : c.lob ? 'lob' : c.through ? 'through' : 'pass';
  } else if (!owns && p.role !== 'GK' && c.slide) {
    p.tackleT = 0.5;
    const mx = c.moveX || 0, my = c.moveY || 0;
    if (hyp(mx, my) > 0.2) p.dir = Math.atan2(my, mx);
    else if (b.owner >= 0 || hyp(b.x - p.x, b.y - p.y) < 6) p.dir = Math.atan2(b.y - p.y, b.x - p.x);
  }
  return p;
}

// ---------------------------------------------------------------- actions
function actions(state, p, cmd, inputs) {
  if (p.stunT > 0 || p.tackleT > 0 || p.kickT > 0) return;
  const b = state.ball;
  const owns = b.owner === p.id;
  const loose = b.owner < 0 && p.noPickT <= 0 && hyp(b.x - p.x, b.y - p.y) < 1.1 && b.z < 1.2;
  if (owns || loose) {
    if (cmd.shoot > 0) return shoot(state, p, cmd);
    if (cmd.pass) return pass(state, p, cmd, 'pass');
    if (cmd.lob) return pass(state, p, cmd, 'lob');
    if (cmd.through) return pass(state, p, cmd, 'through');
  }
  if (owns || p.role === 'GK') return;
  if (cmd.slide) {
    p.tackleT = 0.5;
    const mx = cmd.moveX || 0, my = cmd.moveY || 0;
    if (hyp(mx, my) > 0.2) p.dir = Math.atan2(my, mx);
    else if (b.owner >= 0 || hyp(b.x - p.x, b.y - p.y) < 6) p.dir = Math.atan2(b.y - p.y, b.x - p.x);
    state.events.push({ type: 'slide', id: p.id });
  } else if (cmd.tackle && b.owner >= 0 && state.players[b.owner].team !== p.team) {
    standTackle(state, p);
  }
}

// 서서 태클: 가까우면 확률로 공을 뺏고, 놓치면 잠깐 휘청
function standTackle(state, p) {
  const b = state.ball, owner = state.players[b.owner];
  const d = hyp(b.x - p.x, b.y - p.y);
  p.kickT = KICK_ANIM; p.kickKind = 'tackle';
  if (d < 1.4 && !(owner.role === 'GK' && inOwnBox(owner, owner.x, owner.y))) {
    if (rand(state) < 0.6) {
      b.owner = p.id; b.ownedAt = state.tick; b.lastTouch = p.id; b.lastTeam = p.team; b.passTarget = -1;
      owner.noPickT = 0.6; owner.stunT = 0.25;
      state.events.push({ type: 'steal', id: p.id, tackle: true });
      return;
    }
  }
  p.stunT = 0.35;
  state.events.push({ type: 'whiff', id: p.id });
}

function kickBall(state, p, vx, vy, vz, kind) {
  const b = state.ball;
  b.owner = -1;
  b.x = p.x + Math.cos(p.dir) * 0.45; b.y = p.y + Math.sin(p.dir) * 0.45; b.z = Math.max(b.z, F.ballR);
  b.vx = vx; b.vy = vy; b.vz = vz;
  b.lastTouch = p.id; b.lastTeam = p.team; b.kickedAt = state.tick;
  p.noPickT = 0.35; p.kickT = KICK_ANIM; p.kickKind = kind;
  state.events.push({ type: 'kick', id: p.id, kind });
}

// kind: 'pass' | 'lob' | 'through'. 바라보는 방향에 가깝고 너무 멀지 않은 동료를 고른다.
export function choosePassTarget(state, p, kind = 'pass') {
  const fx = Math.cos(p.dir), fy = Math.sin(p.dir), ad = attackDir(p.team);
  // 측면 깊숙이서 로빙 = 크로스: 상대 박스 안쪽 동료 우대
  const cross = kind === 'lob' && p.x * ad > F.halfL - 12 && Math.abs(p.y) > 6;
  let best = null, bs = -Infinity;
  for (const q of state.players) {
    if (q.team !== p.team || q.id === p.id) continue;
    const dx = q.x - p.x, dy = q.y - p.y, d = hyp(dx, dy);
    if (d < 1) continue;
    const cos = (dx * fx + dy * fy) / d;
    let s = cos * 3 - d / 22 - (q.role === 'GK' ? 1.5 : 0);
    if (kind === 'through') s += (dx * ad) / 15;
    if (kind === 'lob') s += d / 30;
    if (cross) s = -hyp(q.x - ad * (F.halfL - 7), q.y) / 4 - (q.role === 'GK' ? 9 : 0);
    if (s > bs) { bs = s; best = q; }
  }
  return best;
}

function pass(state, p, cmd, kind) {
  const target = cmd.passTo != null ? state.players[cmd.passTo] : choosePassTarget(state, p, kind);
  if (!target) return;
  const b = state.ball;
  let ax = target.x + target.vx * 0.5, ay = target.y + target.vy * 0.5;
  if (kind === 'through') { ax = target.x + attackDir(target.team) * 6; ay = target.y + target.vy * 0.4; }
  if (kind === 'lob') { ax = target.x + target.vx * 0.9; ay = target.y + target.vy * 0.9; }
  ax = clamp(ax, -F.halfL + 0.5, F.halfL - 0.5); ay = clamp(ay, -F.halfW + 0.5, F.halfW - 0.5);
  const dx = ax - b.x, dy = ay - b.y, d = Math.max(1, hyp(dx, dy));
  let speed, vz = 0;
  if (kind === 'lob') {
    speed = clamp(d * 0.55 + 6, 9, 20);
    const t = d / speed;
    vz = clamp(4.9 * t, 3, 12);
  } else {
    speed = clamp(Math.sqrt(2 * 3.2 * d) + 3, 7, 22);
    if (d > 26) { speed = clamp(d * 0.75, 16, 24); vz = 5.5; }
  }
  const err = (rand(state) - 0.5) * (kind === 'lob' ? 0.1 : 0.06);
  const ang = Math.atan2(dy, dx) + err;
  p.dir = ang;
  kickBall(state, p, Math.cos(ang) * speed, Math.sin(ang) * speed, vz, kind);
  b.passTarget = target.id;
}

function shoot(state, p, cmd) {
  const power = clamp(cmd.shoot, 0.1, 1);
  const d = attackDir(p.team), gx = F.halfL * d;
  const toGoal = Math.atan2(0 - p.y, gx - p.x);
  let diff = toGoal - p.dir; diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const dist = hyp(gx - p.x, p.y);
  let tx, ty;
  if (Math.abs(diff) < 1.7) {
    let aimY = cmd.aimY;
    if (aimY == null) aimY = (cmd.moveY || 0) * 2.3 + (Math.abs(cmd.moveY || 0) < 0.2 ? (rand(state) - 0.5) * 2.4 : 0);
    aimY += (rand(state) - 0.5) * (0.5 + power * 1.8 + dist * 0.05);
    tx = gx; ty = aimY;
  } else {
    tx = p.x + Math.cos(p.dir) * 20; ty = p.y + Math.sin(p.dir) * 20;
  }
  const speed = 13 + power * 17;
  const ang = Math.atan2(ty - p.y, tx - p.x);
  const travel = Math.max(1, hyp(tx - p.x, ty - p.y));
  const t = travel / speed;
  const h = 0.3 + power * power * 1.9 + rand(state) * 0.7;
  const vz = clamp((h - F.ballR + 4.9 * t * t) / t, 0.5, 14);
  p.dir = ang;
  kickBall(state, p, Math.cos(ang) * speed, Math.sin(ang) * speed, vz, 'shot');
  state.ball.passTarget = -1;
}

// ---------------------------------------------------------------- ball
function attachBall(state) {
  const b = state.ball;
  if (b.owner < 0) return;
  const p = state.players[b.owner];
  const sp = hyp(p.vx, p.vy);
  const reach = 0.5 + Math.min(0.25, sp * 0.03) * (0.5 + 0.5 * Math.sin(state.tick * 0.35));
  b.x = p.x + Math.cos(p.dir) * reach; b.y = p.y + Math.sin(p.dir) * reach;
  b.z = F.ballR; b.vx = p.vx; b.vy = p.vy; b.vz = 0;
}

function updateBall(state, dt) {
  const b = state.ball;
  if (b.owner >= 0) {
    attachBall(state);
    if (state.phase === 'play') steals(state);
  } else {
    const R = F.ballR;
    if (b.z > R + 0.005 || b.vz > 0) {
      b.vz -= 9.8 * dt;
      const drag = 1 - 0.06 * dt;
      b.vx *= drag; b.vy *= drag;
    } else {
      const sp = hyp(b.vx, b.vy);
      if (sp > 0) {
        const ns = Math.max(0, sp - (0.9 + 0.3 * sp) * dt);
        b.vx *= ns / sp; b.vy *= ns / sp;
      }
    }
    b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    if (b.z < R) {
      b.z = R;
      if (b.vz < -1.2) { b.vz = -b.vz * 0.5; b.vx *= 0.88; b.vy *= 0.88; } else b.vz = 0;
    }
    goalFrame(state);
    if (state.phase === 'play') pickups(state);
  }
  if (state.phase === 'play' || state.phase === 'restart') lineChecks(state);
  else if (state.phase === 'goal') netClamp(state);
}

function goalFrame(state) {
  const b = state.ball, R = F.ballR;
  for (const gx of [-F.halfL, F.halfL]) {
    // 골대 기둥
    for (const py of [-F.goalHalfW, F.goalHalfW]) {
      const dx = b.x - gx, dy = b.y - py, d = hyp(dx, dy), min = R + F.postR;
      if (d < min && b.z < F.goalH + R) {
        const nx = dx / d, ny = dy / d, vn = b.vx * nx + b.vy * ny;
        if (vn < 0) { b.vx -= 1.7 * vn * nx; b.vy -= 1.7 * vn * ny; state.events.push({ type: 'post' }); }
        b.x = gx + nx * min; b.y = py + ny * min;
      }
    }
    // 크로스바
    if (Math.abs(b.y) < F.goalHalfW) {
      const dx = b.x - gx, dz = b.z - F.goalH, d = hyp(dx, dz), min = R + F.postR;
      if (d < min) {
        const nx = dx / d, nz = dz / d, vn = b.vx * nx + b.vz * nz;
        if (vn < 0) { b.vx -= 1.7 * vn * nx; b.vz -= 1.7 * vn * nz; state.events.push({ type: 'post' }); }
        b.x = gx + nx * min; b.z = F.goalH + nz * min;
      }
    }
  }
}

function netClamp(state) {
  const b = state.ball, lim = F.halfL + F.netDepth - F.ballR;
  if (Math.abs(b.x) > lim) { b.x = Math.sign(b.x) * lim; b.vx *= -0.15; }
  // 그물 안에 들어간 공이 다시 굴러 나오지 않게
  const inner = F.halfL + F.ballR + 0.05;
  if (Math.abs(b.x) < inner && Math.abs(b.y) < F.goalHalfW) { b.x = Math.sign(b.x) * inner; b.vx = 0; }
  if (Math.abs(b.x) > F.halfL) {
    const yl = F.goalHalfW - F.ballR;
    if (Math.abs(b.y) > yl) { b.y = Math.sign(b.y) * yl; b.vy *= -0.2; }
    if (b.z > F.goalH - F.ballR) { b.z = F.goalH - F.ballR; b.vz = Math.min(0, b.vz); }
  }
}

function lineChecks(state) {
  const b = state.ball, R = F.ballR;
  if (Math.abs(b.x) > F.halfL + R) {
    const end = Math.sign(b.x);
    if (Math.abs(b.y) < F.goalHalfW && b.z < F.goalH) return goal(state, end > 0 ? 0 : 1);
    const defending = end > 0 ? 1 : 0;
    if (b.lastTeam === defending) {
      return setRestart(state, 'corner', 1 - defending, end * F.halfL, Math.sign(b.y || 1) * F.halfW);
    }
    return setRestart(state, 'goalkick', defending, end * (F.halfL - 5), 0);
  }
  if (Math.abs(b.y) > F.halfW + R) {
    return setRestart(state, 'throwin', 1 - b.lastTeam, clamp(b.x, -F.halfL + 1, F.halfL - 1), Math.sign(b.y) * F.halfW);
  }
}

function goal(state, team) {
  state.score[team]++;
  state.phase = 'goal'; state.phaseT = 0;
  const b = state.ball;
  b.owner = -1; b.passTarget = -1;
  const scorer = state.players[b.lastTouch];
  state.lastGoal = { team, scorer: b.lastTouch, own: scorer ? scorer.team !== team : false, time: state.time };
  state.events.push({ type: 'goal', team, scorer: b.lastTouch });
}

export function setRestart(state, type, team, x, y) {
  const b = state.ball;
  let taker = type === 'goalkick'
    ? state.players.find(p => p.team === team && p.role === 'GK')
    : nearestTo(state, team, x, y);
  // 키커는 공 뒤(필드 안쪽을 바라보게)에 선다
  let fx, fy;
  if (type === 'throwin') { fx = attackDir(team) * 0.4; fy = -Math.sign(y); }
  else if (type === 'corner') { fx = -Math.sign(x) * 0.6; fy = -Math.sign(y); }
  else { fx = -Math.sign(x); fy = 0; }
  const fl = hyp(fx, fy); fx /= fl; fy /= fl;
  taker.dir = Math.atan2(fy, fx);
  taker.x = x - fx * 0.5; taker.y = y - fy * 0.5; taker.vx = taker.vy = 0;
  taker.tackleT = taker.stunT = 0;
  Object.assign(b, { x, y, z: F.ballR, vx: 0, vy: 0, vz: 0, owner: taker.id, ownedAt: state.tick, lastTouch: taker.id, lastTeam: team, passTarget: -1 });
  for (const p of state.players) {
    if (p.team === team) continue;
    const dx = p.x - x, dy = p.y - y, d = hyp(dx, dy);
    if (d < 5) {
      const nx = d > 0.01 ? dx / d : -fx, ny = d > 0.01 ? dy / d : -fy;
      p.x = clamp(x + nx * 5, -F.halfL - 1, F.halfL + 1); p.y = clamp(y + ny * 5, -F.halfW - 1, F.halfW + 1);
    }
  }
  state.phase = 'restart'; state.phaseT = 0;
  state.restart = { type, team, x, y, taker: taker.id };
  state.events.push({ type: 'restart', kind: type, team });
}

function pickups(state) {
  const b = state.ball, sp = hyp(b.vx, b.vy, b.vz);
  let best = null, bd = Infinity;
  for (const p of state.players) {
    if (p.noPickT > 0 || p.stunT > 0) continue;
    const gk = p.role === 'GK' && inOwnBox(p, b.x, b.y);
    const fast = sp > 15;
    const reach = gk ? (fast ? 1.05 : 1.4) : (fast ? 0.45 : 0.75), height = gk ? 2.5 : 1.0;
    const d = hyp(b.x - p.x, b.y - p.y);
    if (d < reach && b.z < height && d < bd) { bd = d; best = p; }
  }
  if (!best) return;
  const gk = best.role === 'GK' && inOwnBox(best, b.x, b.y);
  if (gk) {
    // 몸에서 멀수록, 빠를수록 못 막는다. 실패하면 반은 쳐내고 반은 그대로 통과
    const pCatch = clamp(1.15 - sp / 30 - (bd / 1.05) * 0.55, 0.1, 0.95);
    if (sp > 12 && rand(state) > pCatch) {
      if (rand(state) < 0.5) { best.noPickT = 0.4; state.events.push({ type: 'miss', id: best.id }); return; }
      // 쳐내기
      const out = -attackDir(best.team) * -1; // 골문 바깥(필드 안쪽) 방향
      b.vx = out * (3 + rand(state) * 4); b.vy = (rand(state) < 0.5 ? -1 : 1) * (5 + rand(state) * 5); b.vz = 2 + rand(state) * 3;
      b.lastTouch = best.id; b.lastTeam = best.team; best.noPickT = 0.5;
      state.events.push({ type: 'save', id: best.id, parry: true });
      return;
    }
    if (sp > 12) state.events.push({ type: 'save', id: best.id, parry: false });
  } else if (sp > 17) {
    // 강한 공은 맞고 튄다
    b.vx = -b.vx * 0.3 + (rand(state) - 0.5) * 4; b.vy = -b.vy * 0.3 + (rand(state) - 0.5) * 4; b.vz = Math.abs(b.vz) * 0.4 + 1;
    b.lastTouch = best.id; b.lastTeam = best.team; best.noPickT = 0.3;
    state.events.push({ type: 'deflect', id: best.id });
    return;
  }
  b.owner = best.id; b.ownedAt = state.tick; b.lastTouch = best.id; b.lastTeam = best.team; b.passTarget = -1;
  state.events.push({ type: 'possess', id: best.id });
}

function steals(state) {
  const b = state.ball, owner = state.players[b.owner];
  if (owner.role === 'GK' && inOwnBox(owner, owner.x, owner.y)) return;
  for (const q of state.players) {
    if (q.team === owner.team || q.stunT > 0) continue;
    const d = hyp(b.x - q.x, b.y - q.y);
    if (q.tackleT > 0 && d < 1.0) {
      b.owner = -1; b.passTarget = -1;
      b.vx = Math.cos(q.dir) * 5 + q.vx * 0.3; b.vy = Math.sin(q.dir) * 5 + q.vy * 0.3; b.vz = 0.5;
      b.lastTouch = q.id; b.lastTeam = q.team;
      owner.stunT = 0.7; owner.noPickT = 0.7;
      state.events.push({ type: 'steal', id: q.id, tackle: true });
      return;
    }
    if (d < 0.6 && q.tackleT <= 0 && rand(state) < 0.03) {
      b.owner = q.id; b.ownedAt = state.tick; b.lastTouch = q.id; b.lastTeam = q.team; b.passTarget = -1;
      owner.noPickT = 0.6;
      state.events.push({ type: 'steal', id: q.id, tackle: false });
      return;
    }
  }
}

export function gameMinute(state) {
  return Math.min(90, Math.floor((state.time / MATCH_SECONDS) * 90));
}
