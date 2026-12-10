// 온라인 클라이언트: WebSocket 연결, 스냅샷 버퍼·보간, 입력 전송, 핑.
import { decodeSnapshot, lerpSnapshot, hasPulse, heldEqual, HELD_KEYS } from './net.js';
import { createMatch } from './sim.js';

const INTERP_DELAY = 0.1;      // 초. 스냅샷 2개 사이를 보간하려고 일부러 늦게 그린다
const TICK = 1 / 60;
const HELD_RESEND_MS = 50;     // 지속 키는 안 바뀌어도 최소 20Hz 로 보낸다

export function createOnline({ onRoom, onJoined, onEvents, onNotice, onError, onClose } = {}) {
  const roster = createMatch(1).players;
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  let ws = null, queue = [];
  const snaps = [];               // 해석한 스냅샷 (tick 오름차순)
  let offset = null;              // 서버시간(초) - 로컬시간(초) 추정
  let lastSeq = 0, seqIn = 0;
  let lastHeld = null, lastSentAt = 0;
  let rtt = null;

  function connect() {
    ws = new WebSocket(url);
    ws.onopen = () => { for (const m of queue) ws.send(m); queue = []; };
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'snap') return onSnap(m);
      if (m.t === 'pong') { rtt = performance.now() - m.c; return; }
      if (m.t === 'room') return onRoom && onRoom(m);
      if (m.t === 'joined') return onJoined && onJoined(m);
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
    if (snaps.length && s.tick <= snaps[snaps.length - 1].tick) snaps.length = 0; // 새 경기
    snaps.push(s);
    if (snaps.length > 40) snaps.shift();
    const fresh = s.events.filter(e => e.seq > lastSeq);
    if (fresh.length) { lastSeq = fresh[fresh.length - 1].seq; onEvents && onEvents(fresh, s); }
  }

  // 지금 그릴 상태 (보간본). 없으면 null
  function view() {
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

  // 60Hz 로 부른다. 펄스가 있으면 바로, 지속 키는 바뀌었거나 50ms 지났을 때만 보낸다.
  function sendCmd(cmd) {
    const now = performance.now();
    const held = {};
    for (const k of HELD_KEYS) held[k] = cmd[k] || (k.startsWith('move') ? 0 : false);
    if (hasPulse(cmd) || !heldEqual(held, lastHeld) || now - lastSentAt > HELD_RESEND_MS) {
      send({ t: 'input', seq: ++seqIn, cmd });
      lastHeld = held; lastSentAt = now;
    }
  }

  connect();
  const pinger = setInterval(() => send({ t: 'ping', c: performance.now() }), 2000);

  return {
    create: () => send({ t: 'create' }),
    join: room => send({ t: 'join', room }),
    ready: () => send({ t: 'ready' }),
    sendCmd, view,
    latest: () => snaps[snaps.length - 1] || null,
    resetSnaps: () => { snaps.length = 0; },
    get rtt() { return rtt; },
    close: () => { clearInterval(pinger); if (ws) { ws.onclose = null; ws.close(); } },
  };
}
