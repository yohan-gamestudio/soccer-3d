// Three.js 렌더러. sim 좌표 (x, y, z) → three (x, z, y). 홈은 +x 쪽을 공격.
import * as THREE from 'three';
import { F } from './sim.js';
import { createPlayerModel, createBall } from './player-model.js';

const MARGIN = 5;

function pitchTexture() {
  const W = F.halfL * 2 + MARGIN * 2, H = F.halfW * 2 + MARGIN * 2, ppm = 28;
  const c = document.createElement('canvas'); c.width = W * ppm; c.height = H * ppm;
  const g = c.getContext('2d');
  const X = x => (x + F.halfL + MARGIN) * ppm, Y = y => (y + F.halfW + MARGIN) * ppm;
  g.fillStyle = '#3c8a37'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 14; i++) { g.fillStyle = i % 2 ? '#3f9139' : '#47a041'; g.fillRect(X(-F.halfL + i * (60 / 12)), Y(-F.halfW), (60 / 12) * ppm, 40 * ppm); }
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(${20 + Math.random() * 40},${80 + Math.random() * 70},${20 + Math.random() * 30},0.25)`;
    g.fillRect(Math.random() * c.width, Math.random() * c.height, 2, 4);
  }
  g.strokeStyle = 'rgba(255,255,255,0.92)'; g.lineWidth = 0.12 * ppm;
  const rect = (x0, y0, x1, y1) => g.strokeRect(X(x0), Y(y0), (x1 - x0) * ppm, (y1 - y0) * ppm);
  rect(-F.halfL, -F.halfW, F.halfL, F.halfW);
  g.beginPath(); g.moveTo(X(0), Y(-F.halfW)); g.lineTo(X(0), Y(F.halfW)); g.stroke();
  g.beginPath(); g.arc(X(0), Y(0), F.centerR * ppm, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#fff';
  for (const s of [-1, 1]) {
    const bx = s * F.halfL;
    rect(Math.min(bx, bx - s * F.penDepth), -F.penHalfW, Math.max(bx, bx - s * F.penDepth), F.penHalfW);
    rect(Math.min(bx, bx - s * 3.5), -5, Math.max(bx, bx - s * 3.5), 5);
    g.beginPath(); g.arc(X(bx - s * 7), Y(0), 0.15 * ppm, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(X(bx - s * 7), Y(0), 5 * ppm, s > 0 ? Math.PI - 0.65 : -0.65, s > 0 ? Math.PI + 0.65 : 0.65); g.stroke();
    for (const t of [-1, 1]) { g.beginPath(); g.arc(X(bx), Y(t * F.halfW), 1 * ppm, 0, Math.PI * 2); g.stroke(); }
  }
  g.beginPath(); g.arc(X(0), Y(0), 0.15 * ppm, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return { tex: t, W, H };
}

function crowdTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#2a2f3a'; g.fillRect(0, 0, 512, 128);
  const cols = ['#c8202c', '#1d4fb8', '#f4f4f4', '#f2c230', '#222', '#d98', '#7a8'];
  for (let i = 0; i < 2600; i++) { g.fillStyle = cols[(Math.random() * cols.length) | 0]; g.fillRect(Math.random() * 512, Math.random() * 128, 3, 4); }
  for (let y = 0; y < 128; y += 8) { g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y, 512, 2); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping;
  return t;
}

function netTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 2;
  g.strokeRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function buildGoal(side) {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
  const r = F.postR, H = F.goalH, W = F.goalHalfW, D = F.netDepth;
  const postGeo = new THREE.CylinderGeometry(r, r, H, 12);
  for (const s of [-1, 1]) { const p = new THREE.Mesh(postGeo, white); p.position.set(0, H / 2, s * W); p.castShadow = true; g.add(p); }
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, W * 2 + r * 2, 12), white);
  bar.rotation.x = Math.PI / 2; bar.position.set(0, H, 0); bar.castShadow = true; g.add(bar);
  const nt = netTexture();
  const netMat = (rx, ry) => { const t = nt.clone(); t.needsUpdate = true; t.repeat.set(rx, ry); return new THREE.MeshBasicMaterial({ map: t, transparent: true, side: THREE.DoubleSide, depthWrite: false }); };
  const back = new THREE.Mesh(new THREE.PlaneGeometry(W * 2, H), netMat(W * 2 / 0.25, H / 0.25));
  back.position.set(side * D, H / 2, 0); back.rotation.y = Math.PI / 2; g.add(back);
  const top = new THREE.Mesh(new THREE.PlaneGeometry(D, W * 2), netMat(D / 0.25, W * 2 / 0.25));
  top.rotation.x = -Math.PI / 2; top.position.set(side * D / 2, H, 0); g.add(top);
  for (const s of [-1, 1]) {
    const sideN = new THREE.Mesh(new THREE.PlaneGeometry(D, H), netMat(D / 0.25, H / 0.25));
    sideN.position.set(side * D / 2, H / 2, s * W); g.add(sideN);
  }
  g.position.x = side * F.halfL;
  return g;
}

export function createRenderer(container, state) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x7fb0d6);
  scene.fog = new THREE.Fog(0x7fb0d6, 70, 140);
  const camera = new THREE.PerspectiveCamera(38, container.clientWidth / container.clientHeight, 0.5, 300);

  scene.add(new THREE.HemisphereLight(0xdfefff, 0x3a5a2a, 1.0));
  const sun = new THREE.DirectionalLight(0xfff3dd, 2.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 80 });
  sun.shadow.bias = -0.0008;
  scene.add(sun, sun.target);

  // 경기장
  const { tex, W, H } = pitchTexture();
  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  pitch.rotation.x = -Math.PI / 2; pitch.receiveShadow = true; scene.add(pitch);
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0x356f30, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; scene.add(outer);
  scene.add(buildGoal(1), buildGoal(-1));

  // 관중석: 맞은편 긴 쪽 + 양 끝
  const crowd = crowdTexture();
  const standMat = (rep) => { const t = crowd.clone(); t.needsUpdate = true; t.repeat.set(rep, 1); return new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 }); };
  const concrete = new THREE.MeshStandardMaterial({ color: 0x8b8f96, roughness: 0.9 });
  function stand(len, x, z, rotY) {
    const g = new THREE.Group();
    const slope = new THREE.Mesh(new THREE.PlaneGeometry(len, 14), standMat(len / 12));
    slope.rotation.x = -Math.PI / 2 + 0.6; slope.position.set(0, 4.5, -6); g.add(slope);
    const wall = new THREE.Mesh(new THREE.BoxGeometry(len, 1.2, 0.4), concrete); wall.position.set(0, 0.6, 0); g.add(wall);
    const ad = new THREE.Mesh(new THREE.BoxGeometry(len, 0.9, 0.15), new THREE.MeshStandardMaterial({ color: 0x14305e, roughness: 0.6, emissive: 0x0a1630 }));
    ad.position.set(0, 0.45, 1.6); g.add(ad);
    g.position.set(x, 0, z); g.rotation.y = rotY;
    scene.add(g);
  }
  stand(86, 0, -(F.halfW + 5), 0);
  stand(56, -(F.halfL + 6), 0, Math.PI / 2);
  stand(56, F.halfL + 6, 0, -Math.PI / 2);
  // 가까운 쪽 광고판만
  const adNear = new THREE.Mesh(new THREE.BoxGeometry(70, 0.9, 0.15), new THREE.MeshStandardMaterial({ color: 0x9b1c24, roughness: 0.6, emissive: 0x300508 }));
  adNear.position.set(0, 0.45, F.halfW + 3.2); scene.add(adNear);

  // 선수
  const models = state.players.map(p => {
    const kit = p.role === 'GK' ? (p.team === 0 ? 'gkHome' : 'gkAway') : (p.team === 0 ? 'home' : 'away');
    const m = createPlayerModel({ kit, number: p.num, skin: (p.id * 3) % 4, hair: (p.id * 7) % 4, detail: 'game' });
    scene.add(m.group);
    return m;
  });
  const ball = createBall(F.ballR); scene.add(ball);
  const ballShadow = new THREE.Mesh(new THREE.CircleGeometry(0.13, 16), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
  ballShadow.rotation.x = -Math.PI / 2; ballShadow.position.y = 0.01; scene.add(ballShadow);

  // 조작 선수 표시
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, 32), new THREE.MeshBasicMaterial({ color: 0xffe14a, transparent: true, opacity: 0.9, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.015; scene.add(ring);
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.3, 3), new THREE.MeshBasicMaterial({ color: 0xffe14a }));
  arrow.rotation.x = Math.PI; scene.add(arrow);
  // 패스 받을 선수 표시
  const recvRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.5, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false }));
  recvRing.rotation.x = -Math.PI / 2; recvRing.position.y = 0.014; scene.add(recvRing);

  const camPos = new THREE.Vector3(0, 20, 30), camLook = new THREE.Vector3(0, 0, 0);
  camera.position.copy(camPos); camera.lookAt(camLook);

  const lerpAngle = (a, b, t) => { let d = b - a; d = Math.atan2(Math.sin(d), Math.cos(d)); return a + d * t; };
  const tmpQ = new THREE.Quaternion(), axis = new THREE.Vector3();
  let lastBall = { x: 0, y: 0 };
  let flip = 1; // -1 이면 반대편 사이드라인에서 찍는다 (온라인 away: 자기 팀이 화면 오른쪽으로 공격)

  function render(cur, prev, alpha, dt, controlled) {
    const t = alpha;
    cur.players.forEach((p, i) => {
      const q = prev ? prev.players[i] : p;
      const m = models[i];
      const x = q.x + (p.x - q.x) * t, y = q.y + (p.y - q.y) * t;
      m.group.position.set(x, 0, y);
      const dir = lerpAngle(q.dir, p.dir, t);
      m.group.rotation.y = Math.atan2(Math.cos(dir), Math.sin(dir));
      const kick = p.kickT > 0 ? 1 - p.kickT / 0.3 : -1;
      m.animate(dt, {
        speed: Math.hypot(p.vx, p.vy), kick, slide: p.tackleT > 0, stunned: p.stunT > 0,
        holding: p.role === 'GK' && cur.ball.owner === p.id,
      });
    });
    const pb = prev ? prev.ball : cur.ball, b = cur.ball;
    const bx = pb.x + (b.x - pb.x) * t, by = pb.y + (b.y - pb.y) * t, bz = pb.z + (b.z - pb.z) * t;
    let bvis = { x: bx, y: by, z: bz };
    // GK가 잡고 있으면 손에
    if (b.owner >= 0 && cur.players[b.owner].role === 'GK' && cur.phase !== 'kickoff') {
      const g = cur.players[b.owner];
      bvis = { x: g.x + Math.cos(g.dir) * 0.35, y: g.y + Math.sin(g.dir) * 0.35, z: 1.05 };
    }
    ball.position.set(bvis.x, bvis.z, bvis.y);
    const mvx = bvis.x - lastBall.x, mvy = bvis.y - lastBall.y, md = Math.hypot(mvx, mvy);
    if (md > 1e-4 && md < 2) {
      axis.set(mvy, 0, -mvx).normalize();
      tmpQ.setFromAxisAngle(axis, md / F.ballR);
      ball.quaternion.premultiply(tmpQ);
    }
    lastBall = { x: bvis.x, y: bvis.y };
    ballShadow.position.set(bvis.x, 0.012, bvis.y);
    ballShadow.scale.setScalar(Math.max(0.4, 1 - bvis.z * 0.15));
    ballShadow.visible = bvis.z > 0.2;

    if (controlled != null && cur.phase !== 'fulltime') {
      const p = models[controlled].group.position;
      ring.visible = arrow.visible = true;
      ring.position.set(p.x, 0.015, p.z);
      arrow.position.set(p.x, 2.25 + Math.sin(performance.now() / 180) * 0.06, p.z);
    } else ring.visible = arrow.visible = false;
    if (b.passTarget >= 0) {
      const p = models[b.passTarget].group.position;
      recvRing.visible = true; recvRing.position.set(p.x, 0.014, p.z);
    } else recvRing.visible = false;

    // 중계 카메라: 사이드 위에서 공을 부드럽게 따라감
    const lookX = THREE.MathUtils.clamp(bvis.x, -F.halfL + 8, F.halfL - 8);
    const lookZ = THREE.MathUtils.clamp(bvis.y * 0.55, -10, 10);
    const k = 1 - Math.exp(-dt * 3);
    camLook.lerp(new THREE.Vector3(lookX, 0, lookZ), k);
    // 화면이 좁을수록(세로형) 멀리서 찍는다
    const far = THREE.MathUtils.clamp(1.5 / camera.aspect, 1, 1.9);
    camPos.lerp(new THREE.Vector3(lookX * 0.95, 17 * far, lookZ + flip * 24 * far), k);
    camera.position.copy(camPos); camera.lookAt(camLook);
    sun.position.set(camLook.x + 10, 30, camLook.z + flip * 12); sun.target.position.copy(camLook);

    renderer.render(scene, camera);
  }

  function resize() {
    camera.aspect = container.clientWidth / container.clientHeight; camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
  }
  addEventListener('resize', resize);
  function setFlip(v) {
    const nf = v ? -1 : 1;
    if (nf === flip) return;
    flip = nf;
    camPos.set(camPos.x, camPos.y, camLook.z + flip * 24); // 반대쪽으로 바로 옮긴다 (가로질러 날아가지 않게)
  }
  return { render, renderer, scene, camera, setFlip };
}
