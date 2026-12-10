// 서버 통합 테스트: 임의 포트로 서버를 띄우고 ws 클라 2개로 방 생성·참가·준비·입력·스냅샷을 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer, LIMITS } from '../server/server.js';
import { decodeSnapshot, sanitizeCmd, encodeSnapshot } from '../src/net.js';
import { createMatch, F } from '../src/sim.js';

const roster = createMatch(1).players;

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const msgs = [];
  const waiters = [];
  ws.on('message', d => {
    const m = JSON.parse(d.toString());
    msgs.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const opened = new Promise(r => ws.on('open', r));
  return {
    ws, msgs, opened,
    send: o => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    // 이미 받은 것 중 맞는 게 있으면 그걸, 없으면 다음에 올 것을 기다린다
    wait(pred, ms = 3000, { fresh = false } = {}) {
      if (!fresh) { const hit = msgs.find(pred); if (hit) return Promise.resolve(hit); }
      return new Promise((resolve, reject) => {
        const w = { pred, resolve }; waiters.push(w);
        setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error('timeout waiting')); } }, ms);
      });
    },
    close: () => ws.close(),
  };
}

async function setupMatch(srv) {
  const a = client(srv.port), b = client(srv.port);
  await Promise.all([a.opened, b.opened]);
  a.send({ t: 'create' });
  const joinedA = await a.wait(m => m.t === 'joined');
  assert.equal(joinedA.side, 'home');
  assert.match(joinedA.room, /^[A-Z2-9]{4}$/);
  b.send({ t: 'join', room: joinedA.room.toLowerCase() }); // 소문자도 받아 준다
  const joinedB = await b.wait(m => m.t === 'joined');
  assert.equal(joinedB.side, 'away');
  a.send({ t: 'ready' }); b.send({ t: 'ready' });
  await a.wait(m => m.t === 'room' && m.phase === 'playing');
  await b.wait(m => m.t === 'room' && m.phase === 'playing');
  return { a, b, room: joinedA.room };
}

let srv;
test.before(async () => { srv = await createServer({ port: 0, log: () => {} }); });
test.after(async () => { await srv.close(); });

test('정적 파일: index 는 game.html, 허용 목록 밖은 404', async () => {
  const get = p => fetch(`http://127.0.0.1:${srv.port}${p}`).then(r => r.status);
  assert.equal(await get('/'), 200);
  assert.equal(await get('/src/sim.js'), 200);
  assert.equal(await get('/node_modules/three/build/three.module.js'), 200);
  assert.equal(await get('/server/server.js'), 404);
  assert.equal(await get('/package.json'), 404);
  assert.equal(await get('/src/../package.json'), 404);
});

test('방 생성·참가·준비 → 킥오프, 양쪽에 같은 스냅샷이 30Hz 근처로 옴', async () => {
  const { a, b } = await setupMatch(srv);
  const n0 = a.msgs.filter(m => m.t === 'snap').length;
  await new Promise(r => setTimeout(r, 500));
  const sa = a.msgs.filter(m => m.t === 'snap'), sb = b.msgs.filter(m => m.t === 'snap');
  const rate = (sa.length - n0) / 0.5;
  assert.ok(rate > 20 && rate < 40, `스냅샷 ${rate}/s`);
  // 같은 tick 의 스냅샷은 두 클라에서 내용이 같다
  const last = sa[sa.length - 3];
  const twin = sb.find(m => m.tick === last.tick);
  assert.ok(twin, '같은 tick 스냅샷');
  assert.deepEqual(twin, last);
  const s = decodeSnapshot(last, roster);
  assert.equal(s.players.length, 10);
  assert.equal(s.slots.home.team, 0);
  a.close(); b.close();
});

test('입력: home 이 오른쪽 키를 누르고 있으면 조작 선수가 +x 로 이동, 공도 따라감', async () => {
  const { a, b } = await setupMatch(srv);
  // 킥오프 대기(1.2초) 후 play
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  const before = decodeSnapshot(a.msgs.filter(m => m.t === 'snap').at(-1), roster);
  const me = before.slots.home.active;
  const t0 = Date.now();
  while (Date.now() - t0 < 1000) { a.send({ t: 'input', seq: 1, cmd: { moveX: 1, moveY: 0, sprint: true } }); await new Promise(r => setTimeout(r, 40)); }
  const after = decodeSnapshot(a.msgs.filter(m => m.t === 'snap').at(-1), roster);
  const dx = after.players[me].x - before.players[me].x;
  assert.ok(dx > 3, `조작 선수 x 이동 ${dx}`);
  assert.ok(after.ball.x > before.ball.x + 2, `공 x ${before.ball.x} → ${after.ball.x}`);
  // 같은 경기를 b 도 본다
  const bLast = decodeSnapshot(b.msgs.filter(m => m.t === 'snap').at(-1), roster);
  assert.ok(Math.abs(bLast.tick - after.tick) <= 4);
  a.close(); b.close();
});

test('슛 펄스 → kick 이벤트가 seq 와 함께 양쪽에 한 번씩', async () => {
  const { a, b } = await setupMatch(srv);
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  a.send({ t: 'input', seq: 2, cmd: { shoot: 0.6 } });
  const ev = m => m.t === 'snap' && (m.ev || []).some(e => e.type === 'kick' && e.kind === 'shot');
  const sa = await a.wait(ev, 2000), sb = await b.wait(ev, 2000);
  const ka = sa.ev.find(e => e.type === 'kick'), kb = sb.ev.find(e => e.type === 'kick');
  assert.equal(ka.seq, kb.seq);
  assert.ok(ka.seq > 0);
  const all = a.msgs.filter(m => m.t === 'snap').flatMap(m => m.ev);
  const seqs = all.map(e => e.seq);
  assert.equal(new Set(seqs).size, seqs.length, '이벤트 seq 중복 없음');
  a.close(); b.close();
});

test('골: 서버 sim 에서 골이 나면 양쪽 스냅샷에 점수와 goal 이벤트', async () => {
  const { a, b, room } = await setupMatch(srv);
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  // 서버 방 상태에 직접 공을 골문 앞으로 보낸다 (판정 경로만 확인)
  const st = srv.rooms.get(room).state;
  st.players.forEach((p, i) => { p.x = -20 + i * 0.01; p.y = 18 - i * 3.5; p.vx = p.vy = 0; });
  Object.assign(st.ball, { owner: -1, x: 28, y: 0.5, z: 0.5, vx: 14, vy: 0, vz: 0, lastTouch: 4, lastTeam: 0, passTarget: -1 });
  const goal = m => m.t === 'snap' && (m.ev || []).some(e => e.type === 'goal');
  const ga = await a.wait(goal, 2000), gb = await b.wait(goal, 2000);
  assert.deepEqual(ga.sc, [1, 0]);
  assert.deepEqual(gb.sc, [1, 0]);
  assert.equal(ga.ph, 'goal');
  a.close(); b.close();
});

test('한쪽이 나가면 남은 쪽에 알림, 그 팀은 AI 가 계속 뛴다', async () => {
  const { a, b, room } = await setupMatch(srv);
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  b.close();
  const n = await a.wait(m => m.t === 'notice', 2000);
  assert.match(n.text, /AI/);
  const r = srv.rooms.get(room);
  assert.equal(r.seats.away, null);
  assert.equal(r.phase, 'playing');
  const awayBefore = r.state.players.slice(5).map(p => [p.x, p.y]);
  await new Promise(res => setTimeout(res, 600));
  const moved = r.state.players.slice(5).some((p, i) => Math.hypot(p.x - awayBefore[i][0], p.y - awayBefore[i][1]) > 0.3);
  assert.ok(moved, 'away 선수가 AI 로 움직임');
  assert.equal(r.state.slots.away.human, false);
  a.close();
});

test('잘못된 메시지는 무시하고 연결은 유지', async () => {
  const c = client(srv.port);
  await c.opened;
  c.send('not json');
  c.send({ t: 42 });
  c.send({ t: 'input', cmd: { moveX: 'x' } });
  c.send({ t: 'join', room: '../../etc' });
  const err = await c.wait(m => m.t === 'error');
  assert.equal(err.code, 'noroom');
  c.send({ t: 'ping', c: 7 });
  const pong = await c.wait(m => m.t === 'pong');
  assert.equal(pong.c, 7);
  // 너무 큰 메시지는 서버가 끊는다
  const closed = new Promise(r => c.ws.on('close', r));
  c.send('x'.repeat(LIMITS.maxPayload + 10));
  await closed;
});

test('sanitizeCmd: 범위 밖·모르는 필드 제거', () => {
  const { held, pulse } = sanitizeCmd({ moveX: 5, moveY: -Infinity, sprint: 'yes', pass: true, shoot: 3, hack: 1, passTo: 3, aimY: 9 });
  assert.deepEqual(held, { moveX: 1, moveY: 0, sprint: false, contain: false, teammateContain: false });
  assert.deepEqual(pulse, { pass: true, shoot: 1 });
});

test('스냅샷 왕복: encode → decode 가 렌더에 필요한 값을 보존', () => {
  const s = createMatch(3);
  s.players[2].x = 1.23456; s.ball.z = F.ballR;
  const d = decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(s, [{ type: 'kick', seq: 1 }]))), roster);
  assert.equal(d.players[2].x, 1.235);
  assert.equal(d.players[2].role, s.players[2].role);
  assert.equal(d.ball.owner, s.ball.owner);
  assert.equal(d.events[0].seq, 1);
});

test('입력이 끊기면(탭 전환 등) 0.5초 뒤 지속 키를 놓은 것으로 처리', async () => {
  const { a, b, room } = await setupMatch(srv);
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  a.send({ t: 'input', seq: 1, cmd: { moveX: 1, moveY: 0 } });
  await new Promise(r => setTimeout(r, 100));
  const r = srv.rooms.get(room);
  assert.equal(r.held.home.moveX, 1);
  await new Promise(r => setTimeout(r, 700));
  assert.equal(r.held.home, null);
  a.close(); b.close();
});

test('경기 종료 → ended, 둘 다 다시 준비하면 새 경기(점수 0-0)', async () => {
  const { a, b, room } = await setupMatch(srv);
  await a.wait(m => m.t === 'snap' && m.ph === 'play', 4000);
  const r = srv.rooms.get(room);
  r.state.score = [2, 1];
  r.state.time = 239.99;
  await a.wait(m => m.t === 'room' && m.phase === 'ended', 2000);
  const end = a.msgs.filter(m => m.t === 'snap').at(-1);
  assert.equal(end.ph, 'fulltime');
  assert.ok(a.msgs.some(m => m.t === 'snap' && (m.ev || []).some(e => e.type === 'fulltime')));
  a.send({ t: 'ready' }); b.send({ t: 'ready' });
  await b.wait(m => m.t === 'room' && m.phase === 'playing', 2000, { fresh: true });
  const s = await a.wait(m => m.t === 'snap' && m.ph === 'kickoff', 2000, { fresh: true });
  assert.deepEqual(s.sc, [0, 0]);
  a.close(); b.close();
});
