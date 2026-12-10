// AI: sim state 를 읽어 사람 입력과 같은 형식의 Cmd 를 만든다. state 는 건드리지 않는다(결정적).
// aiInputs(state) → { p0: Cmd, p1: Cmd, ... }
import { F, BASE, attackDir, DT } from './sim.js';

const hyp = Math.hypot;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// (tick, id, salt) → [0,1) 결정적 해시 난수
function hr(a, b, c = 0) {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function toward(p, tx, ty, { sprintFar = 8, stop = 0.4 } = {}) {
  const dx = tx - p.x, dy = ty - p.y, d = hyp(dx, dy);
  if (d < stop) return { moveX: 0, moveY: 0 };
  const k = Math.min(1, d / 1.5);
  return { moveX: (dx / d) * k, moveY: (dy / d) * k, sprint: d > sprintFar };
}

function formationSpot(state, p, own) {
  const ad = attackDir(p.team), b = state.ball;
  const [bx, by] = BASE[p.id % 5];
  const ballA = b.x * ad;
  let x = bx + ballA * 0.55 + (own ? 5 : -1);
  if (p.role === 'FW' && own) x = Math.max(x, Math.min(ballA + 7, F.halfL - 6));
  if (p.role === 'DF') x = Math.min(x, ballA - 3);
  x = clamp(x, -F.halfL + 4, F.halfL - 4);
  let y = by + b.y * 0.35;
  if (own && p.role !== 'DF') y += (p.id % 2 ? 1 : -1) * 3;
  return [x * ad, clamp(y, -F.halfW + 2, F.halfW - 2)];
}

export function aiInputs(state) {
  const out = {};
  const ph = state.phase;
  for (const p of state.players) out['p' + p.id] = (ph === 'play' || ph === 'restart') ? think(state, p) : {};
  return out;
}

function think(state, p) {
  const b = state.ball;
  if (b.owner === p.id) return ownerAI(state, p);
  if (state.phase === 'restart') return support(state, p, b.owner >= 0 && state.players[b.owner].team === p.team);
  if (b.passTarget === p.id) {
    return toward(p, b.x + b.vx * 0.35, b.y + b.vy * 0.35, { sprintFar: 3, stop: 0.1 });
  }
  if (p.role === 'GK') return gkAI(state, p);
  const owner = b.owner >= 0 ? state.players[b.owner] : null;
  if (owner && owner.team === p.team) return support(state, p, true);
  return defend(state, p, owner);
}

function support(state, p, own) {
  if (p.role === 'GK') return gkAI(state, p);
  const [x, y] = formationSpot(state, p, own);
  return toward(p, x, y, { sprintFar: 9, stop: 0.6 });
}

function defend(state, p, owner) {
  const b = state.ball, team = p.team;
  // 공(예측 위치)에 가까운 순서
  const px = b.x + b.vx * 0.3, py = b.y + b.vy * 0.3;
  const mates = state.players.filter(q => q.team === team && q.role !== 'GK')
    .sort((a, c) => hyp(a.x - px, a.y - py) - hyp(c.x - px, c.y - py));
  // 사람이 조작 중인 선수는 빼고 순번을 매긴다 (그 선수는 사람이 쫓는다)
  const humanSlot = Object.values(state.slots).find(s => s.team === team && s.human);
  const order = mates.filter(q => !humanSlot || q.id !== humanSlot.active);
  const rank = order.indexOf(p);
  const pressReq = humanSlot && humanSlot.press;
  const chasers = humanSlot ? (pressReq ? 1 : 0) : 1;
  if (rank >= 0 && rank < chasers) {
    if (owner) {
      const d = hyp(owner.x - p.x, owner.y - p.y);
      const cmd = { ...toward(p, owner.x + owner.vx * 0.2, owner.y + owner.vy * 0.2, { sprintFar: 3, stop: 0 }), contain: d < 3 };
      if (d < 1.3 && hr(state.tick, p.id, 1) < 0.03) cmd.tackle = true;
      else if (d < 2.2 && d > 1.2 && hr(state.tick, p.id, 2) < 0.006) cmd.slide = true;
      return cmd;
    }
    return toward(p, px, py, { sprintFar: 2, stop: 0 });
  }
  if (rank === chasers) {
    // 커버: 공과 우리 골대 사이
    const gx = -attackDir(team) * F.halfL;
    const ox = gx - b.x, oy = -b.y, l = hyp(ox, oy) || 1;
    return toward(p, b.x + (ox / l) * 6, b.y + (oy / l) * 6, { sprintFar: 6, stop: 0.5 });
  }
  const [x, y] = formationSpot(state, p, false);
  return toward(p, x, y, { sprintFar: 9, stop: 0.6 });
}

function gkAI(state, p) {
  const b = state.ball, ad = attackDir(p.team), gx = -ad * F.halfL;
  const dBall = hyp(b.x - gx, b.y);
  // 슛 대응: 골라인으로 오는 공의 도착 y 로
  const vxTo = b.vx * -ad;
  // 반응 지연 0.2초, 도착 예측에도 오차가 있다
  if (b.owner < 0 && vxTo > 8 && (state.tick - (b.kickedAt || 0)) * DT > 0.2) {
    const t = (b.x - gx) / (-b.vx);
    if (t > 0 && t < 1.5) {
      const err = (hr(b.kickedAt || 0, p.id, 9) - 0.5) * 1.6;
      const yAt = clamp(b.y + b.vy * t + err, -F.goalHalfW - 0.3, F.goalHalfW + 0.3);
      return toward(p, gx + ad * 1.0, yAt, { sprintFar: 99, stop: 0.05 });
    }
  }
  // 박스 안 느슨한 공은 직접 잡으러
  const inBox = b.x * -ad > F.halfL - F.penDepth && Math.abs(b.y) < F.penHalfW;
  if (b.owner < 0 && inBox && hyp(b.vx, b.vy) < 12) {
    const near = state.players.filter(q => q.team !== p.team).every(q => hyp(q.x - b.x, q.y - b.y) > hyp(p.x - b.x, p.y - b.y) - 1);
    if (near) return toward(p, b.x, b.y, { sprintFar: 0, stop: 0 });
  }
  const depth = clamp(1.2 + dBall * 0.05, 1, 3.5);
  return toward(p, gx + ad * depth, clamp(b.y * 0.2, -2.4, 2.4), { sprintFar: 4, stop: 0.15 });
}

function bestOpenMate(state, p, { forward = 0 } = {}) {
  const ad = attackDir(p.team);
  let best = null, bs = -Infinity;
  for (const q of state.players) {
    if (q.team !== p.team || q.id === p.id) continue;
    const d = hyp(q.x - p.x, q.y - p.y);
    if (d < 4 || d > 30) continue;
    let open = 99;
    for (const o of state.players) if (o.team !== p.team) open = Math.min(open, hyp(o.x - q.x, o.y - q.y));
    // 패스 길목 위의 상대
    let lane = 0;
    for (const o of state.players) {
      if (o.team === p.team) continue;
      const t = ((o.x - p.x) * (q.x - p.x) + (o.y - p.y) * (q.y - p.y)) / (d * d);
      if (t > 0.1 && t < 0.95) {
        const cx = p.x + (q.x - p.x) * t, cy = p.y + (q.y - p.y) * t;
        if (hyp(o.x - cx, o.y - cy) < 1.5) lane++;
      }
    }
    const s = Math.min(open, 6) - lane * 4 + ((q.x - p.x) * ad) * (0.15 + forward) - (q.role === 'GK' ? 5 : 0) - d * 0.05;
    if (s > bs) { bs = s; best = q; }
  }
  return best;
}

function ownerAI(state, p) {
  const b = state.ball, ad = attackDir(p.team);
  const hold = (state.tick - b.ownedAt) * DT;
  const gx = ad * F.halfL;
  const dG = hyp(gx - p.x, p.y);
  if (state.phase === 'restart') {
    if (hold > 0.7) { const m = bestOpenMate(state, p); if (m) return { passTo: m.id, pass: true }; }
    return {};
  }
  if (p.role === 'GK') {
    if (hold > 0.9) {
      const m = bestOpenMate(state, p);
      if (m) return hyp(m.x - p.x, m.y - p.y) > 20 ? { passTo: m.id, lob: true } : { passTo: m.id, pass: true };
    }
    return {};
  }
  let nearOpp = 99, frontOpp = 99, ox = 0, oy = 0;
  for (const o of state.players) {
    if (o.team === p.team) continue;
    const dx = o.x - p.x, dy = o.y - p.y, d = hyp(dx, dy);
    if (d < nearOpp) { nearOpp = d; ox = dx; oy = dy; }
    if (dx * ad > 0 && d < frontOpp) frontOpp = d;
  }
  const evalTick = (state.tick + p.id * 7) % 8 === 0;
  if (hold > 0.25 && evalTick) {
    const r = hr(state.tick, p.id, 3);
    const facing = Math.cos(Math.atan2(-p.y, gx - p.x) - p.dir);
    if (dG < 22 && facing > 0.3 && r < (dG < 13 ? 0.45 : 0.12)) {
      const side = hr(state.tick, p.id, 4) < 0.5 ? -1 : 1;
      return { shoot: clamp(0.45 + dG / 30, 0.4, 0.95), aimY: side * (1.0 + hr(state.tick, p.id, 5) * 1.6) };
    }
    // 측면 깊숙하면 크로스
    if (p.x * ad > F.halfL - 9 && Math.abs(p.y) > 7 && r < 0.5) return { lob: true };
    if ((frontOpp < 3 && r < 0.45) || (hold > 2.5 && r < 0.2)) {
      const m = bestOpenMate(state, p);
      if (m) {
        const d = hyp(m.x - p.x, m.y - p.y);
        const runner = (m.x - p.x) * ad > 6 && m.role === 'FW';
        return { passTo: m.id, ...(runner && hr(state.tick, p.id, 6) < 0.4 ? { through: true } : d > 22 ? { lob: true } : { pass: true }) };
      }
    }
  }
  // 드리블: 골 쪽으로, 가까운 상대는 피해서
  let dx = gx - p.x, dy = -p.y * 0.6;
  const l = hyp(dx, dy) || 1; dx /= l; dy /= l;
  if (nearOpp < 4) {
    const w = ((4 - nearOpp) / 4) * 1.3;
    dx -= (ox / nearOpp) * w; dy -= (oy / nearOpp) * w;
  }
  return { moveX: dx, moveY: dy, sprint: nearOpp > 5 };
}
