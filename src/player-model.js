// 로우폴리 축구 선수 모델 + 애니메이션 (player.html 에서 추출).
// 지오메트리는 모든 선수가 공유, 재질은 키트별로 공유, 등번호 재질만 선수마다 따로.
import * as THREE from 'three';

export const KITS = {
  home: { shirt: 0xc8202c, trim: 0xffffff, shorts: 0xffffff, socks: 0xc8202c, num: '#ffffff', numEdge: '#111111', boots: 0x111111, sole: 0xf2c230 },
  away: { shirt: 0x1d4fb8, trim: 0xffffff, shorts: 0x0f2a66, socks: 0x1d4fb8, num: '#ffffff', numEdge: '#0a1a40', boots: 0xf4f4f4, sole: 0x1d4fb8 },
  gkHome: { shirt: 0x2ad06a, trim: 0x0a0a0a, shorts: 0x0a0a0a, socks: 0x2ad06a, num: '#0a0a0a', numEdge: '#ffffff', boots: 0xff5a1f, sole: 0x111111 },
  gkAway: { shirt: 0xf2d22a, trim: 0x111111, shorts: 0x111111, socks: 0xf2d22a, num: '#111111', numEdge: '#ffffff', boots: 0x111111, sole: 0xf2d22a },
  white: { shirt: 0xf4f4f4, trim: 0x1d3b8f, shorts: 0x1d3b8f, socks: 0xf4f4f4, num: '#1d3b8f', numEdge: '#ffffff', boots: 0x2f6fe0, sole: 0xffffff },
};

const SKINS = [0xe8b48f, 0xc98e66, 0x8d5a3b, 0xf1c7a5];
const HAIRS = [0x2a1a10, 0x111111, 0x6b4423, 0xc9a25a];

// ---------- 공유 리소스 ----------
const geoCache = new Map();
function geo(key, make) { let g = geoCache.get(key); if (!g) { g = make(); geoCache.set(key, g); } return g; }
const matCache = new Map();
function mat(key, make) { let m = matCache.get(key); if (!m) { m = make(); matCache.set(key, m); } return m; }
const std = (color, roughness = 0.7, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });

function kitMats(name) {
  return mat('kit:' + name, () => {
    const k = KITS[name];
    return { shirt: std(k.shirt, 0.75), trim: std(k.trim), shorts: std(k.shorts, 0.75), socks: std(k.socks, 0.85), boots: std(k.boots, 0.35, 0.1), sole: std(k.sole, 0.5) };
  });
}

function limbGeo(r0, r1, len, seg = 12) {
  return geo(`limb${r0},${r1},${len},${seg}`, () => { const g = new THREE.CylinderGeometry(r0, r1, len, seg, 2); g.translate(0, -len / 2, 0); return g; });
}
const sphereGeo = (r, w = 14, h = 10) => geo(`sph${r},${w},${h}`, () => new THREE.SphereGeometry(r, w, h));
const torusGeo = (R, r) => geo(`tor${R},${r}`, () => new THREE.TorusGeometry(R, r, 6, 24));

function numberTexture(n, kit) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const size = 170;
  g.font = `900 ${size}px "Arial Black", Impact, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = size * 0.08; g.strokeStyle = kit.numEdge; g.fillStyle = kit.num;
  g.strokeText(String(n), 128, 134); g.fillText(String(n), 128, 134);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

// ---------- 모델 ----------
// opts: { kit: 'home'|'away'|'gkHome'|'gkAway'|..., number, skin: 0..3, hair: 0..3, detail: 'full'|'game' }
export function createPlayerModel(opts = {}) {
  const kitName = opts.kit || 'home';
  const K = kitMats(kitName);
  const full = opts.detail === 'full';
  const skin = mat('skin' + (opts.skin || 0), () => std(SKINS[opts.skin || 0], 0.65));
  const hair = mat('hair' + (opts.hair || 0), () => std(HAIRS[opts.hair || 0], 0.8));
  const eye = mat('eye', () => std(0x15100c, 0.3));
  const white = mat('white', () => std(0xffffff, 0.3));
  const glove = mat('glove', () => std(0xf0f0f0, 0.6));
  const isGK = kitName.startsWith('gk');

  const numMat = new THREE.MeshStandardMaterial({ transparent: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2 });
  numMat.map = numberTexture(opts.number ?? 10, KITS[kitName]);

  const casters = [];
  const M = (g, m, x = 0, y = 0, z = 0, cast = false) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); if (cast) casters.push(o); return o; };
  const J = (parent, x, y, z) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };

  const root = new THREE.Group();
  const hips = J(root, 0, 0.98, 0);
  const pelvis = M(geo('pelvis', () => new THREE.LatheGeometry([[0, -0.12], [0.15, -0.11], [0.185, -0.04], [0.19, 0.06], [0.18, 0.1], [0, 0.1]].map(([r, y]) => new THREE.Vector2(r, y)), 20)), K.shorts, 0, 0, 0, true);
  pelvis.scale.z = 0.72; hips.add(pelvis);

  const spine = J(hips, 0, 0.08, 0);
  const chest = J(spine, 0, 0, 0);
  const torso = M(geo('torso', () => new THREE.LatheGeometry([[0, 0], [0.175, 0], [0.18, 0.08], [0.19, 0.2], [0.215, 0.33], [0.24, 0.44], [0.245, 0.5], [0.225, 0.56], [0.17, 0.6], [0.075, 0.625], [0, 0.63]].map(([r, y]) => new THREE.Vector2(r, y)), 24)), K.shirt, 0, 0, 0, true);
  torso.scale.z = 0.66; chest.add(torso);
  const backNum = M(geo('backNum', () => new THREE.CylinderGeometry(0.247, 0.205, 0.28, 12, 1, true, Math.PI - 0.62, 1.24)), numMat, 0, 0.32, 0);
  backNum.scale.set(1.01, 1, 0.66 * 1.03); chest.add(backNum);
  if (full) {
    const frontNum = M(geo('frontNum', () => new THREE.CylinderGeometry(0.245, 0.235, 0.11, 8, 1, true, 0.15, 0.42)), numMat, 0, 0.42, 0);
    frontNum.scale.set(1.02, 1, 0.66 * 1.04); chest.add(frontNum);
  }
  const collar = M(torusGeo(0.085, 0.018), K.trim, 0, 0.615, 0); collar.rotation.x = Math.PI / 2; collar.scale.y = 0.85; chest.add(collar);

  const neck = J(chest, 0, 0.6, 0);
  neck.add(M(geo('neck', () => new THREE.CylinderGeometry(0.058, 0.066, 0.12, 10)), skin, 0, 0.05, 0));
  const head = J(neck, 0, 0.11, 0.01);
  const skull = M(sphereGeo(0.118, 20, 14), skin, 0, 0.1, 0, true); skull.scale.set(0.92, 1.08, 1); head.add(skull);
  const jaw = M(sphereGeo(0.085, 14, 10), skin, 0, 0.035, 0.03); jaw.scale.set(1, 0.85, 1); head.add(jaw);
  const hairCap = M(geo('hairCap', () => new THREE.SphereGeometry(0.125, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.52)), hair, 0, 0.115, -0.012);
  hairCap.scale.set(0.95, 1.1, 1.05); hairCap.rotation.x = -0.5; head.add(hairCap);
  const fringe = M(sphereGeo(0.06, 10, 8), hair, 0.025, 0.205, 0.07); fringe.scale.set(1.5, 0.5, 0.9); fringe.rotation.z = -0.3; head.add(fringe);
  for (const s of [-1, 1]) {
    head.add(M(sphereGeo(0.011, 8, 6), eye, s * 0.04, 0.11, 0.112));
    if (full) {
      const ear = M(sphereGeo(0.026, 10, 8), skin, s * 0.108, 0.095, -0.005); ear.scale.set(0.6, 1, 1); head.add(ear);
      const ew = M(sphereGeo(0.019, 10, 8), white, s * 0.04, 0.11, 0.104); ew.scale.set(1.1, 0.8, 0.5); head.add(ew);
      const brow = M(geo('brow', () => new THREE.BoxGeometry(0.045, 0.009, 0.01)), hair, s * 0.042, 0.142, 0.106); brow.rotation.z = s * -0.12; head.add(brow);
    }
  }
  if (full) {
    const nose = M(geo('nose', () => new THREE.ConeGeometry(0.016, 0.04, 8)), skin, 0, 0.085, 0.122); nose.rotation.x = Math.PI / 2 + 0.3; head.add(nose);
  }

  function makeArm(s) {
    const sh = J(chest, s * 0.235, 0.52, 0);
    sh.add(M(sphereGeo(0.07, 12, 8), K.shirt));
    sh.add(M(limbGeo(0.072, 0.064, 0.15), K.shirt, 0, 0, 0, true));
    if (full) { const t = M(torusGeo(0.064, 0.008), K.trim, 0, -0.15, 0); t.rotation.x = Math.PI / 2; sh.add(t); }
    sh.add(M(limbGeo(0.055, 0.047, 0.29), isGK ? K.shirt : skin, 0, 0, 0, true));
    const el = J(sh, 0, -0.29, 0);
    el.add(M(limbGeo(0.047, 0.036, 0.25), isGK ? K.shirt : skin, 0, 0, 0, true));
    const hand = J(el, 0, -0.27, 0);
    const palm = M(sphereGeo(isGK ? 0.058 : 0.045, 10, 8), isGK ? glove : skin, 0, -0.012, 0); palm.scale.set(0.8, 1.2, 0.58); hand.add(palm);
    sh.rotation.z = s * 0.12;
    return { sh, el };
  }
  const armL = makeArm(1), armR = makeArm(-1);

  function makeLeg(s) {
    const hip = J(hips, s * 0.095, -0.03, 0);
    hip.add(M(limbGeo(0.1, 0.092, 0.2), K.shorts, 0, 0, 0, true));
    hip.add(M(limbGeo(0.085, 0.062, 0.44), skin, 0, 0, 0, true));
    const knee = J(hip, 0, -0.44, 0);
    knee.add(M(limbGeo(0.062, 0.058, 0.08), skin));
    const sock = M(limbGeo(0.068, 0.044, 0.34), K.socks, 0, -0.07, 0, true); knee.add(sock);
    if (full) { const t = M(torusGeo(0.067, 0.01), K.trim, 0, -0.08, 0); t.rotation.x = Math.PI / 2; knee.add(t); }
    const ankle = J(knee, 0, -0.43, 0);
    const boot = M(sphereGeo(0.06, 12, 8), K.boots, 0, -0.035, 0.055, true); boot.scale.set(0.85, 0.62, 1.95); ankle.add(boot);
    ankle.add(M(geo('sole', () => new THREE.BoxGeometry(0.08, 0.012, 0.22)), K.sole, 0, -0.068, 0.05));
    return { hip, knee, ankle };
  }
  const legL = makeLeg(1), legR = makeLeg(-1);

  for (const c of casters) c.castShadow = true;

  // ---------- 애니메이션 ----------
  let phase = 0, t = 0;
  const lerp = THREE.MathUtils.lerp;
  const ease = x => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);
  function key(frames, x) {
    if (x <= frames[0][0]) return frames[0][1];
    for (let i = 1; i < frames.length; i++) {
      if (x <= frames[i][0]) { const [t0, v0] = frames[i - 1], [t1, v1] = frames[i]; return lerp(v0, v1, ease((x - t0) / (t1 - t0))); }
    }
    return frames[frames.length - 1][1];
  }
  const P = {};
  function blend(a, b, w) { for (const k in a) P[k] = lerp(a[k], b[k], w); }

  // s: { speed, kick: 0..1 진행도 또는 -1, slide: bool, stunned: bool, holding: bool (GK 공 잡음) }
  function animate(dt, s) {
    t += dt;
    const sp = s.speed || 0;
    phase += dt * (4 + sp * 1.05);
    const b = Math.sin(t * 2.2);
    const idle = {
      hipY: 0.975 + b * 0.004, lean: 0.04 + b * 0.01, twist: 0, side: 0, headX: -0.03,
      lHip: -0.04, rHip: 0.05, lKnee: 0.08, rKnee: 0.06, lAnk: 0, rAnk: 0,
      lSh: 0.05, rSh: -0.03, lEl: -0.25, rEl: -0.2, lShZ: 0.12, rShZ: -0.12,
    };
    const ps = Math.sin(phase), pc = Math.cos(phase);
    const amp = Math.min(1, sp / 7);
    const run = {
      hipY: 0.95 + Math.abs(pc) * 0.045 * amp, lean: 0.08 + 0.14 * amp, twist: 0.18 * ps * amp, side: 0.03 * pc * amp, headX: -0.12,
      lHip: -0.85 * ps * amp, rHip: 0.85 * ps * amp,
      lKnee: Math.max(0, 1.5 * Math.sin(phase + 1.3)) * amp + 0.15, rKnee: Math.max(0, -1.5 * Math.sin(phase + 1.3)) * amp + 0.15,
      lAnk: 0.3 * pc * amp, rAnk: -0.3 * pc * amp,
      lSh: 0.85 * ps * amp, rSh: -0.85 * ps * amp, lEl: -1.0 - 0.4 * amp, rEl: -1.0 - 0.4 * amp, lShZ: 0.18, rShZ: -0.18,
    };
    blend(idle, run, Math.min(1, sp / 2.5));

    if (s.kick >= 0) {
      // player.html 슛 키프레임의 임팩트 구간(0.35~0.8)만 빠르게 재생
      const k = 0.35 + s.kick * 0.45, w = Math.min(1, Math.sin(Math.PI * Math.min(1, s.kick * 1.1)) * 2.5);
      const kick = {
        rHip: key([[0, 0], [0.25, 0.25], [0.42, 0.75], [0.52, -1.2], [0.66, -1.35], [1, 0]], k),
        rKnee: key([[0, 0.05], [0.25, 0.5], [0.42, 1.65], [0.52, 0.15], [0.66, 0.25], [1, 0.05]], k),
        rAnk: key([[0, 0], [0.42, 0.6], [0.52, 0.5], [1, 0]], k),
        lHip: key([[0, 0], [0.25, -0.35], [0.42, -0.15], [0.66, 0.1], [1, 0]], k),
        lKnee: key([[0, 0.05], [0.25, 0.35], [0.45, 0.4], [0.66, 0.2], [1, 0.05]], k),
        lean: key([[0, 0.03], [0.42, -0.12], [0.55, 0.25], [0.7, 0.18], [1, 0.03]], k),
        twist: key([[0, 0], [0.42, 0.35], [0.55, -0.3], [1, 0]], k),
        lShZ: key([[0, 0.12], [0.42, 0.9], [0.6, 0.7], [1, 0.12]], k),
        rShZ: key([[0, -0.12], [0.42, -0.5], [0.55, -0.3], [1, -0.12]], k),
      };
      for (const n in kick) P[n] = lerp(P[n], kick[n], w);
    }
    if (s.slide) {
      Object.assign(P, { hipY: 0.42, lean: -0.55, twist: 0, side: 0, rHip: -1.45, rKnee: 0.05, lHip: -0.7, lKnee: 1.6, lSh: -0.4, rSh: 0.6, lShZ: 0.6, rShZ: -0.6, lEl: -0.3, rEl: -0.3, headX: 0.3 });
    } else if (s.stunned) {
      P.lean = -0.25 + Math.sin(t * 18) * 0.06; P.lShZ = 0.7; P.rShZ = -0.7; P.headX = 0.2;
    }
    if (s.holding) { P.lSh = P.rSh = -1.1; P.lEl = P.rEl = -1.0; P.lShZ = 0.25; P.rShZ = -0.25; }

    hips.position.y = P.hipY; hips.position.x = P.side; hips.rotation.y = P.twist * 0.4;
    spine.rotation.x = P.lean; chest.rotation.y = -P.twist; neck.rotation.x = P.headX - P.lean * 0.6;
    legL.hip.rotation.x = P.lHip; legR.hip.rotation.x = P.rHip;
    legL.knee.rotation.x = P.lKnee; legR.knee.rotation.x = P.rKnee;
    legL.ankle.rotation.x = P.lAnk || 0; legR.ankle.rotation.x = P.rAnk || 0;
    legL.hip.rotation.z = 0.03; legR.hip.rotation.z = -0.03;
    armL.sh.rotation.x = P.lSh; armR.sh.rotation.x = P.rSh;
    armL.sh.rotation.z = P.lShZ; armR.sh.rotation.z = P.rShZ;
    armL.el.rotation.x = P.lEl; armR.el.rotation.x = P.rEl;
  }
  animate(0, { speed: 0, kick: -1 });

  return { group: root, animate };
}

// 축구공 (흰 바탕 + 오각형 패치 12개)
export function createBall(r = 0.11) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 2), std(0xffffff, 0.35));
  body.castShadow = true; g.add(body);
  const dirs = new THREE.IcosahedronGeometry(1, 0).attributes.position;
  const seen = [];
  const patchMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.4, polygonOffset: true, polygonOffsetFactor: -1 });
  const patchGeo = new THREE.CircleGeometry(r * 0.36, 5);
  for (let i = 0; i < dirs.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(dirs, i).normalize();
    if (seen.some(u => u.distanceTo(v) < 1e-3)) continue;
    seen.push(v);
    const p = new THREE.Mesh(patchGeo, patchMat);
    p.position.copy(v).multiplyScalar(r * 1.002); p.lookAt(v.clone().multiplyScalar(2));
    g.add(p);
  }
  return g;
}
