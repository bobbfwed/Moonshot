// The three.js scene: the world (terrain, cover, moon; see worldmesh.js), players, rocks with
// trails, meteor warnings, the dotted aiming path, hit and landing rings, the dig-out ring, and the
// camera (0.0.07: players in the air, the catch ring, a rooted player dimmed, the jump's dotted arc,
// each rock kind's look, a splitter's parts, armed mines with their reach, an aim preview that knows
// the kind: a heavy rock's shorter reach, a splitter's fan, where a mine would arm), which follows the player over the terrain without sinking into it. It draws the client's view of the game (see
// src/net/client.js) and never changes it. three.js is loaded as a classic script (global THREE).
// 0.0.09: a short camera shake when you are hit (opts.shake), a ring shot's gold ring round the world
// (ringFlourish), the first-game coach's dotted ring at hand height (opts.coachRing), and the camera swinging
// back to you after watching someone (follow(seat, true)).
// 0.0.11: lives on every pawn (Last One Standing: the ring at the feet in one arc per life, src/render/lives.js),
// and the rocks' trails dropped when the match's time jumps (a skip to the end of a round).
// 0.1.00: it draws the highlights' playback view (src/net/replay.js) the same way; opts.face turns the camera
// so a point stays in view (opts.faceSnap: at once), resetCamera() starts it afresh at a new clip.
// The frame loop creates no objects: every vector, matrix and colour it needs is made once here.
import { C, predictPath, launchState, worldOf, heightXYZ, zoneXYZ, ZONE, moonAt, KIND, kindOf, throwSpeed } from '../sim/index.js';
import { buildWorldScene, disposeWorldScene } from './worldmesh.js';
import { lifeArcCount, livesLeft, lifeTrack, lifeUpdate, arcLook, lifeBlinking } from './lives.js';

const THREE = globalThis.THREE;

/** View tuning (drawing and the camera only; physics tuning is in src/sim/constants.js). */
export const VIEW = Object.freeze({
  FOV: 55,
  CAM_HEIGHT: 11,           // camera height above the surface under it... (units)
  CAM_BACK: 10,             // ...and how far behind the player
  CAM_LOOK_AHEAD: 4.5,      // look-at point ahead of the player on the surface
  CAM_LOOK_UP: 0.8,         // look-at point height
  CAM_FOLLOW: 6,            // 1/s smoothing of the camera "up"
  CAM_AUTO_TURN: 0.9,       // rad/s max auto-turn toward walking direction
  CAM_KEY_TURN: 1.6,        // rad/s manual turn (Q/E, buttons)
  TRAIL_POINTS: 90,         // samples per rock trail
  TRAIL_SAMPLE: 1 / 30,     // s between trail samples (90 x 1/30 = 3 s)
  TRAIL_BRIGHT: 0.55,
  PATH_EVERY: 2,            // predicted path: store every 2nd sim step
  PATH_DOT_EVERY: 0.1,      // s of flight between predicted-path dots
  PATH_DOT_SIZE: 0.11,      // dot radius (units)
  // Wide, short screens (phone landscape) get a closer camera.
  SHORT_H: 480,             // CSS px height at or below which the short framing applies fully
  TALL_H: 700,              // ...and at or above which the desktop framing applies
  // Phone landscape (0.0.06): higher and closer, looking at the player, so he is about 30% larger
  // and stands mid-screen between the top bar and the bottom controls, with a little more ground
  // visible ahead than before (0.0.05: height 7.2, back 7.6, ahead 4.2, up 1.1, fov 50 left the
  // planet low and the player small).
  CAM_SHORT: { height: 5.5, back: 4, ahead: 0.25, up: 0.4, fov: 50 },
  CAM_CLEAR: 1.6,           // the camera (and its line to the player) stays this far above the ground
  CAM_GROUND_FOLLOW: 4,     // 1/s smoothing of the ground height the camera follows
  DIG_SEGMENTS: 32,         // pieces of the dig-out progress ring
  QUALITY_CHECK_EVERY: 2,   // s between render-scale adjustments
  SLOW_FRAME_MS: 26,        // average frame time above which render scale drops
  FAST_FRAME_MS: 15,        // ...and below which it may rise again
  MAX_ROCKS: 100,           // rock slots drawn: the rocks, a splitter's parts, provisional throws
  CATCH_RING: 0.95,         // the catch window's ring round a pawn (radius, units)
  JUMP_DOT_EVERY: 4,        // the jump's arc: a dot every this many stored points
  SHAKE: 0.12,              // the camera's shake at its strongest when you are hit (units; 0.0.09)
  CAM_FACE_TURN: 2.2,       // rad/s the camera turns to keep a replay's other player or rock in view (0.1.00)
});

/** The player colours to choose from in the lobby (the first four are the solo seats' colours). */
export const PALETTE_HEX = [0xFF5A5F, 0x2EC4B6, 0xFFBF3C, 0x7B6CF6, 0x3DDC84, 0x4FA8FF, 0xF26DB5, 0xC9D1E0];
export const PALETTE_CSS = PALETTE_HEX.map((c) => `#${c.toString(16).toUpperCase().padStart(6, '0')}`);
/**
 * Each seat's colour now. Seat i has palette colour i until the lobby says otherwise
 * (setSeatColors); the HUD, the radar and the renderer all read these, so a seat looks the same
 * everywhere.
 */
export const SEAT_HEX = PALETTE_HEX.slice();
export const SEAT_CSS = PALETTE_CSS.slice();

/**
 * Sets the seats' colours from palette indexes (-1 or missing: the seat's own default). Returns
 * true if anything changed (the renderer and the HUD then recolour).
 */
export function setSeatColors(indexes) {
  let changed = false;
  for (let i = 0; i < SEAT_HEX.length; i++) {
    const c = indexes && indexes[i] >= 0 && indexes[i] < PALETTE_HEX.length ? indexes[i] : i;
    if (SEAT_HEX[i] !== PALETTE_HEX[c]) { SEAT_HEX[i] = PALETTE_HEX[c]; SEAT_CSS[i] = PALETTE_CSS[c]; changed = true; }
  }
  return changed;
}
export const OUTCOME_HEX = { land: 0xFFBF3C, orbit: 0xFF5A5F, escape: 0x8A93A8 };
export const OUTCOME_CSS = { land: '#FFBF3C', orbit: '#FF5A5F', escape: '#8A93A8' };
const METEOR_HEX = 0xFF7A3C;

/** True if WebGL is drawn by a software stand-in (SwiftShader, llvmpipe): fill-rate bound. */
function softwareGl() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    if (gl && gl.getExtension('WEBGL_lose_context')) gl.getExtension('WEBGL_lose_context').loseContext();
    return /swiftshader|llvmpipe|software|basic render/i.test(name);
  } catch { return false; }
}

/**
 * Builds the scene on a canvas. Returns the renderer's interface (see the end of this function).
 * Throws if WebGL is unavailable.
 */
export function createRenderer(canvas) {
  const SOFTWARE_GL = softwareGl();
  const DEVICE_DPR = Math.min(2, window.devicePixelRatio || 1);
  // MSAA only where it is cheap and visible: hardware GL at a low pixel ratio.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !SOFTWARE_GL && DEVICE_DPR < 1.5, powerPreference: 'high-performance' });
  // Render scale adapts to frame time (see adaptQuality); starts at the device ratio.
  let renderDpr = SOFTWARE_GL ? 1 : DEVICE_DPR;
  renderer.setPixelRatio(renderDpr);
  renderer.setClearColor(0x0B1020, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(VIEW.FOV, 1, 0.1, 1200);
  scene.add(new THREE.HemisphereLight(0x8a9bc4, 0x0b1020, 0.55));
  scene.add(new THREE.AmbientLight(0x1b2233, 0.5));
  const keyLight = new THREE.DirectionalLight(0xfff1e0, 0.95);
  const rimLight = new THREE.DirectionalLight(0x2EC4B6, 0.35);
  scene.add(keyLight, keyLight.target, rimLight, rimLight.target);

  // Reusable temporaries (no allocation in the frame loop).
  const tA = new THREE.Vector3(), tB = new THREE.Vector3(), tC = new THREE.Vector3();
  const tD = new THREE.Vector3(), tE = new THREE.Vector3(), tS = new THREE.Vector3();
  const tM = new THREE.Matrix4();
  const tQ = new THREE.Quaternion();
  const tEuler = new THREE.Euler();
  const Z_AXIS = new THREE.Vector3(0, 0, 1);
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const tColor = new THREE.Color();
  const dotColor = new THREE.Color();

  // ---- The world (terrain, cover, atmosphere, moon): rebuilt only when the world changes -------
  let W = null, ws = null;
  const moonP = [0, 0, 0];
  /** Builds the drawn world for the view's world if it is not the one shown. */
  function setWorld(view) {
    const w = worldOf(view);
    if (w === W) return;
    disposeWorldScene(ws);
    W = w;
    ws = buildWorldScene(W);
    scene.add(ws.group);
    planetSphere.radius = W.radius;
    cam.init = false;
  }

  // ---- Stars ---------------------------------------------------------------------------------
  (function buildStars() {
    let s = 987654321;
    const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (const layer of [{ n: 900, size: 1.2, color: 0x8F9AB5 }, { n: 220, size: 2.2, color: 0xE6EAF5 }]) {
      const arr = new Float32Array(layer.n * 3);
      for (let i = 0; i < layer.n; i++) {
        const z = 2 * r() - 1, ph = 2 * Math.PI * r(), q = Math.sqrt(1 - z * z);
        arr[i * 3] = 500 * q * Math.cos(ph); arr[i * 3 + 1] = 500 * q * Math.sin(ph); arr[i * 3 + 2] = 500 * z;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: layer.color, size: layer.size, sizeAttenuation: false })));
    }
  })();

  // ---- Shared geometries ----------------------------------------------------------------------
  const discGeo = new THREE.CircleGeometry(1, 24);                 // faces +z
  const flatDiscGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2); // faces +y
  const ringGeo = new THREE.RingGeometry(0.86, 1, 48);            // faces +z
  const flatRingGeo = new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2);
  const rockGeo = new THREE.DodecahedronGeometry(C.ROCK_RADIUS, 0);
  const shadowMaterial = (opacity) => new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity, depthWrite: false });

  // ---- Players: a pawn (base plate + capsule), one light band, two "ammo" rings that light up
  // per carried rock, and a flat direction notch on the base. No limbs, no faces. ---------------
  const notchGeo = (() => {
    const s = new THREE.Shape();
    s.moveTo(0, 0.24); s.lineTo(0.16, 0); s.lineTo(-0.16, 0); s.closePath();
    // Shape lies in XY pointing +y; lay it flat pointing +z.
    return new THREE.ShapeGeometry(s).rotateX(Math.PI / 2);
  })();
  const pawnBaseGeo = new THREE.CylinderGeometry(0.44, 0.48, 0.12, 20);
  const pawnBodyGeo = new THREE.CapsuleGeometry(0.3, 0.68, 4, 12);   // 0.68 + 2 x 0.3 = 1.28 tall
  const bandGeo = new THREE.TorusGeometry(0.305, 0.03, 4, 20).rotateX(Math.PI / 2);
  // Team marks on the band (shapes, so teams never depend on colour alone): team A a thick round
  // ring, team B a square ring turned to a diamond (a torus of four segments).
  const ringMarkGeo = new THREE.TorusGeometry(0.37, 0.055, 6, 24).rotateX(Math.PI / 2);
  const diamondMarkGeo = new THREE.TorusGeometry(0.46, 0.06, 4, 4).rotateX(Math.PI / 2);
  const xBarGeo = new THREE.BoxGeometry(1.0, 0.06, 0.14);
  // Lives (0.0.11, Last One Standing): the seat's coloured ring at the feet is split into one arc per
  // life, lit for a life left and dark for one lost, in the same lit/dark language as the ammo rings
  // on the body (rocks are bands round the body, team marks a ring or a diamond on the light band:
  // lives alone lie flat on the ground, in pieces). A life lost blinks white, then goes dark. The arcs
  // of n lives are made once for each n met (a match's lives never change during it). Respawn has no
  // lives: the whole ring as before.
  const LIFE = Object.freeze({ IN: 0.6, OUT: 0.9, GAP: 0.28 });
  const lifeGeos = new Map();
  /** The n arcs of n lives (flat, facing up), the first behind the pawn, going round. */
  function lifeArcs(n) {
    let list = lifeGeos.get(n);
    if (!list) {
      list = [];
      const gap = n > 1 ? LIFE.GAP : 0, span = (Math.PI * 2 - gap * n) / n;
      for (let k = 0; k < n; k++) {
        const start = Math.PI / 2 - span / 2 + k * (span + gap);
        list.push(new THREE.RingGeometry(LIFE.IN, LIFE.OUT, Math.max(6, Math.ceil(64 / n)), 1, start, span).rotateX(-Math.PI / 2));
      }
      lifeGeos.set(n, list);
    }
    return list;
  }
  const lifeFlashMat = new THREE.MeshBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 1, depthWrite: false });

  /** One seat's pawn. */
  function makePlayerView(i) {
    const color = SEAT_HEX[i];
    const g = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.12 });
    const baseMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(color).multiplyScalar(0.55) });
    const base = new THREE.Mesh(pawnBaseGeo, baseMat);
    base.position.y = 0.06;
    g.add(base);
    const body = new THREE.Mesh(pawnBodyGeo, mat);
    body.position.y = 0.12 + 0.64;          // stands on the base; top at 1.4
    g.add(body);
    const light = new THREE.MeshBasicMaterial({ color: 0xF4F1EA, side: THREE.DoubleSide });
    const band = new THREE.Mesh(bandGeo, light);
    band.position.y = 1.08;
    g.add(band);
    const markA = new THREE.Mesh(ringMarkGeo, light);
    const markB = new THREE.Mesh(diamondMarkGeo, light);
    markA.position.y = 1.08; markB.position.y = 1.08;
    markA.visible = false; markB.visible = false;
    g.add(markA, markB);
    // Ammo rings: bright when holding a rock, dark when empty.
    const ammoOff = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.35) });
    const ammo = [];
    for (let k = 0; k < C.MAX_CARRY; k++) {
      const m = new THREE.Mesh(bandGeo, ammoOff);
      m.position.y = 0.5 + k * 0.16;
      g.add(m);
      ammo.push(m);
    }
    const marker = new THREE.Mesh(notchGeo, light);
    marker.position.set(0, 0.125, 0.47);
    g.add(marker);
    const shadow = new THREE.Mesh(flatDiscGeo, shadowMaterial(0.5));
    shadow.scale.setScalar(0.62);
    shadow.position.y = 0.04;
    g.add(shadow);
    const ring = new THREE.Mesh(flatRingGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65, depthWrite: false }));
    ring.scale.setScalar(0.78);
    ring.position.y = 0.05;
    g.add(ring);
    // The catch window: a bright ring round the body for its quarter second.
    const catchRing = new THREE.Mesh(flatRingGeo, new THREE.MeshBasicMaterial({ color: 0xF4F1EA, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
    catchRing.scale.setScalar(VIEW.CATCH_RING);
    catchRing.position.y = C.BODY_CENTRE_HEIGHT;
    catchRing.visible = false;
    g.add(catchRing);
    // Knocked-out marker: a flat grey X.
    const xMat = new THREE.MeshBasicMaterial({ color: 0x6B7590 });
    const xg = new THREE.Group();
    const bar1 = new THREE.Mesh(xBarGeo, xMat);
    const bar2 = new THREE.Mesh(xBarGeo, xMat);
    bar1.rotation.y = Math.PI / 4; bar2.rotation.y = -Math.PI / 4;
    xg.add(bar1, bar2);
    xg.position.y = 0.06;
    xg.visible = false;
    g.add(xg);
    // Lives (0.0.11): arcs made when a match's number of lives is first seen (see LIFE above).
    const lives = new THREE.Group();
    lives.position.y = 0.055;
    lives.visible = false;
    g.add(lives);
    const lifeOn = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide });
    // A life lost: the seat's colour, dark (as an empty ammo ring is), so the slots still count to the match's lives.
    const lifeOff = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.28), transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
    g.visible = false;
    scene.add(g);
    return { group: g, base, body, band, markA, markB, ammo, ammoOn: -1, ammoLit: light, ammoOff, marker, ring, catchRing, out: xg, mat, baseMat, hex: color, dim: false,
      lives, lifeArcs: [], lifeN: 0, lifeOn, lifeOff, life: lifeTrack(), lifeLooks: new Int8Array(9).fill(-1) };
  }
  const playerViews = SEAT_HEX.map((_, i) => makePlayerView(i));

  /** Gives each pawn its seat's colour now (SEAT_HEX), after the lobby changed one. */
  function recolorPlayers() {
    for (let i = 0; i < playerViews.length; i++) {
      const v = playerViews[i], hex = SEAT_HEX[i];
      if (v.hex === hex) continue;
      v.hex = hex;
      v.mat.color.setHex(hex).multiplyScalar(v.dim ? 0.4 : 1); v.mat.emissive.setHex(hex);
      v.baseMat.color.setHex(hex).multiplyScalar(0.55);
      v.ammoOff.color.setHex(hex).multiplyScalar(0.35);
      v.ring.material.color.setHex(hex);
      v.lifeOn.color.setHex(hex);
      v.lifeOff.color.setHex(hex).multiplyScalar(0.28);
    }
  }

  /** Gives a pawn the arcs of n lives (0: none); made when a match's lives are first seen, not per frame. */
  function setLifeArcs(v, n) {
    for (const m of v.lifeArcs) v.lives.remove(m);
    v.lifeArcs.length = 0;
    v.lifeN = n;
    v.life = lifeTrack();
    v.lifeLooks.fill(-1);
    if (!n) { v.lives.visible = false; return; }
    for (const geo of lifeArcs(n)) {
      const m = new THREE.Mesh(geo, v.lifeOn);
      v.lives.add(m);
      v.lifeArcs.push(m);
    }
  }

  /** Orients a group so its local +y is `up` and local +z is `fwd` (unit THREE vectors). */
  function orient(obj, up, fwd) {
    tC.crossVectors(up, fwd).normalize();      // local +x
    tM.makeBasis(tC, up, fwd);
    obj.quaternion.setFromRotationMatrix(tM);
  }

  // ---- Rocks (one view per rock slot), trails, warnings ---------------------------------------
  const trailBlend = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, vertexColors: true };
  // All rock bodies are one instanced mesh, all rock shadows another (2 draw calls).
  const rockInst = new THREE.InstancedMesh(rockGeo, new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x161b28 }), VIEW.MAX_ROCKS);
  rockInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rockInst.frustumCulled = false;
  const rockShadowInst = new THREE.InstancedMesh(discGeo, shadowMaterial(0.42), VIEW.MAX_ROCKS);
  rockShadowInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rockShadowInst.frustumCulled = false;
  rockInst.setColorAt(0, new THREE.Color(0xffffff));   // creates the instanceColor buffer
  scene.add(rockInst, rockShadowInst);
  // The special kinds (src/sim/rocks.js) each have their own instanced body and a mark, told apart by
  // shape: heavy is larger and dark with an amber band; a splitter is three lobes with teal seams; a
  // mine is a flat disc with a small light (it blinks once armed); a splitter's part is a small teal-
  // edged lobe. Each slot is drawn in its kind's meshes and hidden in the others.
  const instOf = (geo, mat, colored) => {
    const m = new THREE.InstancedMesh(geo, mat, VIEW.MAX_ROCKS);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    if (colored) m.setColorAt(0, new THREE.Color(0xffffff));
    m.count = 0;
    scene.add(m);
    return m;
  };
  const lobesGeo = (() => {
    // Three lobes round a short axis, merged into one geometry (non-indexed, positions and normals).
    const parts = [0, 1, 2].map((k) => new THREE.IcosahedronGeometry(0.22, 0).toNonIndexed()
      .translate(0.17 * Math.cos(k * 2.094), 0, 0.17 * Math.sin(k * 2.094)));
    const n = parts.reduce((a, g) => a + g.attributes.position.count, 0);
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    let o = 0;
    for (const g of parts) { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); o += g.attributes.position.count; g.dispose(); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    return geo;
  })();
  const KIND_MESH = {
    heavy: instOf(new THREE.DodecahedronGeometry(0.45, 0), new THREE.MeshLambertMaterial({ color: 0x34363D, emissive: 0x0d0f14 }), false),
    heavyBand: instOf(new THREE.TorusGeometry(0.43, 0.065, 4, 18).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xFFBF3C }), false),
    split: instOf(lobesGeo, new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x161b28 }), true),
    splitSeam: instOf(new THREE.TorusGeometry(0.3, 0.035, 4, 18).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2EC4B6 }), false),
    mine: instOf(new THREE.CylinderGeometry(0.4, 0.4, 0.13, 18), new THREE.MeshLambertMaterial({ color: 0x2A3142, emissive: 0x0b0e16 }), false),
    mineLight: instOf(new THREE.SphereGeometry(0.075, 8, 6).translate(0, 0.1, 0), new THREE.MeshBasicMaterial({ color: 0xffffff }), true),
    frag: instOf(new THREE.IcosahedronGeometry(0.25, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x0f3a36 }), true),
  };
  const KIND_MESHES = Object.values(KIND_MESH);
  /** Which meshes draw a slot of each kind (by kind id; parts have their own). */
  const MESHES_OF = [[rockInst], [KIND_MESH.heavy, KIND_MESH.heavyBand], [KIND_MESH.split, KIND_MESH.splitSeam], [KIND_MESH.mine, KIND_MESH.mineLight]];
  const FRAG_MESHES = [KIND_MESH.frag];
  const ZERO_M = new THREE.Matrix4().makeScale(0, 0, 0);
  const MINE_OFF = new THREE.Color(0x5A2A2A), MINE_ON = new THREE.Color(0xFF5A5F), MINE_DIM = new THREE.Color(0x7A3434);
  /** A slot's body: drawn with `list` (the meshes of its kind) at tM, hidden in every other mesh. */
  function placeSlot(k, list) {
    if (list !== MESHES_OF[0]) rockInst.setMatrixAt(k, ZERO_M);
    for (const m of KIND_MESHES) m.setMatrixAt(k, list.includes(m) ? tM : ZERO_M);
    if (list === MESHES_OF[0]) rockInst.setMatrixAt(k, tM);
  }
  const UP_Q = new THREE.Quaternion();
  const GROUND_ROCK = new THREE.Color(0x6C758B);
  const BURIED_ROCK = new THREE.Color(0x8A8270);
  let colorsDirty = true;

  /** One rock slot's trail and meteor warning. */
  function makeRockView(k) {
    const tg = new THREE.BufferGeometry();
    const tp = new Float32Array((VIEW.TRAIL_POINTS + 1) * 3);
    const tc = new Float32Array((VIEW.TRAIL_POINTS + 1) * 3);
    tg.setAttribute('position', new THREE.BufferAttribute(tp, 3));
    tg.setAttribute('color', new THREE.BufferAttribute(tc, 3));
    tg.setDrawRange(0, 0);
    const trail = new THREE.Line(tg, new THREE.LineBasicMaterial(trailBlend));
    trail.frustumCulled = false;
    // Meteor warning: pulsing ring on the ground and a thin vertical beam.
    const warn = new THREE.Group();
    const wring = new THREE.Mesh(flatRingGeo, new THREE.MeshBasicMaterial({ color: METEOR_HEX, transparent: true, opacity: 0.9, depthWrite: false }));
    wring.position.y = 0.06;
    const wring2 = new THREE.Mesh(flatRingGeo, new THREE.MeshBasicMaterial({ color: METEOR_HEX, transparent: true, opacity: 0.35, depthWrite: false }));
    wring2.position.y = 0.06;
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, C.METEOR_START_ALT, 0], 3));
    const beam = new THREE.Line(bg, new THREE.LineBasicMaterial({ color: METEOR_HEX, transparent: true, opacity: 0.5 }));
    warn.add(wring, wring2, beam);
    warn.visible = false;
    scene.add(trail, warn);
    return {
      trail, tp, tc,
      hist: new Float32Array(VIEW.TRAIL_POINTS * 3), head: 0, count: 0, lastSample: -1,
      warn, wring, wring2, spin: 1.5 + (k % 5) * 0.6, mineRing: null, mineKey: -9,
      rx: k * 1.7, ry: k * 0.9, rz: k * 2.3,
      sx: 0.85 + 0.3 * ((k * 37) % 10) / 10, sy: 0.8 + 0.3 * ((k * 53) % 10) / 10,
      colorKey: -2,
    };
  }
  const rockViews = [];
  const ensureRockViews = (n) => { while (rockViews.length < Math.min(n, VIEW.MAX_ROCKS)) rockViews.push(makeRockView(rockViews.length)); };

  // Predicted path (aiming): a faint 1 px line plus a row of bright dots (one every
  // PATH_DOT_EVERY seconds) that read on both planet and sky.
  const PATH_MAX = Math.ceil(C.PREDICT_TIME / C.DT / VIEW.PATH_EVERY) + 4;
  const pathPos = new Float32Array(PATH_MAX * 3);
  const pathCol = new Float32Array(PATH_MAX * 3);
  const pathGeo = new THREE.BufferGeometry();
  pathGeo.setAttribute('position', new THREE.BufferAttribute(pathPos, 3));
  pathGeo.setAttribute('color', new THREE.BufferAttribute(pathCol, 3));
  pathGeo.setDrawRange(0, 0);
  const pathLine = new THREE.Line(pathGeo, new THREE.LineBasicMaterial(trailBlend));
  pathLine.frustumCulled = false;
  pathLine.visible = false;
  const DOT_STRIDE = Math.max(1, Math.round(VIEW.PATH_DOT_EVERY / (C.DT * VIEW.PATH_EVERY)));
  const DOT_MAX = Math.ceil(PATH_MAX / DOT_STRIDE) + 2;
  const pathDots = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), DOT_MAX);
  pathDots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pathDots.frustumCulled = false;
  pathDots.setColorAt(0, new THREE.Color(0xffffff));
  pathDots.count = 0;
  pathDots.visible = false;
  // Landing marker: bold ring, translucent fill, pulsing outer ring.
  const boldRingGeo = new THREE.RingGeometry(0.62, 1, 48);
  const landRing = new THREE.Mesh(boldRingGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 1, depthWrite: false, side: THREE.DoubleSide }));
  const landFill = new THREE.Mesh(discGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
  const landRing2 = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }));
  landRing.visible = false; landFill.visible = false; landRing2.visible = false;
  scene.add(pathLine, pathDots, landFill, landRing, landRing2);

  // A splitter's fan in the aim preview: the two side parts' paths after the split (the middle one
  // follows the main path), and where a mine would arm: its reach round the landing point.
  const FAN_MAX = PATH_MAX;
  const fanPos = [new Float32Array(FAN_MAX * 3), new Float32Array(FAN_MAX * 3)];
  const fanLines = fanPos.map((arr) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    g.setDrawRange(0, 0);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x2EC4B6, transparent: true, opacity: 0.85 }));
    l.frustumCulled = false; l.visible = false;
    scene.add(l);
    return l;
  });
  const mineReach = new THREE.Mesh(new THREE.RingGeometry(0.95, 1, 64), new THREE.MeshBasicMaterial({ color: 0xFF5A5F, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }));
  mineReach.visible = false;
  scene.add(mineReach);
  const fanV = [0, 0, 0], fanP = [0, 0, 0];
  const fanRes = { p: [0, 0, 0], v: [0, 0, 0], at: -1, after: 0 };
  /** The predictor's step watcher for a splitter (made once): keeps the state at its split. */
  const fanStep = (pp, t, vv) => {
    if (fanRes.at < 0 && t >= fanRes.after - 1e-9) { fanRes.at = t; fanRes.p[0] = pp[0]; fanRes.p[1] = pp[1]; fanRes.p[2] = pp[2]; fanRes.v[0] = vv[0]; fanRes.v[1] = vv[1]; fanRes.v[2] = vv[2]; }
    return false;
  };

  // The jump being charged: a dotted arc in your colour along the flight, and a mark where it lands.
  const jumpDotsMax = 140;
  const jumpDots = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), jumpDotsMax);
  jumpDots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  jumpDots.frustumCulled = false; jumpDots.count = 0; jumpDots.visible = false;
  const jumpLand = new THREE.Mesh(boldRingGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
  jumpLand.visible = false;
  scene.add(jumpDots, jumpLand);
  /** The jump's arc: { pts (feet positions, flat xyz), count, land (unit) } or null; drawn in `hex`. */
  function updateJump(j, hex, clock) {
    if (!j || j.count < 2) { jumpDots.visible = false; jumpLand.visible = false; return; }
    if (jumpDots.material.color.getHex() !== hex) { jumpDots.material.color.setHex(hex); jumpLand.material.color.setHex(hex); }
    let n = 0;
    tQ.identity();
    // Dots along the body's middle, so the arc reads as where he will be.
    for (let i = VIEW.JUMP_DOT_EVERY; i < j.count && n < jumpDotsMax; i += VIEW.JUMP_DOT_EVERY) {
      tA.set(j.pts[i * 3], j.pts[i * 3 + 1], j.pts[i * 3 + 2]);
      const r = tA.length();
      tA.multiplyScalar((r + C.BODY_CENTRE_HEIGHT) / r);
      tS.setScalar(0.085);
      tM.compose(tA, tQ, tS);
      jumpDots.setMatrixAt(n++, tM);
    }
    jumpDots.count = n;
    jumpDots.instanceMatrix.needsUpdate = true;
    jumpDots.visible = true;
    placeOnSurface(jumpLand, j.land[0], j.land[1], j.land[2], 0.09);
    jumpLand.scale.setScalar(0.45 + 0.05 * Math.sin(clock * 8));
    jumpLand.visible = true;
  }

  // Walk target marker (your colour).
  const walkMarker = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: SEAT_HEX[0], transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
  walkMarker.scale.setScalar(0.4);
  walkMarker.visible = false;
  scene.add(walkMarker);

  // Dig-out progress: a ring round a half-buried rock that fills while you stand at it.
  const digRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.64, VIEW.DIG_SEGMENTS, 1), new THREE.MeshBasicMaterial({ color: 0xF4F1EA, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }));
  const digTrack = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.64, VIEW.DIG_SEGMENTS, 1), new THREE.MeshBasicMaterial({ color: 0xF4F1EA, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }));
  digRing.visible = false; digTrack.visible = false;
  scene.add(digTrack, digRing);
  const dig = { rock: -1, t: 0 };

  // Expanding rings for hits and landings (small pool).
  const fx = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    m.visible = false;
    scene.add(m);
    fx.push({ mesh: m, age: 0, life: 0, size: 1 });
  }
  let fxNext = 0;

  /** Starts an expanding ring on the surface below point p. */
  function spawnFx(p, hex, size, life) {
    if (!W) return;
    const f = fx[fxNext]; fxNext = (fxNext + 1) % fx.length;
    tA.set(p[0], p[1], p[2]).normalize();
    f.mesh.position.copy(tA).multiplyScalar(W.radius + heightXYZ(W, tA.x, tA.y, tA.z) + 0.08);
    f.mesh.quaternion.setFromUnitVectors(Z_AXIS, tA);
    f.mesh.material.color.setHex(hex);
    f.age = 0; f.life = life; f.size = size;
    f.mesh.visible = true;
  }

  // ---- Feel and feedback (0.0.09) ---------------------------------------------------------------
  // A ring shot's flourish: a bright ring round the whole world in the plane of the shot, swelling
  // and fading for a moment (only the thrower is shown it). The coach's dotted ring: dots marching
  // round the world at hand height, the way the player faces (the path a ring-speed throw takes).
  const flourishMesh = new THREE.Mesh(new THREE.TorusGeometry(1, 0.011, 6, 160), new THREE.MeshBasicMaterial({ color: 0xFFD27A, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  flourishMesh.visible = false;
  flourishMesh.frustumCulled = false;
  scene.add(flourishMesh);
  const flourish = { age: 0, life: 1.3, on: false };
  /** Starts a ring shot's flourish round the world, in the plane through the centre, `a` and `b` (unit-ish points). */
  function ringFlourish(a, b) {
    if (!W) return;
    tA.set(a[0], a[1], a[2]); tB.set(b[0], b[1], b[2]);
    tC.crossVectors(tA, tB);
    // The shot came all the way round (a and b nearly the same way): the plane across the view.
    if (tC.lengthSq() < 1e-6 * tA.lengthSq() * tB.lengthSq()) tC.crossVectors(cam.fwd, cam.up);
    tC.normalize();
    flourishMesh.quaternion.setFromUnitVectors(Z_AXIS, tC);
    flourish.age = 0; flourish.on = true;
    flourishMesh.visible = true;
  }
  function updateFlourish(dt) {
    if (!flourish.on) return;
    flourish.age += dt;
    const k = flourish.age / flourish.life;
    if (k >= 1) { flourish.on = false; flourishMesh.visible = false; return; }
    flourishMesh.scale.setScalar(W.radius + C.HAND_HEIGHT + 0.6 * k);
    flourishMesh.material.opacity = Math.min(1, 4 * k) * (1 - k) * 1.2;
  }

  const COACH_DOTS = 110;
  const COACH_GAP = 1.6;      // no dots this close to the player (units): the ring never covers him
  const coachDots = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: 0xFF5A5F, transparent: true, opacity: 0.85, depthWrite: false }), COACH_DOTS);
  coachDots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  coachDots.frustumCulled = false; coachDots.visible = false;
  scene.add(coachDots);
  /** The coach's dotted ring round the world through player `pl`, the way he faces; hidden for null. */
  function updateCoachRing(pl, clock) {
    if (!pl || !W) { coachDots.visible = false; return; }
    tA.fromArray(pl.u);
    tB.fromArray(pl.facing).addScaledVector(tA, -tB.dot(tA));
    if (tB.lengthSq() < 1e-8) tB.copy(cam.fwd).addScaledVector(tA, -cam.fwd.dot(tA));
    tB.normalize();
    const r = W.radius + heightXYZ(W, tA.x, tA.y, tA.z) + C.HAND_HEIGHT;
    tQ.identity();
    tS.setScalar(0.085);
    const shift = (clock * 0.6) % 1;
    const gap = COACH_GAP / r;
    let n = 0;
    for (let i = 0; i < COACH_DOTS; i++) {
      const a = ((i + shift) / COACH_DOTS) * Math.PI * 2;
      if (a < gap || a > Math.PI * 2 - gap) continue;
      tC.copy(tA).multiplyScalar(Math.cos(a) * r).addScaledVector(tB, Math.sin(a) * r);
      tM.compose(tC, tQ, tS);
      coachDots.setMatrixAt(n++, tM);
    }
    coachDots.count = n;
    coachDots.instanceMatrix.needsUpdate = true;
    coachDots.visible = true;
  }

  // A short camera shake when you are hit: the camera is moved a little (no new objects; smooth
  // noise from sines of the clock, so it reads as a jolt, not a jitter).
  function shakeCamera(amount, clock) {
    if (!(amount > 0)) return;
    const a = amount * VIEW.SHAKE;
    tC.crossVectors(cam.fwd, cam.up);
    const sx = Math.sin(clock * 61) + 0.5 * Math.sin(clock * 113), sy = Math.cos(clock * 53) + 0.5 * Math.sin(clock * 97);
    camera.position.addScaledVector(tC, a * sx).addScaledVector(cam.up, a * sy * 0.7);
  }

  /** Places a +z-facing flat object on the ground at unit direction (x, y, z), `lift` above it. */
  function placeOnSurface(obj, x, y, z, lift) {
    tA.set(x, y, z).normalize();
    obj.position.copy(tA).multiplyScalar(W.radius + heightXYZ(W, tA.x, tA.y, tA.z) + lift);
    obj.quaternion.setFromUnitVectors(Z_AXIS, tA);
  }

  // ---- Camera ---------------------------------------------------------------------------------
  const cam = { up: new THREE.Vector3(0, 1, 0), fwd: new THREE.Vector3(0, 0, 1), init: false, seat: -1, gh: 0, lift: 0 };
  // Current camera framing (set by resize() from VIEW and the screen shape).
  const frame3 = { height: VIEW.CAM_HEIGHT, back: VIEW.CAM_BACK, ahead: VIEW.CAM_LOOK_AHEAD, up: VIEW.CAM_LOOK_UP };
  let viewW = 1, viewH = 1;

  /** Follows a player: smooth up vector, forward kept tangent, auto-turn on tap-walks, manual turn. */
  function updateCamera(pl, dt, turn, autoTurn = true, face = null, faceSnap = false) {
    tA.fromArray(pl.u);
    const gh = heightXYZ(W, tA.x, tA.y, tA.z);
    if (!cam.init) {
      cam.up.copy(tA);
      cam.fwd.fromArray(pl.facing);
      cam.gh = gh; cam.lift = 0;
      cam.init = true;
    }
    cam.gh += (gh - cam.gh) * (1 - Math.exp(-dt * VIEW.CAM_GROUND_FOLLOW));
    cam.up.lerp(tA, 1 - Math.exp(-dt * VIEW.CAM_FOLLOW)).normalize();
    // Keep forward tangent (parallel transport as the player walks).
    cam.fwd.addScaledVector(cam.up, -cam.fwd.dot(cam.up));
    if (cam.fwd.lengthSq() < 1e-8) cam.fwd.set(1, 0, 0).addScaledVector(cam.up, -cam.up.x);
    cam.fwd.normalize();
    // Turn smoothly toward the walking direction on tap-walks (not while the stick or the keys steer:
    // their "up" is the camera's forward, and a camera that turned after them would walk you in circles).
    if (autoTurn && pl.moveDir && pl.target) {
      tB.fromArray(pl.moveDir);
      tC.crossVectors(cam.fwd, tB);
      const ang = Math.atan2(tC.dot(cam.up), cam.fwd.dot(tB));
      const maxTurn = VIEW.CAM_AUTO_TURN * dt * Math.min(1, Math.abs(ang) * 1.5);
      cam.fwd.applyAxisAngle(cam.up, Math.max(-maxTurn, Math.min(maxTurn, ang)));
    }
    if (turn) cam.fwd.applyAxisAngle(cam.up, turn * VIEW.CAM_KEY_TURN * dt);
    // A replay (0.1.00): turned so a point (the other player, or the rock) is ahead in view, smoothly
    // (at once with `faceSnap`: a new clip, or reduced motion).
    if (face) {
      tB.set(face[0], face[1], face[2]).normalize();
      tB.addScaledVector(cam.up, -tB.dot(cam.up));
      if (tB.lengthSq() > 1e-6) {
        tB.normalize();
        tC.crossVectors(cam.fwd, tB);
        const ang = Math.atan2(tC.dot(cam.up), cam.fwd.dot(tB));
        const maxTurn = faceSnap ? Math.PI : VIEW.CAM_FACE_TURN * dt;
        cam.fwd.applyAxisAngle(cam.up, Math.max(-maxTurn, Math.min(maxTurn, ang)));
      }
    }

    const base = W.radius + cam.gh;
    // Keep the camera, and the line from it to the player, clear of the ground: rise at once
    // when a peak is in the way, settle back slowly.
    let need = 0;
    for (let k = 1; k <= 4; k++) {
      tD.copy(cam.up).multiplyScalar(base + frame3.height * k / 4 + 0.4).addScaledVector(cam.fwd, -frame3.back * k / 4);
      const r = tD.length();
      tD.multiplyScalar(1 / r);
      need = Math.max(need, W.radius + heightXYZ(W, tD.x, tD.y, tD.z) + VIEW.CAM_CLEAR - r);
    }
    cam.lift = need > cam.lift ? need : cam.lift + (need - cam.lift) * (1 - Math.exp(-dt * 2));
    camera.position.copy(cam.up).multiplyScalar(base + frame3.height + Math.max(0, cam.lift)).addScaledVector(cam.fwd, -frame3.back);
    tB.copy(cam.up).multiplyScalar(base + frame3.up).addScaledVector(cam.fwd, frame3.ahead);
    camera.up.copy(cam.up);
    camera.lookAt(tB);
    // Key light from the upper left of the view, rim light from behind the planet.
    tC.crossVectors(cam.fwd, cam.up); // right
    keyLight.position.copy(camera.position).addScaledVector(tC, -14).addScaledVector(cam.up, 18);
    rimLight.position.copy(cam.up).multiplyScalar(10).addScaledVector(cam.fwd, 30);
  }

  // ---- Scene update -----------------------------------------------------------------------------
  /** Pawns from the view's players (in the air: his feet's height above the ground; catching: a ring; rooted or knocked back: dimmed). */
  function updatePlayers(view, clock, opts) {
    for (let i = 0; i < playerViews.length; i++) {
      const v = playerViews[i];
      const pl = view.players[i];
      // Respawn: a hit player is gone until he comes back.
      if (!pl || (!pl.alive && pl.respawnT > 0)) { v.group.visible = false; continue; }
      v.group.visible = true;
      tA.fromArray(pl.u);
      tB.fromArray(pl.facing);
      v.group.position.copy(tA).multiplyScalar(W.radius + heightXYZ(W, tA.x, tA.y, tA.z) + (pl.alt || 0));
      const own = i === opts.mySeat;
      v.catchRing.visible = pl.alive && (own ? opts.catchOpen || pl.catching : pl.catching);
      if (v.catchRing.visible) v.catchRing.scale.setScalar(VIEW.CATCH_RING * (0.92 + 0.08 * Math.sin(clock * 40)));
      const dim = pl.alive && ((own ? opts.rooted : pl.rootLeft > 0) || pl.knocked || pl.stunLeft > 0);
      if (dim !== v.dim) { v.dim = dim; v.mat.color.setHex(v.hex).multiplyScalar(dim ? 0.4 : 1); v.mat.emissiveIntensity = dim ? 0.02 : 0.12; }
      orient(v.group, tA, tB);
      const blink = pl.invuln > 0 && Math.floor(clock * 14) % 2 === 0;
      v.body.visible = pl.alive && !blink;
      v.base.visible = pl.alive;
      const team = pl.team >= 0 ? pl.team : -1;
      v.band.visible = pl.alive && !blink && team < 0;
      v.markA.visible = pl.alive && !blink && team === 0;
      v.markB.visible = pl.alive && !blink && team === 1;
      v.marker.visible = pl.alive;
      v.out.visible = !pl.alive;
      v.ring.material.opacity = pl.alive ? 0.65 : 0.2;
      // Lives (0.0.11): the ring split into one arc per life, in a mode with lives.
      const lifeN = lifeArcCount(view.rules);
      if (v.lifeN !== lifeN) setLifeArcs(v, lifeN);
      if (lifeN) {
        lifeUpdate(v.life, livesLeft(pl, lifeN), clock);
        const showArcs = pl.alive || lifeBlinking(v.life, clock);
        v.lives.visible = showArcs;
        v.ring.visible = !showArcs;
        if (showArcs) {
          for (let k = 0; k < lifeN; k++) {
            const look = arcLook(v.life, k, clock);
            if (v.lifeLooks[k] !== look) { v.lifeLooks[k] = look; v.lifeArcs[k].material = look === 1 ? v.lifeOn : look === 2 ? lifeFlashMat : v.lifeOff; }
          }
        }
      } else v.ring.visible = true;
      const lit = pl.alive ? pl.carried : 0;
      if (v.ammoOn !== lit) {
        v.ammoOn = lit;
        for (let k = 0; k < v.ammo.length; k++) v.ammo[k].material = k < lit ? v.ammoLit : v.ammoOff;
      }
      for (let k = 0; k < v.ammo.length; k++) v.ammo[k].visible = pl.alive && !blink;
      // Aiming: the notch grows.
      v.marker.scale.setScalar(pl.aiming ? 1.6 : 1);
    }
  }

  /** Copies one slot's trail history into another (a provisional rock handed to the host's). */
  function moveTrail(from, to) {
    const a = rockViews[from], b = rockViews[to];
    if (!a || !b) return;
    b.hist.set(a.hist); b.head = a.head; b.count = a.count; b.lastSample = a.lastSample;
    a.count = 0; a.head = 0; a.trail.geometry.setDrawRange(0, 0);
  }

  /** Rock bodies, shadows, trails and meteor warnings from the view's rocks. */
  function updateRocks(view, dt, clock) {
    const n = VIEW.TRAIL_POINTS;
    const rocks = view.rocks;
    const count = Math.min(rocks.length, VIEW.MAX_ROCKS);
    ensureRockViews(count);
    for (let i = 0; i < view.handoffs.length; i += 2) moveTrail(view.handoffs[i], view.handoffs[i + 1]);
    for (let k = 0; k < count; k++) {
      const rock = rocks[k];
      const rv = rockViews[k];
      const p = rock.p;
      if (rock.mode === 'flying') {
        rv.rx += dt * rv.spin; rv.ry += dt * rv.spin * 0.7;
        tEuler.set(rv.rx, rv.ry, rv.rz);
        tQ.setFromEuler(tEuler);
        tA.set(p[0], p[1], p[2]);
        tS.set(rv.sx, rv.sy, 1);
        tM.compose(tA, tQ, tS);
        const list = rock.frag ? FRAG_MESHES : MESHES_OF[rock.kind] || MESHES_OF[0];
        placeSlot(k, list);
        const hex = rock.meteor ? METEOR_HEX : (rock.owner >= 0 ? SEAT_HEX[rock.owner] : 0xffffff);
        if (rv.colorKey !== hex) {
          rv.colorKey = hex; tColor.setHex(hex);
          rockInst.setColorAt(k, tColor); KIND_MESH.split.setColorAt(k, tColor); KIND_MESH.frag.setColorAt(k, tColor); KIND_MESH.mineLight.setColorAt(k, tColor);
          colorsDirty = true;
        }
        if (rv.mineRing) rv.mineRing.visible = false;
        // Ground shadow shrinks away with altitude.
        const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
        tA.multiplyScalar(1 / r);
        const g = W.radius + heightXYZ(W, tA.x, tA.y, tA.z);
        const alt = r - g;
        if (alt < 6) {
          tB.copy(tA).multiplyScalar(g + 0.05);
          tQ.setFromUnitVectors(Z_AXIS, tA);
          tS.setScalar(0.34 * (1 - alt / 6) + 0.02);
          tM.compose(tB, tQ, tS);
        } else tM.makeScale(0, 0, 0);
        rockShadowInst.setMatrixAt(k, tM);
        // Trail samples on host time.
        if (rv.count === 0 || view.time - rv.lastSample >= VIEW.TRAIL_SAMPLE || view.time < rv.lastSample) {
          rv.hist[rv.head * 3] = p[0]; rv.hist[rv.head * 3 + 1] = p[1]; rv.hist[rv.head * 3 + 2] = p[2];
          rv.head = (rv.head + 1) % n;
          rv.count = Math.min(rv.count + 1, n);
          rv.lastSample = view.time;
        }
        tColor.setHex(hex);
        const cnt = rv.count;
        for (let j = 0; j < cnt; j++) {
          const idx = (rv.head - cnt + j + n) % n;
          rv.tp[j * 3] = rv.hist[idx * 3]; rv.tp[j * 3 + 1] = rv.hist[idx * 3 + 1]; rv.tp[j * 3 + 2] = rv.hist[idx * 3 + 2];
          const f = VIEW.TRAIL_BRIGHT * Math.pow((j + 1) / (cnt + 1), 1.6);
          rv.tc[j * 3] = tColor.r * f; rv.tc[j * 3 + 1] = tColor.g * f; rv.tc[j * 3 + 2] = tColor.b * f;
        }
        rv.tp[cnt * 3] = p[0]; rv.tp[cnt * 3 + 1] = p[1]; rv.tp[cnt * 3 + 2] = p[2];
        rv.tc[cnt * 3] = tColor.r * VIEW.TRAIL_BRIGHT; rv.tc[cnt * 3 + 1] = tColor.g * VIEW.TRAIL_BRIGHT; rv.tc[cnt * 3 + 2] = tColor.b * VIEW.TRAIL_BRIGHT;
        rv.trail.geometry.setDrawRange(0, cnt + 1);
        rv.trail.geometry.attributes.position.needsUpdate = true;
        rv.trail.geometry.attributes.color.needsUpdate = true;
        rv.trail.visible = true;
        rv.warn.visible = false;
      } else {
        if (rv.count) { rv.count = 0; rv.head = 0; rv.trail.geometry.setDrawRange(0, 0); }
        rv.trail.visible = false;
        if (rock.mode === 'ground' || rock.mode === 'mine') {
          // On the ground (its point is on the terrain); half sunk in dust; a mine where it landed.
          const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]) || 1;
          tA.set(p[0] / r, p[1] / r, p[2] / r);
          const buried = zoneXYZ(W, tA.x, tA.y, tA.z) === ZONE.DUST;
          const mineLaid = rock.mode === 'mine';
          const flat = rock.kind === KIND.MINE;
          tB.copy(tA).multiplyScalar(r + (buried ? -0.1 : flat ? 0.07 : 0.12));
          // A mine lies flat on the ground; other rocks lie as they fell.
          if (flat) tQ.setFromUnitVectors(Y_AXIS, tA); else { tEuler.set(rv.rx, rv.ry, rv.rz); tQ.setFromEuler(tEuler); }
          tS.set(flat ? 1 : rv.sx, flat ? 1 : rv.sy, flat ? 1 : 1);
          tM.compose(tB, tQ, tS);
          placeSlot(k, MESHES_OF[rock.kind] || MESHES_OF[0]);
          // A laid mine's light: dull while it arms, blinking once armed.
          const armedBlink = mineLaid && rock.armed ? (Math.floor(clock * 3) % 2 === 0 ? -5 : -6) : mineLaid ? -7 : -1;
          const key = buried ? -3 : armedBlink;
          if (rv.colorKey !== key) {
            rv.colorKey = key;
            rockInst.setColorAt(k, buried ? BURIED_ROCK : GROUND_ROCK);
            KIND_MESH.split.setColorAt(k, buried ? BURIED_ROCK : GROUND_ROCK);
            KIND_MESH.mineLight.setColorAt(k, key === -5 ? MINE_ON : key === -6 ? MINE_DIM : MINE_OFF);
            colorsDirty = true;
          }
          // An armed mine's reach: a thin ring on the ground.
          if (mineLaid && rock.armed) {
            if (!rv.mineRing) {
              rv.mineRing = new THREE.Mesh(new THREE.RingGeometry(0.965, 1, 64), new THREE.MeshBasicMaterial({ color: 0xFF5A5F, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }));
              scene.add(rv.mineRing);
            }
            const reach = (kindOf(rock.kind).mine || { reach: 1.6 }).reach;
            placeOnSurface(rv.mineRing, tA.x, tA.y, tA.z, 0.06);
            rv.mineRing.scale.setScalar(reach);
            rv.mineRing.material.opacity = 0.32 + 0.18 * Math.sin(clock * 5);
            rv.mineRing.visible = true;
          } else if (rv.mineRing) rv.mineRing.visible = false;
          tB.copy(tA).multiplyScalar(r + 0.04);
          tQ.setFromUnitVectors(Z_AXIS, tA);
          tS.setScalar(buried ? 0.0 : 0.42);
          tM.compose(tB, tQ, tS);
          rockShadowInst.setMatrixAt(k, tM);
          rv.warn.visible = false;
        } else if (rock.mode === 'incoming' && rock.mp) {
          tM.makeScale(0, 0, 0);
          placeSlot(k, MESHES_OF[0]);
          rockShadowInst.setMatrixAt(k, tM);
          if (rv.mineRing) rv.mineRing.visible = false;
          rv.warn.visible = true;
          tA.fromArray(rock.mp);
          rv.warn.position.copy(tA).multiplyScalar(W.radius + heightXYZ(W, tA.x, tA.y, tA.z));
          rv.warn.quaternion.setFromUnitVectors(Y_AXIS, tA);
          const urgency = 1 - Math.max(0, rock.timer) / C.METEOR_DELAY;
          const pulse = 0.5 + 0.5 * Math.sin(clock * (6 + 10 * urgency));
          rv.wring.scale.setScalar(0.9 + 0.15 * pulse);
          rv.wring.material.opacity = 0.5 + 0.5 * pulse;
          rv.wring2.scale.setScalar(0.9 + 2.2 * (1 - urgency));
        } else {
          // Held (shown by the ammo rings), lost, split, or an unused slot.
          tM.makeScale(0, 0, 0);
          placeSlot(k, MESHES_OF[0]);
          rockShadowInst.setMatrixAt(k, tM);
          if (rv.mineRing) rv.mineRing.visible = false;
          rv.warn.visible = false;
        }
      }
    }
    for (let k = count; k < rockViews.length; k++) { rockViews[k].trail.visible = false; rockViews[k].warn.visible = false; if (rockViews[k].mineRing) rockViews[k].mineRing.visible = false; }
    rockInst.count = count;
    rockShadowInst.count = count;
    rockInst.instanceMatrix.needsUpdate = true;
    rockShadowInst.instanceMatrix.needsUpdate = true;
    for (const m of KIND_MESHES) { m.count = count; m.instanceMatrix.needsUpdate = true; }
    if (colorsDirty) {
      rockInst.instanceColor.needsUpdate = true;
      for (const m of KIND_MESHES) if (m.instanceColor) m.instanceColor.needsUpdate = true;
      colorsDirty = false;
    }
  }

  // The aim shown with a dotted path: { u, dir, speed } or null; recomputed only when it changes.
  const lastAim = { speed: -1, dx: 0, dy: 0, dz: 0, ux: 0, uy: 0, uz: 0, t: 0, outcome: 'land', count: 0, kind: 0, alt: 0 };
  /** The splitter's two side parts after its split (from fanRes), turned by the fan angle about the local up. */
  function updateFan(sp, time) {
    for (let j = 0; j < 2; j++) {
      const line = fanLines[j];
      if (!sp || fanRes.at < 0) { line.visible = false; continue; }
      const a = (j === 0 ? -1 : 1) * sp.fan, c = Math.cos(a), sn = Math.sin(a);
      const P = fanRes.p, V = fanRes.v;
      const r = Math.hypot(P[0], P[1], P[2]) || 1;
      const ux = P[0] / r, uy = P[1] / r, uz = P[2] / r;
      const cx = uy * V[2] - uz * V[1], cy = uz * V[0] - ux * V[2], cz = ux * V[1] - uy * V[0];
      const dd = ux * V[0] + uy * V[1] + uz * V[2];
      fanV[0] = V[0] * c + cx * sn + ux * dd * (1 - c);
      fanV[1] = V[1] * c + cy * sn + uy * dd * (1 - c);
      fanV[2] = V[2] * c + cz * sn + uz * dd * (1 - c);
      fanP[0] = P[0]; fanP[1] = P[1]; fanP[2] = P[2];
      const res = predictPath(W, fanP, fanV, { duration: C.PREDICT_TIME - fanRes.at, sampleEvery: VIEW.PATH_EVERY, out: fanPos[j], t0: time + fanRes.at });
      line.geometry.setDrawRange(0, res.count);
      line.geometry.attributes.position.needsUpdate = true;
      line.visible = true;
    }
  }

  /** The dotted predicted path and landing marker for an aim (yours, or a watched bot's). */
  function updateAimPath(aim, clock, time) {
    if (!aim) {
      pathLine.visible = false; pathDots.visible = false;
      landRing.visible = false; landRing2.visible = false; landFill.visible = false;
      fanLines[0].visible = false; fanLines[1].visible = false; mineReach.visible = false;
      lastAim.speed = -1;   // force a fresh prediction next time
      return;
    }
    const d = aim.dir, u = aim.u;
    const kind = aim.kind || 0, alt = aim.alt || 0;
    const same = kind === lastAim.kind && Math.abs(alt - lastAim.alt) < 1e-3 && Math.abs(aim.speed - lastAim.speed) < 1e-4 && d[0] === lastAim.dx && d[1] === lastAim.dy && d[2] === lastAim.dz &&
      Math.abs(u[0] - lastAim.ux) + Math.abs(u[1] - lastAim.uy) + Math.abs(u[2] - lastAim.uz) < 1e-5 &&
      (!W.moon || Math.abs(time - lastAim.t) < 0.05); // the moon moves: its pull changes the path
    if (!same) {
      lastAim.speed = aim.speed; lastAim.dx = d[0]; lastAim.dy = d[1]; lastAim.dz = d[2];
      lastAim.ux = u[0]; lastAim.uy = u[1]; lastAim.uz = u[2]; lastAim.t = time; lastAim.kind = kind; lastAim.alt = alt;
      // The rock's kind decides its speed (a heavy one leaves slower); in the air the hand is higher.
      const kd = kindOf(kind);
      const ls = launchState(W, u, d, throwSpeed(W, kind, Math.max(W.minThrow, Math.min(W.maxThrow, aim.speed))));
      if (alt > 0) { const r = Math.hypot(ls.p[0], ls.p[1], ls.p[2]); const k = (r + alt) / r; ls.p[0] *= k; ls.p[1] *= k; ls.p[2] *= k; }
      // A splitter: the state where it splits, for the fan.
      fanRes.at = -1;
      const sp = kd.split;
      if (sp) fanRes.after = sp.after;
      const onStep = sp ? fanStep : null;
      const res = predictPath(W, ls.p, ls.v, { duration: C.PREDICT_TIME, sampleEvery: VIEW.PATH_EVERY, out: pathPos, t0: time, onStep });
      updateFan(sp, time);
      if (kd.mine && res.landPoint && res.outcome === 'land' && !res.lost) {
        placeOnSurface(mineReach, res.landPoint[0], res.landPoint[1], res.landPoint[2], 0.07);
        mineReach.scale.setScalar(kd.mine.reach);
        mineReach.visible = true;
      } else mineReach.visible = false;
      lastAim.outcome = res.outcome;
      lastAim.count = res.count;
      tColor.setHex(OUTCOME_HEX[res.outcome] || 0xffffff);
      for (let j = 0; j < res.count; j++) {
        const f = 1 - 0.8 * j / Math.max(1, res.count - 1);
        pathCol[j * 3] = tColor.r * f; pathCol[j * 3 + 1] = tColor.g * f; pathCol[j * 3 + 2] = tColor.b * f;
      }
      pathGeo.setDrawRange(0, res.count);
      pathGeo.attributes.position.needsUpdate = true;
      pathGeo.attributes.color.needsUpdate = true;
      // Dots: one every PATH_DOT_EVERY seconds, fading toward the end of the 12 s.
      let nd = 0;
      tQ.identity();
      for (let j = DOT_STRIDE; j < res.count && nd < DOT_MAX; j += DOT_STRIDE) {
        const f = 1 - 0.65 * j / Math.max(1, res.count - 1);
        tA.set(pathPos[j * 3], pathPos[j * 3 + 1], pathPos[j * 3 + 2]);
        tS.setScalar(VIEW.PATH_DOT_SIZE * (0.75 + 0.25 * f));
        tM.compose(tA, tQ, tS);
        pathDots.setMatrixAt(nd, tM);
        dotColor.setRGB(tColor.r * f, tColor.g * f, tColor.b * f);
        pathDots.setColorAt(nd, dotColor);
        nd++;
      }
      pathDots.count = nd;
      pathDots.instanceMatrix.needsUpdate = true;
      if (pathDots.instanceColor) pathDots.instanceColor.needsUpdate = true;
      const lc = OUTCOME_HEX[res.outcome] || 0xffffff;
      landRing.material.color.setHex(lc); landRing2.material.color.setHex(lc); landFill.material.color.setHex(lc);
      if (res.landPoint) {
        placeOnSurface(landRing, res.landPoint[0], res.landPoint[1], res.landPoint[2], 0.09);
        placeOnSurface(landFill, res.landPoint[0], res.landPoint[1], res.landPoint[2], 0.08);
        placeOnSurface(landRing2, res.landPoint[0], res.landPoint[1], res.landPoint[2], 0.08);
        landRing.visible = true; landRing2.visible = true; landFill.visible = true;
      } else { landRing.visible = false; landRing2.visible = false; landFill.visible = false; }
    }
    pathLine.visible = true;
    pathDots.visible = true;
    landRing.scale.setScalar(0.7);
    landFill.scale.setScalar(0.7);
    const ph = (clock * 1.5) % 1;
    landRing2.scale.setScalar(0.7 + 0.8 * ph);
    landRing2.material.opacity = 0.6 * (1 - ph);
  }

  /** Effect rings age and fade; the walk marker follows your walk target. */
  function updateFx(dt, me, showMarker) {
    for (const f of fx) {
      if (!f.mesh.visible) continue;
      f.age += dt;
      const k = f.age / f.life;
      if (k >= 1) { f.mesh.visible = false; continue; }
      f.mesh.scale.setScalar(f.size * (0.4 + 1.2 * k));
      f.mesh.material.opacity = 0.9 * (1 - k);
    }
    if (showMarker && me && me.alive && me.target) {
      placeOnSurface(walkMarker, me.target[0], me.target[1], me.target[2], 0.08);
      walkMarker.visible = true;
    } else walkMarker.visible = false;
  }

  /** The dig-out ring: shown while the followed player stands at a half-buried rock (timed here). */
  function updateDig(view, pl, dt) {
    let found = -1;
    if (pl && pl.alive && pl.carried < C.MAX_CARRY && view.phase === 'play') {
      const fr = W.radius + heightXYZ(W, pl.u[0], pl.u[1], pl.u[2]);
      const fx0 = pl.u[0] * fr, fy0 = pl.u[1] * fr, fz0 = pl.u[2] * fr;
      for (let k = 0; k < view.rocks.length && found < 0; k++) {
        const r = view.rocks[k];
        if (r.mode !== 'ground') continue;
        const dx = r.p[0] - fx0, dy = r.p[1] - fy0, dz = r.p[2] - fz0;
        if (dx * dx + dy * dy + dz * dz > C.PICKUP_RADIUS * C.PICKUP_RADIUS) continue;
        const l = Math.sqrt(r.p[0] * r.p[0] + r.p[1] * r.p[1] + r.p[2] * r.p[2]) || 1;
        if (zoneXYZ(W, r.p[0] / l, r.p[1] / l, r.p[2] / l) === ZONE.DUST) found = k;
      }
    }
    if (found < 0) { dig.rock = -1; dig.t = 0; digRing.visible = false; digTrack.visible = false; return; }
    if (dig.rock !== found) { dig.rock = found; dig.t = 0; }
    dig.t += dt;
    const p = view.rocks[found].p;
    placeOnSurface(digRing, p[0], p[1], p[2], 0.1);
    placeOnSurface(digTrack, p[0], p[1], p[2], 0.09);
    const segs = Math.max(1, Math.ceil(VIEW.DIG_SEGMENTS * Math.min(1, dig.t / C.DIG_TIME)));
    digRing.geometry.setDrawRange(0, segs * 6);
    digRing.visible = true; digTrack.visible = true;
  }

  // ---- Screen geometry (input uses these) -------------------------------------------------------
  const projOut = { x: 0, y: 0 };
  /** Projects a world point to CSS pixels (into out {x, y}). */
  function toScreen(v, out) {
    tE.copy(v).project(camera);
    out.x = (tE.x + 1) * 0.5 * viewW;
    out.y = (1 - tE.y) * 0.5 * viewH;
    return out;
  }

  /**
   * Slingshot mapping: the throw goes opposite to the drag. Finds the tangent-plane direction at
   * the player's hand whose on-screen image points the way the (reversed) drag points, by
   * inverting the 2x2 map from the tangent basis (forward f, right r) to screen pixels.
   * Writes a unit vector into `out`.
   */
  function dragToDir(u, dx, dy, out) {
    tA.fromArray(u);                                          // up
    tB.copy(cam.fwd).addScaledVector(tA, -cam.fwd.dot(tA)).normalize(); // forward (tangent)
    tC.crossVectors(tB, tA).normalize();                      // right
    const hr = W.radius + heightXYZ(W, tA.x, tA.y, tA.z) + C.HAND_HEIGHT;
    tD.copy(tA).multiplyScalar(hr);                           // hand
    toScreen(tD, projOut); const hx = projOut.x, hy = projOut.y;
    tD.addScaledVector(tB, 1); toScreen(tD, projOut); const fx_ = projOut.x - hx, fy_ = projOut.y - hy;
    tD.copy(tA).multiplyScalar(hr).addScaledVector(tC, 1); toScreen(tD, projOut); const rx = projOut.x - hx, ry = projOut.y - hy;
    const det = fx_ * ry - fy_ * rx;
    let a, b;
    if (Math.abs(det) < 1e-6) { a = -dy; b = dx; }           // degenerate view: fall back
    else {
      const sx = -dx, sy = -dy;                               // throw = opposite of drag
      a = (sx * ry - sy * rx) / det;
      b = (fx_ * sy - fy_ * sx) / det;
    }
    tD.copy(tB).multiplyScalar(a).addScaledVector(tC, b).normalize();
    out[0] = tD.x; out[1] = tD.y; out[2] = tD.z;
    return out;
  }

  const raycaster = new THREE.Raycaster();
  const planetSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), C.R);
  const ndc = new THREE.Vector2();
  /** The ground point under screen pixel (x, y), as a unit vector in `out`; false if the sky. */
  function pickSurface(x, y, out) {
    ndc.set(x / viewW * 2 - 1, -(y / viewH) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    // The terrain itself (a tap is rare, so the cost of testing its triangles does not matter).
    const hits = ws ? raycaster.intersectObjects(ws.pick, false) : [];
    if (hits.length) tA.copy(hits[0].point);
    else if (!raycaster.ray.intersectSphere(planetSphere, tA)) return false;
    tA.normalize();
    out[0] = tA.x; out[1] = tA.y; out[2] = tA.z;
    return true;
  }

  // ---- Size and quality ---------------------------------------------------------------------------
  /** Matches the drawing buffer and camera framing to the canvas size. */
  function resize() {
    viewW = canvas.clientWidth || window.innerWidth || 1;
    viewH = canvas.clientHeight || window.innerHeight || 1;
    renderer.setPixelRatio(renderDpr);
    renderer.setSize(viewW, viewH, false);
    // Framing: desktop values on tall screens, a closer camera on short ones.
    const k = Math.max(0, Math.min(1, (VIEW.TALL_H - viewH) / (VIEW.TALL_H - VIEW.SHORT_H)));
    const sh = VIEW.CAM_SHORT;
    frame3.height = VIEW.CAM_HEIGHT + (sh.height - VIEW.CAM_HEIGHT) * k;
    frame3.back = VIEW.CAM_BACK + (sh.back - VIEW.CAM_BACK) * k;
    frame3.ahead = VIEW.CAM_LOOK_AHEAD + (sh.ahead - VIEW.CAM_LOOK_AHEAD) * k;
    frame3.up = VIEW.CAM_LOOK_UP + (sh.up - VIEW.CAM_LOOK_UP) * k;
    camera.fov = VIEW.FOV + (sh.fov - VIEW.FOV) * k;
    camera.aspect = viewW / viewH;
    camera.updateProjectionMatrix();
  }

  // Adaptive render scale: if frames are slow on average, render fewer pixels; if they are fast
  // again, step back up (never above the device ratio, max 2).
  const DPR_STEPS = [1, 1.25, 1.5, 2];   // never below 1: blur costs more than it saves
  let qualityTimer = 0, frameMsAvg = 16;
  function adaptQuality(dtMs) {
    frameMsAvg = frameMsAvg * 0.95 + Math.min(200, dtMs) * 0.05;
    qualityTimer += dtMs / 1000;
    if (qualityTimer < VIEW.QUALITY_CHECK_EVERY) return;
    qualityTimer = 0;
    let i = DPR_STEPS.indexOf(renderDpr);
    if (i < 0) i = DPR_STEPS.length - 1;
    let next = renderDpr;
    if (frameMsAvg > VIEW.SLOW_FRAME_MS && i > 0) next = DPR_STEPS[i - 1];
    else if (frameMsAvg < VIEW.FAST_FRAME_MS && i < DPR_STEPS.length - 1 && DPR_STEPS[i + 1] <= DEVICE_DPR) next = DPR_STEPS[i + 1];
    if (next !== renderDpr) {
      renderDpr = next;
      renderer.setPixelRatio(renderDpr);
      renderer.setSize(viewW, viewH, false);
    }
  }

  const timing = { update: 0, gl: 0 };
  /** The view's skip count last drawn (0.0.11). */
  let lastJumps = 0;
  const api = {
    camera,
    cam,
    VIEW,
    get renderScale() { return renderDpr; },
    get drawCalls() { return renderer.info.render.calls; },
    get width() { return viewW; },
    get height() { return viewH; },
    /** The outcome of the aim path last drawn ('land' | 'orbit' | 'escape'). */
    get aimOutcome() { return lastAim.outcome; },
    /** The aim path last drawn, for the radar: Float32Array of xyz and its point count. */
    path: { pos: pathPos, get count() { return pathLine.visible ? lastAim.count : 0; } },
    /** A rock slot's trail history, for the radar. */
    trail: (k) => rockViews[k],
    resize,
    adaptQuality,
    dragToDir,
    pickSurface,
    toScreen,
    spawnFx,
    recolorPlayers,
    /** The world being drawn (null before the first frame), and its triangle count. */
    get world() { return W; },
    get triangles() { return ws ? ws.triangles : 0; },
    /**
     * For checks: where a player's feet and head, and the horizon straight ahead of the camera, are
     * on the screen now (CSS px from the top), and the screen's height.
     */
    measure(view, seat) {
      const pl = view.players[seat];
      if (!pl || !W) return null;
      const o = { x: 0, y: 0 };
      tA.fromArray(pl.u);
      const g = W.radius + heightXYZ(W, tA.x, tA.y, tA.z);
      const feet = toScreen(tB.copy(tA).multiplyScalar(g), o).y;
      const head = toScreen(tB.copy(tA).multiplyScalar(g + C.PLAYER_HEIGHT), o).y;
      let horizon = null;
      for (let a = 0.02; a < Math.PI / 2; a += 0.005) {
        tC.copy(tA).multiplyScalar(Math.cos(a)).addScaledVector(cam.fwd, Math.sin(a)).normalize().multiplyScalar(W.radius);
        tD.copy(tC).sub(camera.position);
        if (tD.dot(tC) >= 0) break; // past the edge of the world as seen from the camera
        horizon = toScreen(tC, o).y;
      }
      return { feet, head, size: feet - head, horizon, height: viewH, width: viewW };
    },
    /**
     * Starts following another player: the camera starts from their facing; `swing`: it swings over
     * to him from where it is instead (back to you after waiting to return, 0.0.09).
     */
    follow(seat, swing = false) { if (seat !== cam.seat) { cam.seat = seat; if (!swing) cam.init = false; } },
    /** The camera starts afresh at the player it follows on the next frame (a replay's new clip, 0.1.00). */
    resetCamera() { cam.init = false; },
    /** A ring shot's flourish round the world, in the plane through its centre and the points a and b (0.0.09). */
    ringFlourish,
    /** Where a world point is on the screen (CSS px) now, into out {x, y}; z > 1 behind the camera. */
    project(p, out) { tE.set(p[0], p[1], p[2]).project(camera); out.x = (tE.x + 1) * 0.5 * viewW; out.y = (1 - tE.y) * 0.5 * viewH; out.z = tE.z; return out; },
    /**
     * Draws one frame. opts: { dt, clock, followSeat, turn, aim: {u, dir, speed} | null,
     * mySeat, showMarker, frozen, shake (0..1, 0.0.09), coachRing (0.0.09) }
     */
    draw(view, opts) {
      const t0 = performance.now();
      setWorld(view);
      const time = view.time != null ? view.time : view.t;
      if (ws.moon) {
        moonAt(W, time, moonP);
        ws.moon.position.set(moonP[0], moonP[1], moonP[2]);
        ws.moon.rotation.y = time * 0.2;
      }
      if (ws.mats.lava) ws.mats.lava.color.setScalar(0.88 + 0.12 * Math.sin(opts.clock * 1.7));
      const pl = view.players[opts.followSeat] || view.players[0];
      if (pl) updateCamera(pl, opts.dt, opts.turn, opts.autoTurn !== false, opts.face || null, !!opts.faceSnap);
      shakeCamera(opts.shake, opts.clock);
      updateFlourish(opts.dt);
      updateCoachRing(opts.coachRing ? pl : null, opts.clock);
      updatePlayers(view, opts.clock, opts);
      // After a skip (0.0.11) the match's time jumped: the rocks' trails belong to before it.
      if (view.jumps !== undefined && view.jumps !== lastJumps) {
        lastJumps = view.jumps;
        for (const rv of rockViews) { rv.count = 0; rv.head = 0; rv.trail.geometry.setDrawRange(0, 0); }
      }
      updateRocks(view, opts.frozen ? 0 : opts.dt, opts.clock);
      updateAimPath(opts.aim, opts.clock, time);
      updateJump(opts.jump, opts.mySeat >= 0 ? SEAT_HEX[opts.mySeat] : 0xffffff, opts.clock);
      updateDig(view, view.players[opts.followSeat], opts.frozen ? 0 : opts.dt);
      updateFx(opts.dt, view.players[opts.mySeat], opts.showMarker);
      if (opts.mySeat >= 0 && walkMarker.material.color.getHex() !== SEAT_HEX[opts.mySeat]) walkMarker.material.color.setHex(SEAT_HEX[opts.mySeat]);
      const t1 = performance.now();
      renderer.render(scene, camera);
      timing.update = t1 - t0;
      timing.gl = performance.now() - t1;
    },
    /** The last frame's cost (ms): updating the scene from the view, and three.js drawing it. */
    timing,
  };
  return api;
}
