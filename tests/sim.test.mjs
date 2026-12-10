import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, step, setRestart, setupKickoff, F, DT, MATCH_SECONDS, attackDir } from '../src/sim.js';
import { aiInputs } from '../src/ai.js';

const play = s => { s.phase = 'play'; s.phaseT = 0; return s; };
const run = (s, n, inputsFn = () => ({})) => { for (let i = 0; i < n; i++) step(s, inputsFn(s)); return s; };
const loose = (s, o) => Object.assign(s.ball, { owner: -1, z: F.ballR, vx: 0, vy: 0, vz: 0, passTarget: -1 }, o);
// 공 근처에서 선수들을 치운다 (판정 테스트가 줍기에 방해받지 않게)
const clear = s => s.players.forEach((p, i) => { p.x = -20 + i * 0.01; p.y = 18 - i * 3.5; p.vx = p.vy = 0; });

test('킥오프: 모두 자기 진영, 차는 팀 FW가 센터에서 공을 가짐', () => {
  const s = createMatch(7);
  assert.equal(s.phase, 'kickoff');
  for (const p of s.players) assert.ok(p.x * attackDir(p.team) <= 0, `p${p.id} x=${p.x}`);
  assert.equal(s.ball.owner, 4);
  assert.deepEqual([s.ball.x, s.ball.y], [0, 0]);
  for (const p of s.players.filter(p => p.team === 1)) assert.ok(Math.hypot(p.x, p.y) >= F.centerR, '수비팀은 센터서클 밖');
  run(s, 80);
  assert.equal(s.phase, 'play');
});

test('골: 오른쪽 골문 통과 → 홈 득점, 3초 뒤 원정 킥오프', () => {
  const s = play(createMatch(1)); clear(s);
  loose(s, { x: 28, y: 0.5, z: 0.5, vx: 12, vy: 0, vz: 0, lastTouch: 4, lastTeam: 0 });
  run(s, 30);
  assert.deepEqual(s.score, [1, 0]);
  assert.equal(s.phase, 'goal');
  run(s, 200);
  assert.equal(s.phase, 'kickoff');
  assert.equal(s.ball.owner, 9);
});

test('크로스바 위로 넘어가면 골이 아니고 골킥', () => {
  const s = play(createMatch(1)); clear(s);
  loose(s, { x: 28, y: 0, z: 3.5, vx: 15, vy: 0, vz: 0, lastTouch: 4, lastTeam: 0 });
  run(s, 20);
  assert.deepEqual(s.score, [0, 0]);
  assert.equal(s.restart.type, 'goalkick');
  assert.equal(s.restart.team, 1);
  assert.equal(s.players[s.ball.owner].role, 'GK');
});

test('엔드라인 아웃: 수비팀이 마지막 터치면 코너킥', () => {
  const s = play(createMatch(1)); clear(s);
  loose(s, { x: 29, y: 10, vx: 8, vy: 0, lastTouch: 6, lastTeam: 1 });
  run(s, 30);
  assert.equal(s.restart.type, 'corner');
  assert.equal(s.restart.team, 0);
  assert.equal(Math.abs(s.ball.x), F.halfL); assert.equal(s.ball.y, F.halfW);
});

test('사이드라인 아웃 → 상대 스로인, 공은 라인 위', () => {
  const s = play(createMatch(1)); clear(s);
  loose(s, { x: 5, y: 19.5, vx: 0, vy: 6, lastTouch: 3, lastTeam: 0 });
  run(s, 20);
  assert.equal(s.phase, 'restart');
  assert.equal(s.restart.type, 'throwin');
  assert.equal(s.restart.team, 1);
  assert.equal(s.ball.y, F.halfW);
  assert.equal(s.players[s.ball.owner].team, 1);
  run(s, 60);
  assert.equal(s.phase, 'play');
});

test('재시작 때 상대는 5m 밖으로 밀려남', () => {
  const s = play(createMatch(1));
  s.players[6].x = 10; s.players[6].y = 19;
  setRestart(s, 'throwin', 0, 10, 20);
  assert.ok(Math.hypot(s.players[6].x - 10, s.players[6].y - 20) >= 4.99);
});

test('느린 공 근처 선수가 소유', () => {
  const s = play(createMatch(1)); clear(s);
  const p = s.players[2]; p.x = 0; p.y = 0;
  loose(s, { x: 0.5, y: 0, vx: 0.5, vy: 0 });
  run(s, 3);
  assert.equal(s.ball.owner, 2);
});

test('패스 → 같은 팀 동료가 받음', () => {
  const s = play(createMatch(1)); clear(s);
  const a = s.players[3], q = s.players[4];
  a.x = 0; a.y = 0; a.dir = 0; q.x = 12; q.y = 0;
  Object.assign(s.ball, { owner: 3, ownedAt: 0 });
  step(s, { p3: { pass: true } });
  assert.equal(s.ball.owner, -1);
  assert.equal(s.ball.passTarget, 4);
  run(s, 120);
  assert.equal(s.ball.owner, 4);
});

test('사람 슬롯: 패스 받는 동료로 조작 선수가 자동 전환', () => {
  const s = play(createMatch(1)); clear(s);
  const a = s.players[3], q = s.players[4];
  a.x = 0; a.y = 0; a.dir = 0; q.x = 12; q.y = 0;
  Object.assign(s.ball, { owner: 3 });
  s.slots.home.active = 3;
  step(s, { home: { pass: true } });
  step(s, { home: {} });
  assert.equal(s.slots.home.active, 4);
});

test('서서 태클/슬라이딩으로 공을 뺏을 수 있음', () => {
  let won = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const s = play(createMatch(seed)); clear(s);
    const o = s.players[3], d = s.players[6];
    o.x = 0; o.y = 0; o.dir = 0; d.x = 1.2; d.y = 0; d.dir = Math.PI;
    Object.assign(s.ball, { owner: 3 });
    step(s, { p6: { tackle: true } });
    if (s.ball.owner === 6) won++;
  }
  assert.ok(won > 5 && won < 20, `won=${won}`);
  const s = play(createMatch(3)); clear(s);
  const o = s.players[3], d = s.players[6];
  o.x = 0; o.y = 0; d.x = 2; d.y = 0;
  Object.assign(s.ball, { owner: 3 });
  step(s, { p6: { slide: true } });
  run(s, 20);
  assert.notEqual(s.ball.owner, 3);
});

test('결정성: 같은 시드·같은 입력이면 같은 결과', () => {
  const go = () => {
    const s = createMatch(42);
    run(s, 1800, st => ({ ...aiInputs(st), home: { moveX: Math.sin(st.tick / 30), moveY: 0.3, sprint: st.tick % 200 < 50, pass: st.tick % 90 === 0, shoot: st.tick % 333 === 0 ? 0.8 : 0 } }));
    return JSON.stringify(s);
  };
  assert.equal(go(), go());
});

test('AI끼리 경기: 진행되고 경기 종료까지 감', () => {
  const s = createMatch(5);
  let kicks = 0, possessChanges = 0, last = -1;
  const steps = Math.ceil(MATCH_SECONDS / DT) + 60 * 60;
  for (let i = 0; i < steps && s.phase !== 'fulltime'; i++) {
    step(s, aiInputs(s));
    kicks += s.events.filter(e => e.type === 'kick').length;
    const t = s.ball.owner >= 0 ? s.players[s.ball.owner].team : last;
    if (t !== last) { possessChanges++; last = t; }
  }
  assert.equal(s.phase, 'fulltime');
  assert.ok(kicks > 30, `kicks=${kicks}`);
  assert.ok(possessChanges > 5, `changes=${possessChanges}`);
  console.log('  AI 경기 결과', s.score, 'kicks', kicks);
});

test('경기 시간이 다 되면 fulltime', () => {
  const s = play(createMatch(1));
  s.time = MATCH_SECONDS - 0.01;
  run(s, 3);
  assert.equal(s.phase, 'fulltime');
});
