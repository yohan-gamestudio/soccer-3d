// 멀티플레이 서버: 정적 파일 + WebSocket(/ws). 방마다 sim.js 를 60Hz 로 돌리는 서버 권위 방식.
// 사람이 없는 자리와 비조작 선수는 ai.js 가 채운다. 실행: node server/server.js (PORT, 기본 3000)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createMatch, step, DT } from '../src/sim.js';
import { aiInputs } from '../src/ai.js';
import { encodeSnapshot, sanitizeCmd, makeRoomCode, isRoomCode, SNAP_EVERY, SIDES } from '../src/net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const LIMITS = {
  maxRooms: 50,
  maxPayload: 2048,          // 바이트
  msgPerSec: 120,            // 연결당 초당 메시지
  emptyRoomMs: 60_000,       // 사람이 하나도 없는 방은 이만큼 뒤 정리
  heldStaleMs: 500,          // 입력이 이만큼 끊기면 키를 놓은 것으로 본다 (탭 전환·끊김 때 계속 달리지 않게)
};

// ---------------------------------------------------------------- 정적 파일
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const ALLOW = [/^\/src\/[\w.-]+\.(js|css)$/, /^\/node_modules\/three\/build\/three\.module\.js$/, /^\/node_modules\/three\/examples\/jsm\/[\w/.-]+\.js$/, /^\/(game|player)\.html$/];

function serveStatic(req, res) {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400).end(); return; }
  let p = decodeURIComponent(url.pathname);
  if (p === '/' || p === '/index.html') p = '/game.html';
  if (p === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'); return; }
  if (p.includes('..') || !ALLOW.some(re => re.test(p))) { res.writeHead(404).end('not found'); return; }
  const file = path.join(ROOT, p);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// ---------------------------------------------------------------- 방
function newRoom(code) {
  return {
    code, phase: 'lobby', state: null,
    seats: { home: null, away: null },     // ws
    ready: { home: false, away: false },
    held: { home: null, away: null }, heldAt: { home: 0, away: 0 }, pulse: { home: {}, away: {} },
    pending: [], evSeq: 0, emptySince: Date.now(),
  };
}

export function createServer({ port = Number(process.env.PORT) || 3000, log = console.log } = {}) {
  const rooms = new Map();
  const server = http.createServer(serveStatic);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: LIMITS.maxPayload });

  const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const roomInfo = r => ({ t: 'room', room: r.code, phase: r.phase, seats: { home: !!r.seats.home, away: !!r.seats.away }, ready: { ...r.ready } });
  const broadcast = (r, msg) => { for (const s of SIDES) send(r.seats[s], msg); };

  function startMatch(r) {
    r.state = createMatch((Date.now() & 0xffffff) || 1);
    r.phase = 'playing';
    r.ready = { home: false, away: false };
    r.held = { home: null, away: null }; r.pulse = { home: {}, away: {} };
    r.pending = [];
    broadcast(r, roomInfo(r));
    broadcast(r, encodeSnapshot(r.state, []));
  }

  function leave(ws) {
    const r = ws.room && rooms.get(ws.room);
    if (!r) return;
    const side = ws.side;
    if (r.seats[side] !== ws) return;
    r.seats[side] = null; r.ready[side] = false; r.held[side] = null; r.pulse[side] = {};
    ws.room = null;
    const other = r.seats[side === 'home' ? 'away' : 'home'];
    if (other) send(other, { t: 'notice', text: r.phase === 'playing' ? '상대가 나갔습니다. 상대 팀은 AI가 맡습니다.' : '상대가 나갔습니다.' });
    if (!r.seats.home && !r.seats.away) r.emptySince = Date.now();
    broadcast(r, roomInfo(r));
  }

  function seat(ws, r, side) {
    r.seats[side] = ws; r.ready[side] = false;
    ws.room = r.code; ws.side = side;
    send(ws, { t: 'joined', room: r.code, side });
    broadcast(r, roomInfo(r));
    if (r.phase === 'playing') {
      const other = r.seats[side === 'home' ? 'away' : 'home'];
      if (other) send(other, { t: 'notice', text: '상대가 들어왔습니다.' });
    }
  }

  function onMessage(ws, data) {
    // 연결당 초당 메시지 수 제한
    const now = Date.now();
    if (now - ws.rateAt > 1000) { ws.rateAt = now; ws.rateN = 0; }
    if (++ws.rateN > LIMITS.msgPerSec) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;

    if (m.t === 'ping') { send(ws, { t: 'pong', c: typeof m.c === 'number' ? m.c : 0 }); return; }
    if (m.t === 'create') {
      if (ws.room) leave(ws);
      if (rooms.size >= LIMITS.maxRooms) { send(ws, { t: 'error', code: 'full', text: '방이 너무 많습니다. 잠시 뒤 다시 시도하세요.' }); return; }
      let code; do code = makeRoomCode(); while (rooms.has(code));
      const r = newRoom(code); rooms.set(code, r);
      seat(ws, r, 'home');
      return;
    }
    if (m.t === 'join') {
      const code = typeof m.room === 'string' ? m.room.toUpperCase().trim() : '';
      const r = isRoomCode(code) && rooms.get(code);
      if (!r) { send(ws, { t: 'error', code: 'noroom', text: '그런 방이 없습니다.' }); return; }
      if (ws.room === code) return;
      const side = !r.seats.away ? 'away' : !r.seats.home ? 'home' : null;
      if (!side) { send(ws, { t: 'error', code: 'roomfull', text: '방이 꽉 찼습니다.' }); return; }
      if (ws.room) leave(ws);
      seat(ws, r, side);
      return;
    }
    const r = ws.room && rooms.get(ws.room);
    if (!r) return;
    if (m.t === 'ready') {
      if (r.phase === 'playing') return;
      r.ready[ws.side] = true;
      broadcast(r, roomInfo(r));
      if (r.seats.home && r.seats.away && r.ready.home && r.ready.away) startMatch(r);
      return;
    }
    if (m.t === 'input') {
      if (r.phase !== 'playing') return;
      const { held, pulse } = sanitizeCmd(m.cmd);
      r.held[ws.side] = held; r.heldAt[ws.side] = Date.now();
      const p = r.pulse[ws.side];
      for (const [k, v] of Object.entries(pulse)) p[k] = k === 'shoot' ? Math.max(p.shoot || 0, v) : true;
    }
  }

  wss.on('connection', ws => {
    ws.rateAt = Date.now(); ws.rateN = 0; ws.room = null; ws.side = null;
    ws.on('message', (data, isBinary) => { if (!isBinary) onMessage(ws, data.toString()); });
    ws.on('close', () => leave(ws));
    ws.on('error', () => {});
  });

  // ---------------------------------------------------------------- 시뮬 루프
  function tickRoom(r) {
    if (r.phase !== 'playing') return;
    const s = r.state;
    const inputs = aiInputs(s);
    const now = Date.now();
    for (const side of SIDES) {
      if (r.held[side] && now - r.heldAt[side] > LIMITS.heldStaleMs) r.held[side] = null;
      // 사람이 앉아 있으면 그 팀 조작 선수 입력, 비어 있으면 넣지 않음 → AI 가 맡음
      if (r.seats[side]) { inputs[side] = { ...(r.held[side] || {}), ...r.pulse[side] }; r.pulse[side] = {}; }
    }
    step(s, inputs, DT);
    for (const e of s.events) r.pending.push({ ...e, seq: ++r.evSeq });
    if (s.tick % SNAP_EVERY === 0 || s.phase === 'fulltime') {
      broadcast(r, encodeSnapshot(s, r.pending));
      r.pending = [];
    }
    if (s.phase === 'fulltime') { r.phase = 'ended'; broadcast(r, roomInfo(r)); }
  }

  let acc = 0, last = performance.now();
  const loop = setInterval(() => {
    const now = performance.now();
    acc = Math.min(acc + (now - last) / 1000, 0.25); last = now;
    while (acc >= DT) {
      for (const r of rooms.values()) tickRoom(r);
      acc -= DT;
    }
    const t = Date.now();
    for (const [code, r] of rooms) if (!r.seats.home && !r.seats.away && t - r.emptySince > LIMITS.emptyRoomMs) rooms.delete(code);
  }, 5);

  return new Promise(resolve => {
    server.listen(port, () => {
      const addr = server.address();
      log(`soccer-3d server on :${addr.port}`);
      resolve({
        port: addr.port, rooms, server, wss,
        close: () => new Promise(res => { clearInterval(loop); for (const c of wss.clients) c.terminate(); wss.close(); server.close(() => res()); }),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) createServer();
