// 온라인 클라이언트: WebSocket 연결, 스냅샷 버퍼·보간, 입력 전송, 핑, 내 선수 예측.
//
// 예측: 내가 조작하는 선수만 키를 누른 즉시 로컬에서 움직인다 (sim.js 의 predictStep = 서버와 같은 이동 코드).
// 스냅샷이 오면 서버의 내 선수 + 서버가 아직 못 받은 입력(seq > ack)을 다시 적용해 예측을 고치고,
// 화면 위치는 그 차이를 짧게 블렌딩해 튀지 않게 한다. 다른 선수·공은 보간 그대로 (서버 권위).
import { decodeSnapshot, lerpSnapshot, reconcile } from './net.js';
import { createMatch, predictStep, F } from './sim.js';

const INTERP_DELAY = 0.1;      // 초. 스냅샷 2개 사이를 보간하려고 일부러 늦게 그린다
const TICK = 1 / 60;
const SMOOTH_TAU = 0.1;        // 초. 예측을 고칠 때 생긴 화면 위치 차이가 줄어드는 시간 상수
const SNAP_ERR = 3;            // m. 이보다 크게 어긋나면(킥오프 리셋·텔레포트) 블렌딩 없이 바로 맞춘다
const HISTORY_MAX = 180;       // 3초분

export function createOnline({ onRoom, onJoined, onEvents, onNotice, onError, onClose } = {}) {
  const roster = createMatch(1).players;
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  let ws = null, queue = [];
  const snaps = [];               // 해석한 스냅샷 (tick 오름차순)
  let offset = null;              // 서버시간(초) - 로컬시간(초) 추정
  let lastSeq = 0, seqIn = 0;
  let rtt = null;
  let side = null;               // 'home' | 'away' (joined 로 받음)
  let history = [];              // [{seq, cmd}] 보낸 입력 (서버 ack 전까지 보관)
  let pred = null;               // 예측한 내 선수 (서버 기준 '지금')
  let smooth = { x: 0, y: 0 };   // 화면 표시 = pred + smooth (smooth 는 0 으로 줄어든다)
  let lastFrame = performance.now();
  const stats = { corrections: 0, errSum: 0, errMax: 0, snaps: 0 };

  function connect() {
    ws = new WebSocket(url);
    ws.onopen = () => { for (const m of queue) ws.send(m); queue = []; };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'snap') return onSnap(m);
      if (m.t === 'pong') { rtt = performance.now() - m.c; return; }
      if (m.t === 'room') return onRoom && onRoom(m);
      if (m.t === 'joined') { side = m.side; history = []; pred = null; return onJoined && onJoined(m); }
      if (m.t === 'notice') return onNotice && onNotice(m.text);
      if (m.t === 'error') return onError && onError(m);
    };
    ws.onclose = () => { onClose && onClose(); };
  }
  function send(obj) {
    const s = JSON.stringify(obj);
    if (ws && ws.readyState === 1) ws.send(s); else queue.push(s);
  }

  function onSnap(m) {
    const s = decodeSnapshot(m, roster);
    const nowS = performance.now() / 1000;
    const est = s.tick * TICK - nowS;
    // 처음이거나 크게 어긋나면 바로 맞추고, 평소엔 천천히 따라간다 (지터 흡수)
    if (offset == null || Math.abs(est - offset) > 0.5) offset = est; else offset += (est - offset) * 0.05;
    if (snaps.length && s.tick <= snaps[snaps.length - 1].tick) { snaps.length = 0; pred = null; history = []; } // 새 경기
    snaps.push(s);
    correct(s);
    if (snaps.length > 40) snaps.shift();
    const fresh = s.events.filter(e => e.seq > lastSeq);
    if (fresh.length) { lastSeq = fresh[fresh.length - 1].seq; onEvents && onEvents(fresh, s); }
  }

  // 스냅샷이 오면 예측을 서버 기준으로 다시 계산한다
  function correct(s) {
    if (!side) return;
    const si = side === 'home' ? 0 : 1;
    const ack = s.ack[si] || 0;
    history = history.filter(h => h.seq > ack);
    const id = s.slots[side].active;
    const fresh = reconcile(s.players[id], history, ack, s, predictStep);
    if (!pred || pred.id !== id) { pred = fresh; smooth = { x: 0, y: 0 }; return; }  // 조작 선수 바뀜 → 새로 시작
    // 지금 화면에 보이던 위치를 유지하도록 차이를 smooth 로 옮긴다
    const ex = pred.x + smooth.x - fresh.x, ey = pred.y + smooth.y - fresh.y;
    const err = Math.hypot(pred.x - fresh.x, pred.y - fresh.y);
    stats.snaps++; stats.errSum += err; stats.errMax = Math.max(stats.errMax, err);
    if (err > 0.05) stats.corrections++;
    smooth = Math.hypot(ex, ey) > SNAP_ERR ? { x: 0, y: 0 } : { x: ex, y: ey };
    // 로컬에서 시작한 킥·슬라이딩 동작은 서버가 아직 모르면 화면에서 이어서 보여 준다
    if (pred.kickT > fresh.kickT) { fresh.kickT = pred.kickT; fresh.kickKind = pred.kickKind; }
    pred = fresh;
  }

  // 지금 그릴 상태 (보간본 + 내 선수는 예측). 없으면 null
  function view() {
    const v = interpView();
    if (!v || !pred || !side) return v;
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
    const k = Math.exp(-dt / SMOOTH_TAU);
    smooth.x *= k; smooth.y *= k;
    const out = { ...v, players: v.players.slice(), ball: { ...v.ball }, slots: { ...v.slots, [side]: { ...v.slots[side], active: pred.id } } };
    const me = { ...v.players[pred.id], x: pred.x + smooth.x, y: pred.y + smooth.y, dir: pred.dir, vx: pred.vx, vy: pred.vy,
      kickT: pred.kickT, tackleT: pred.tackleT, stunT: pred.stunT };
    out.players[pred.id] = me;
    // 서버 최신 상태에서 내가 공을 갖고 있으면 공도 내 (예측) 발 앞에 그린다
    const last = snaps[snaps.length - 1];
    // (로컬에서 킥 동작을 시작했어도 서버가 아직 공을 놓지 않았으면 발 앞에 둔다 — 지연 위치로 튀지 않게)
    if (last && last.ball.owner === pred.id) {
      const reach = 0.5 + Math.min(0.25, Math.hypot(me.vx, me.vy) * 0.03) * 0.5;
      out.ball = { ...out.ball, x: me.x + Math.cos(me.dir) * reach, y: me.y + Math.sin(me.dir) * reach, z: F.ballR, owner: pred.id };
    }
    return out;
  }

  function interpView() {
    if (!snaps.length) return null;
    const target = (performance.now() / 1000 + offset - INTERP_DELAY) / TICK;
    if (target <= snaps[0].tick) return snaps[0];
    for (let i = snaps.length - 1; i > 0; i--) {
      const a = snaps[i - 1], b = snaps[i];
      if (target >= a.tick) {
        if (target >= b.tick) return b;
        return lerpSnapshot(a, b, (target - a.tick) / (b.tick - a.tick));
      }
    }
    return snaps[snaps.length - 1];
  }

  // 60Hz 로 부른다. 서버는 틱마다 1개씩 꺼내 쓰므로 매 틱 보내고, 같은 입력으로 내 선수를 바로 한 틱 움직인다.
  function sendCmd(cmd) {
    const seq = ++seqIn;
    send({ t: 'input', seq, cmd });
    history.push({ seq, cmd });
    if (history.length > HISTORY_MAX) history.shift();
    const last = snaps[snaps.length - 1];
    if (pred && last) predictStep(pred, cmd, TICK, last);
  }

  connect();
  const pinger = setInterval(() => send({ t: 'ping', c: performance.now() }), 2000);

  return {
    create: () => send({ t: 'create' }),
    join: room => send({ t: 'join', room }),
    ready: () => send({ t: 'ready' }),
    sendCmd, view,
    latest: () => snaps[snaps.length - 1] || null,
    resetSnaps: () => { snaps.length = 0; pred = null; history = []; },
    get rtt() { return rtt; },
    get pred() { return pred; },
    stats,
    close: () => { clearInterval(pinger); if (ws) { ws.onclose = null; ws.close(); } },
  };
}
