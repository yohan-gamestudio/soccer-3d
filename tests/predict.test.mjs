// 클라 예측: sim 과 같은 이동 코드를 쓰는지, 재조정(서버 상태 + 미반영 입력)이 서버가 나중에 계산한 위치와 맞는지,
// 서버가 입력 seq 를 반영해 ack 로 돌려주는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createServer } from '../server/server.js';
import { createMatch, step, DT, predictStep, stepPlayerMove } from '../src/sim.js';
import { aiInputs } from '../src/ai.js';
import { encodeSnapshot, decodeSnapshot, reconcile } from '../src/net.js';

const roster = createMatch(1).players;
const clone = o => JSON.parse(JSON.stringify(o));

// 서버처럼: 틱마다 사람 입력 1개 + 나머지 AI
function serverTick(state, cmd) { step(state, { ...aiInputs(state), home: cmd }, DT); }

// 킥오프를 지나 공을 가진 채로 경기 중인 상태 만들기
function inPlay(seed = 7) {
  const s = createMatch(seed);
  for (let i = 0; i < 80; i++) serverTick(s, {});
  assert.equal(s.phase, 'play');
  return s;
}

test('stepPlayerMove 는 순수 함수: 같은 입력이면 같은 결과, sim 이동과 같은 코드', () => {
  const s = inPlay();
  const p1 = clone(s.players[2]), p2 = clone(s.players[2]);
  const cmd = { moveX: 0.6, moveY: -0.8, sprint: true };
  for (let i = 0; i < 30; i++) { stepPlayerMove(p1, cmd, DT, s); stepPlayerMove(p2, cmd, DT, s); }
  assert.deepEqual(p1, p2);
  assert.ok(Math.hypot(p1.vx, p1.vy) > 7, '스프린트 최고속 근처까지 가속');
});

test('재조정: 지연 없이 같은 입력이면 예측 = 서버가 나중에 계산한 위치 (오차 ~0)', () => {
  const s = inPlay(11);
  const me = s.slots.home.active;
  // 사람 입력 시퀀스: 위로 스프린트 → 오른쪽 → 대각선 (공을 가진 채 드리블)
  const cmds = [];
  for (let i = 0; i < 40; i++) cmds.push({ moveX: i < 15 ? 0 : 1, moveY: i < 30 ? 1 : -0.5, sprint: i % 20 < 12 });
  let seq = 0;
  const history = cmds.map(cmd => ({ seq: ++seq, cmd }));
  // 서버는 앞의 25개만 반영한 시점에 스냅샷을 보냈다
  for (let i = 0; i < 25; i++) serverTick(s, history[i].cmd);
  const snap = decodeSnapshot(encodeSnapshot(s, [], [25, 0]), roster);
  assert.equal(snap.ack[0], 25);
  assert.equal(snap.slots.home.active, me);
  const pred = reconcile(snap.players[me], history, snap.ack[0], snap, predictStep);
  // 서버가 나머지 15개를 마저 반영
  for (let i = 25; i < 40; i++) serverTick(s, history[i].cmd);
  assert.equal(s.slots.home.active, me, '그 사이 조작 선수가 안 바뀌어야 비교 의미가 있음');
  const sp = s.players[me];
  const err = Math.hypot(pred.x - sp.x, pred.y - sp.y);
  assert.ok(err < 0.05, `예측 오차 ${err.toFixed(4)}m`);
  assert.ok(Math.abs(pred.vx - sp.vx) < 0.05 && Math.abs(pred.vy - sp.vy) < 0.05);
});

test('재조정: ack 이하 입력은 다시 적용하지 않는다', () => {
  const s = inPlay(3);
  const me = s.slots.home.active;
  const snap = decodeSnapshot(encodeSnapshot(s, [], [10, 0]), roster);
  const history = [{ seq: 9, cmd: { moveX: 1 } }, { seq: 10, cmd: { moveX: 1 } }];
  const pred = reconcile(snap.players[me], history, 10, snap, predictStep);
  assert.equal(pred.x, snap.players[me].x);
  assert.equal(pred.y, snap.players[me].y);
});

test('predictStep: 공 가진 채 패스 키 → 킥 동작 바로 시작, 킥오프 중엔 안 움직임', () => {
  const s = inPlay(5);
  const me = s.slots.home.active;
  assert.equal(s.ball.owner, me);
  const p = clone(s.players[me]);
  predictStep(p, { pass: true }, DT, s);
  assert.ok(p.kickT > 0 && p.kickKind === 'pass');
  const k = createMatch(1);
  const q = clone(k.players[4]);
  predictStep(q, { moveX: 1, sprint: true }, DT, k);
  assert.deepEqual(q, k.players[4]);
});

// ---------------------------------------------------------------- 서버 ack
function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const msgs = [];
  ws.on('message', d => msgs.push(JSON.parse(d.toString())));
  const opened = new Promise(r => ws.on('open', r));
  const until = (pred, ms = 3000) => new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = msgs.find(pred);
      if (m) { clearInterval(iv); res(m); } else if (Date.now() - t0 > ms) { clearInterval(iv); rej(new Error('timeout')); }
    }, 5);
  });
  return { ws, msgs, opened, until, send: o => ws.send(JSON.stringify(o)) };
}

test('서버: 입력 seq 를 틱마다 하나씩 반영하고 스냅샷 ack 로 돌려준다 (묶음 입력 포함)', async () => {
  const srv = await createServer({ port: 0, log: () => {} });
  try {
    const a = client(srv.port), b = client(srv.port);
    await Promise.all([a.opened, b.opened]);
    a.send({ t: 'create' });
    const j = await a.until(m => m.t === 'joined');
    b.send({ t: 'join', room: j.room });
    await b.until(m => m.t === 'joined');
    a.send({ t: 'ready' }); b.send({ t: 'ready' });
    await a.until(m => m.t === 'room' && m.phase === 'playing');
    for (let i = 1; i <= 10; i++) a.send({ t: 'input', seq: i, cmd: { moveY: 1 } });
    const s1 = await a.until(m => m.t === 'snap' && m.ack[0] >= 10);
    assert.equal(s1.ack[0], 10);
    assert.equal(s1.ack[1], 0, 'away 는 입력이 없으니 0');
    // 5틱 묶음: seq 는 마지막 번호 (11..15)
    a.send({ t: 'input', seq: 15, cmds: [{ moveY: 1 }, { moveY: 1 }, { moveY: 1 }, { moveY: 1 }, { moveX: 1 }] });
    const s2 = await a.until(m => m.t === 'snap' && m.ack[0] >= 15);
    assert.equal(s2.ack[0], 15);
    // 이상한 seq·cmds 는 무시되거나 seq 0 으로 처리돼 ack 를 망가뜨리지 않는다
    a.send({ t: 'input', seq: -5, cmd: { moveY: 1 } });
    a.send({ t: 'input', seq: 'x', cmds: 'nope' });
    await new Promise(r => setTimeout(r, 100));
    const last = a.msgs.filter(m => m.t === 'snap').at(-1);
    assert.equal(last.ack[0], 15);
    a.ws.close(); b.ws.close();
  } finally { await srv.close(); }
});
