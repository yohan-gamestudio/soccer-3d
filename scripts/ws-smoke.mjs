// 배포된(또는 로컬) 서버에 사람 두 명처럼 붙어서 온라인 대전이 도는지 확인한다.
// 사용: node scripts/ws-smoke.mjs wss://soccer3d.game.cola.io.kr/ws
//       node scripts/ws-smoke.mjs ws://localhost:8772/ws
import WebSocket from 'ws';

const url = process.argv[2] || 'ws://localhost:3000/ws';
const fail = msg => { console.error('FAIL:', msg); process.exit(1); };
setTimeout(() => fail('시간 초과 (15초)'), 15000).unref();

function client(name) {
  const ws = new WebSocket(url);
  const c = { name, ws, snaps: [], msgs: [], rtt: [] };
  ws.on('message', d => {
    const m = JSON.parse(d.toString());
    if (m.t === 'snap') c.snaps.push(m);
    else if (m.t === 'pong') c.rtt.push(Date.now() - m.c);
    else c.msgs.push(m);
  });
  ws.on('error', e => fail(`${name} 연결 오류: ${e.message}`));
  c.send = o => ws.send(JSON.stringify(o));
  c.open = new Promise(r => ws.on('open', r));
  c.waitFor = (pred, what) => new Promise((res, rej) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = c.msgs.find(pred);
      if (m) { clearInterval(iv); res(m); }
      else if (Date.now() - t0 > 5000) { clearInterval(iv); rej(new Error(`${name}: ${what} 못 받음`)); }
    }, 20);
  });
  return c;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  const home = client('home'), away = client('away');
  await Promise.all([home.open, away.open]);
  home.send({ t: 'create' });
  const joined = await home.waitFor(m => m.t === 'joined', '방 생성');
  console.log('방 코드', joined.room);
  away.send({ t: 'join', room: joined.room });
  const aj = await away.waitFor(m => m.t === 'joined', '참가');
  if (aj.side !== 'away') fail(`참가자 진영이 away 가 아님: ${aj.side}`);
  home.send({ t: 'ready' }); away.send({ t: 'ready' });

  // 3초 동안 home 은 오른쪽으로 달린다. 둘 다 핑도 잰다.
  const iv = setInterval(() => {
    home.send({ t: 'input', cmd: { moveX: 1, moveY: 0, sprint: true } });
    away.send({ t: 'input', cmd: { moveX: 0, moveY: 0 } });
    for (const c of [home, away]) c.send({ t: 'ping', c: Date.now() });
  }, 50);
  await sleep(3000);
  clearInterval(iv);

  for (const c of [home, away]) {
    if (c.snaps.length < 30) fail(`${c.name} 스냅샷이 너무 적음: ${c.snaps.length}`);
    const ticks = c.snaps.at(-1).tick - c.snaps[0].tick;
    const rtt = c.rtt.sort((a, b) => a - b)[Math.floor(c.rtt.length / 2)];
    console.log(`${c.name}: 스냅샷 ${c.snaps.length}개 (${(c.snaps.length / 3).toFixed(0)}/s), 진행 tick ${ticks}, 핑 중앙값 ${rtt}ms`);
  }
  // 같은 tick 의 스냅샷은 두 사람에게 똑같아야 한다
  const byTick = new Map(away.snaps.map(s => [s.tick, JSON.stringify(s)]));
  const common = home.snaps.filter(s => byTick.has(s.tick));
  if (!common.length) fail('두 사람이 같은 tick 스냅샷을 하나도 못 받음');
  const same = common.every(s => JSON.stringify(s) === byTick.get(s.tick));
  if (!same) fail('같은 tick 인데 두 사람의 스냅샷이 다름');
  // 공 또는 선수가 실제로 움직였는지
  const first = home.snaps[0], last = home.snaps.at(-1);
  if (JSON.stringify(first.p) === JSON.stringify(last.p)) fail('3초 동안 선수가 하나도 안 움직임');
  console.log(`OK: 공통 tick ${common.length}개 일치, 경기 진행됨`);
  home.ws.close(); away.ws.close();
  process.exit(0);
} catch (e) { fail(e.message); }
