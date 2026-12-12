/*
 * Moonshot toy: rendering, input, HUD, radar and bot glue.
 * The physics lives in sim.js (window.MoonshotSim); this file never changes
 * the rules, it only turns pointer/keyboard input into plain sim inputs and
 * draws the state.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Debug hooks and error capture
  // ---------------------------------------------------------------------------
  const errors = [];
  function pushError(msg) {
    if (errors.length < 50) errors.push(String(msg).slice(0, 500));
  }
  window.addEventListener('error', function (e) { pushError(e.message || 'error'); });
  window.addEventListener('unhandledrejection', function (e) {
    pushError('promise: ' + (e.reason && e.reason.message ? e.reason.message : e.reason));
  });

  let state = null;
  const toy = {
    fps: 0,
    errors: errors,
    get state() { return state; },
  };
  window.__toy = toy;

  if (!window.THREE || !window.MoonshotSim) {
    pushError('missing THREE or MoonshotSim');
    return;
  }
  const S = window.MoonshotSim;
  const C = S.C;

  // ---------------------------------------------------------------------------
  // View tuning (rendering and input only; physics tuning is in sim.js)
  // ---------------------------------------------------------------------------
  const VIEW = {
    FOV: 55,
    CAM_HEIGHT: 11,           // camera height above the surface under it... (units)
    CAM_BACK: 10,             // ...and how far behind the player
    CAM_LOOK_AHEAD: 4.5,      // look-at point ahead of the player on the surface
    CAM_LOOK_UP: 0.8,         // look-at point height
    CAM_FOLLOW: 6,            // 1/s smoothing of the camera "up"
    CAM_AUTO_TURN: 0.9,       // rad/s max auto-turn toward walking direction
    CAM_KEY_TURN: 1.6,        // rad/s manual turn (Q/E, buttons)
    TAP_SLOP: 8,              // px: more movement than this makes a drag
    DRAG_CANCEL: 26,          // px: shorter drags cancel the throw
    DRAG_FULL_FRAC: 0.5,      // drag length for full power, as a fraction of min(w, h)
    DRAG_FULL_MIN: 130,
    DRAG_FULL_MAX: 340,
    TRAIL_POINTS: 90,         // samples per rock trail
    TRAIL_SAMPLE: 1 / 30,     // s between trail samples (90 x 1/30 = 3 s)
    TRAIL_BRIGHT: 0.55,
    PATH_EVERY: 2,            // predicted path: store every 2nd sim step
    MAX_FRAME_DT: 0.1,        // clamp for tab switches
    MAX_STEPS_PER_FRAME: 16,
    THREAT_HORIZON: 3,        // radar warning look-ahead (s)
    THREAT_RADIUS: 1.0,
    THREAT_EVERY: 0.1,
    DEMO_RESTART: 4,          // s after a demo round ends
    PATH_DOT_EVERY: 0.1,      // s of flight between predicted-path dots
    PATH_DOT_SIZE: 0.11,      // dot radius (units)
    // Power curve: share of the usable drag given to each speed band.
    // 2.5-6.5 u/s gets 30%, the interesting 6.5-8.5 band 40%, 8.5-12 the last 30%.
    POWER_KNOTS: [[0, 2.5], [0.3, 6.5], [0.7, 8.5], [1, 12]],
    DETENT_PX: 7,             // half-width (px of drag) of the sticky zone at ring speed
    // Wide, short screens (phone landscape) get a closer camera.
    SHORT_H: 480,             // CSS px height at or below which the short framing applies fully
    TALL_H: 700,              // ...and at or above which the desktop framing applies
    CAM_SHORT: { height: 7.2, back: 7.6, ahead: 4.2, up: 1.1, fov: 50 },
    QUALITY_CHECK_EVERY: 2,   // s between render-scale adjustments
    SLOW_FRAME_MS: 26,        // average frame time above which render scale drops
    FAST_FRAME_MS: 15,        // ...and below which it may rise again
    RAF_STALL_MS: 100,        // fallback timer acts only if no animation frame for this long
    RADAR_EVERY: 1 / 30,      // s between radar redraws
    BOT_PLANS_PER_FRAME: 1,   // bot throw searches spread across frames
  };

  const SEAT_HEX = [0xFF5A5F, 0x2EC4B6, 0xFFBF3C, 0x7B6CF6];
  const SEAT_CSS = ['#FF5A5F', '#2EC4B6', '#FFBF3C', '#7B6CF6'];
  const OUTCOME_HEX = { land: 0xFFBF3C, orbit: 0xFF5A5F, escape: 0x8A93A8 };
  const OUTCOME_CSS = { land: '#FFBF3C', orbit: '#FF5A5F', escape: '#8A93A8' };
  const METEOR_HEX = 0xFF7A3C;

  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';
  const seedParam = parseInt(params.get('seed'), 10);
  let seed = Number.isFinite(seedParam) ? (seedParam >>> 0) : (DEMO ? 7 : (Date.now() % 1000000));
  const HUMAN = 0;            // your seat (coral)

  // ---------------------------------------------------------------------------
  // Renderer, scene, camera
  // ---------------------------------------------------------------------------
  const canvas = document.getElementById('view');
  // Software renderers (SwiftShader, llvmpipe) are fill-rate bound: no MSAA, lower resolution.
  const SOFTWARE_GL = (function () {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      if (gl && gl.getExtension('WEBGL_lose_context')) gl.getExtension('WEBGL_lose_context').loseContext();
      return /swiftshader|llvmpipe|software|basic render/i.test(name);
    } catch (e) { return false; }
  })();
  const DEVICE_DPR = Math.min(2, window.devicePixelRatio || 1);
  let renderer;
  try {
    // MSAA only where it is cheap and visible: hardware GL at a low pixel ratio.
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !SOFTWARE_GL && DEVICE_DPR < 1.5, powerPreference: 'high-performance' });
  } catch (e) {
    pushError('WebGL unavailable: ' + e.message);
    return;
  }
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
  const tD = new THREE.Vector3(), tE = new THREE.Vector3();
  const tM = new THREE.Matrix4();
  const tQ = new THREE.Quaternion();
  const Z_AXIS = new THREE.Vector3(0, 0, 1);
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const tColor = new THREE.Color();

  // ---------------------------------------------------------------------------
  // Planet, grid, atmosphere, stars
  // ---------------------------------------------------------------------------
  // Terrain depth below R (visual only; the sim's surface is the sphere r = R).
  function terrainDepth(x, y, z) {
    const a = Math.sin(x * 3.1 + 1.3) * Math.sin(y * 2.7 + 0.4) * Math.sin(z * 3.3 + 2.1);
    const b = Math.sin(x * 7.3 + y * 2.1 + 0.7) * Math.sin(z * 6.1 - y * 3.3 + 1.9);
    return 0.03 + 0.02 * a + 0.01 * b;
  }
  // Fixed crater centres for slightly darker patches.
  const CRATERS = [[0.3, 0.8, 0.5], [-0.7, 0.2, 0.6], [0.5, -0.6, -0.6], [-0.2, -0.9, 0.3],
    [0.9, 0.1, -0.4], [-0.5, 0.5, -0.7], [0.1, 0.3, -0.95]].map(function (c) { return new THREE.Vector3().fromArray(c).normalize(); });

  function buildPlanet() {
    const geo = new THREE.IcosahedronGeometry(C.R, 7);
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).normalize();
      v.multiplyScalar(C.R - terrainDepth(v.x, v.y, v.z));
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    // Per-face colour: slate base with small facet variation and darker craters.
    const colors = new Float32Array(pos.count * 3);
    const base = new THREE.Color(0x2B3550);
    const c = new THREE.Color();
    const cen = new THREE.Vector3();
    for (let f = 0; f < pos.count; f += 3) {
      cen.set(0, 0, 0);
      for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, f + k); cen.add(v); }
      cen.normalize();
      const n = Math.sin(cen.x * 41.3 + cen.y * 17.1) * Math.sin(cen.z * 29.7 - cen.x * 11.3);
      let shade = 0.92 + 0.12 * n;
      for (let k = 0; k < CRATERS.length; k++) {
        const d = cen.dot(CRATERS[k]);
        if (d > 0.985) shade *= 0.78;
        else if (d > 0.975) shade *= 1.12; // crater rim
      }
      c.copy(base).multiplyScalar(shade);
      for (let k = 0; k < 3; k++) { colors[(f + k) * 3] = c.r; colors[(f + k) * 3 + 1] = c.g; colors[(f + k) * 3 + 2] = c.b; }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });   // face normals give the facets
    return new THREE.Mesh(geo, mat);
  }
  scene.add(buildPlanet());

  // Faint latitude/longitude guide lines (instrument look).
  (function buildGrid() {
    const pts = [];
    const r = C.R + 0.03;
    const seg = 96;
    for (let lat = -60; lat <= 60; lat += 30) {
      const phi = lat * Math.PI / 180;
      for (let i = 0; i < seg; i++) {
        const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        pts.push(r * Math.cos(phi) * Math.cos(a0), r * Math.sin(phi), r * Math.cos(phi) * Math.sin(a0));
        pts.push(r * Math.cos(phi) * Math.cos(a1), r * Math.sin(phi), r * Math.cos(phi) * Math.sin(a1));
      }
    }
    for (let lon = 0; lon < 180; lon += 30) {
      const th = lon * Math.PI / 180;
      for (let i = 0; i < seg; i++) {
        const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        pts.push(r * Math.cos(a0) * Math.cos(th), r * Math.sin(a0), r * Math.cos(a0) * Math.sin(th));
        pts.push(r * Math.cos(a1) * Math.cos(th), r * Math.sin(a1), r * Math.cos(a1) * Math.sin(th));
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9AA6C0, transparent: true, opacity: 0.07, depthWrite: false })));
  })();

  // Thin atmosphere rim: fresnel glow on a slightly larger sphere.
  (function buildAtmosphere() {
    const mat = new THREE.ShaderMaterial({
      uniforms: { color: { value: new THREE.Color(0x4FA8FF) } },
      vertexShader: 'varying vec3 vN; varying vec3 vV;' +
        'void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal);' +
        ' vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform vec3 color; varying vec3 vN; varying vec3 vV;' +
        'void main(){ float f = 1.0 - abs(dot(vN, vV)); float a = pow(f, 4.0) * 0.85;' +
        ' gl_FragColor = vec4(color * a, a); }',
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(C.R * 1.07, 64, 48), mat));
  })();

  (function buildStars() {
    let s = 987654321;
    function r() { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }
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

  // ---------------------------------------------------------------------------
  // Shared geometries / materials
  // ---------------------------------------------------------------------------
  const discGeo = new THREE.CircleGeometry(1, 24);                 // faces +z
  const flatDiscGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2); // faces +y
  const ringGeo = new THREE.RingGeometry(0.86, 1, 48);            // faces +z
  const flatRingGeo = new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2);
  const rockGeo = new THREE.DodecahedronGeometry(C.ROCK_RADIUS, 0);

  function shadowMaterial(opacity) {
    return new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: opacity, depthWrite: false });
  }

  // ---------------------------------------------------------------------------
  // Players: a pawn (base plate + capsule), one light band, two "ammo" rings
  // that light up per carried rock, and a flat direction notch on the base.
  // No limbs, no faces.
  // ---------------------------------------------------------------------------
  const notchGeo = (function () {
    const s = new THREE.Shape();
    s.moveTo(0, 0.24); s.lineTo(0.16, 0); s.lineTo(-0.16, 0); s.closePath();
    // Shape lies in XY pointing +y; lay it flat pointing +z.
    return new THREE.ShapeGeometry(s).rotateX(Math.PI / 2);
  })();
  const pawnBaseGeo = new THREE.CylinderGeometry(0.44, 0.48, 0.12, 20);
  const pawnBodyGeo = new THREE.CapsuleGeometry(0.3, 0.68, 4, 12);   // 0.68 + 2 x 0.3 = 1.28 tall
  const bandGeo = new THREE.TorusGeometry(0.305, 0.03, 4, 20).rotateX(Math.PI / 2);
  function makePlayerView(i) {
    const color = SEAT_HEX[i];
    const g = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color: color, emissive: color, emissiveIntensity: 0.12 });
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
    const ring = new THREE.Mesh(flatRingGeo, new THREE.MeshBasicMaterial({ color: color, transparent: true, opacity: 0.65, depthWrite: false }));
    ring.scale.setScalar(0.78);
    ring.position.y = 0.05;
    g.add(ring);
    // Knocked-out marker: a flat grey X.
    const xMat = new THREE.MeshBasicMaterial({ color: 0x6B7590 });
    const xg = new THREE.Group();
    const bar1 = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.06, 0.14), xMat);
    const bar2 = bar1.clone();
    bar1.rotation.y = Math.PI / 4; bar2.rotation.y = -Math.PI / 4;
    xg.add(bar1, bar2);
    xg.position.y = 0.06;
    xg.visible = false;
    g.add(xg);
    scene.add(g);
    return { group: g, base: base, body: body, band: band, ammo: ammo, ammoOn: -1, ammoLit: light, ammoOff: ammoOff,
      marker: marker, ring: ring, out: xg, mat: mat };
  }
  const playerViews = [0, 1, 2, 3].map(makePlayerView);

  // Orient a group so its local +y is `up` and local +z is `fwd` (unit THREE vectors).
  function orient(obj, up, fwd) {
    tC.crossVectors(up, fwd).normalize();      // local +x
    tM.makeBasis(tC, up, fwd);
    obj.quaternion.setFromRotationMatrix(tM);
  }

  // ---------------------------------------------------------------------------
  // Rocks (one view per rock slot), trails, warnings
  // ---------------------------------------------------------------------------
  const trailBlend = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, vertexColors: true };
  // All rock bodies are one instanced mesh, all rock shadows another (2 draw calls).
  const MAX_ROCKS = 64;
  const rockInst = new THREE.InstancedMesh(rockGeo,
    new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x161b28 }), MAX_ROCKS);
  rockInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rockInst.frustumCulled = false;
  const rockShadowInst = new THREE.InstancedMesh(discGeo, shadowMaterial(0.42), MAX_ROCKS);
  rockShadowInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rockShadowInst.frustumCulled = false;
  rockInst.setColorAt(0, new THREE.Color(0xffffff));   // creates the instanceColor buffer
  scene.add(rockInst, rockShadowInst);
  const tS = new THREE.Vector3(), tEuler = new THREE.Euler();
  const GROUND_ROCK = new THREE.Color(0x6C758B);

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
      trail: trail, tp: tp, tc: tc,
      hist: new Float32Array(VIEW.TRAIL_POINTS * 3), head: 0, count: 0, lastSample: -1,
      warn: warn, wring: wring, wring2: wring2, spin: 1.5 + (k % 5) * 0.6,
      rx: k * 1.7, ry: k * 0.9, rz: k * 2.3,
      sx: 0.85 + 0.3 * ((k * 37) % 10) / 10, sy: 0.8 + 0.3 * ((k * 53) % 10) / 10,
      colorKey: -2,
    };
  }
  const rockViews = [];
  function ensureRockViews(n) { while (rockViews.length < Math.min(n, MAX_ROCKS)) rockViews.push(makeRockView(rockViews.length)); }

  // Predicted path (aiming): a faint 1 px line plus a row of bright dots
  // (one every PATH_DOT_EVERY seconds) that read on both planet and sky.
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
  const pathDots = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0xffffff }), DOT_MAX);
  pathDots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pathDots.frustumCulled = false;
  pathDots.setColorAt(0, new THREE.Color(0xffffff));
  pathDots.count = 0;
  pathDots.visible = false;
  // Landing marker: bold ring, translucent fill, pulsing outer ring.
  const boldRingGeo = new THREE.RingGeometry(0.62, 1, 48);
  const landRing = new THREE.Mesh(boldRingGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 1, depthWrite: false, side: THREE.DoubleSide }));
  landRing.visible = false;
  const landFill = new THREE.Mesh(discGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
  landFill.visible = false;
  const landRing2 = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: OUTCOME_HEX.land, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }));
  landRing2.visible = false;
  scene.add(pathLine, pathDots, landFill, landRing, landRing2);

  // Walk target marker.
  const walkMarker = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: SEAT_HEX[HUMAN], transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }));
  walkMarker.scale.setScalar(0.4);
  walkMarker.visible = false;
  scene.add(walkMarker);

  // Expanding rings for hits and landings (small pool).
  const fx = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    m.visible = false;
    scene.add(m);
    fx.push({ mesh: m, age: 0, life: 0, size: 1 });
  }
  let fxNext = 0;
  function spawnFx(p, hex, size, life) {
    const f = fx[fxNext]; fxNext = (fxNext + 1) % fx.length;
    tA.fromArray(p).normalize();
    f.mesh.position.copy(tA).multiplyScalar(C.R + 0.08);
    f.mesh.quaternion.setFromUnitVectors(Z_AXIS, tA);
    f.mesh.material.color.setHex(hex);
    f.age = 0; f.life = life; f.size = size;
    f.mesh.visible = true;
  }

  // Place a +z-facing flat object on the surface at unit direction (x,y,z).
  function placeOnSurface(obj, x, y, z, lift) {
    tA.set(x, y, z).normalize();
    obj.position.copy(tA).multiplyScalar(C.R + lift);
    obj.quaternion.setFromUnitVectors(Z_AXIS, tA);
  }

  // ---------------------------------------------------------------------------
  // HUD elements
  // ---------------------------------------------------------------------------
  const $ = function (id) { return document.getElementById(id); };
  const el = {
    hud: $('hud'), players: $('players'), flyingN: $('flying-n'), timer: $('timer'), timerN: $('timer-n'),
    timerArc: $('timer-arc'), gauge: $('gauge'), gFill: $('g-fill'), gMarker: $('g-marker'), gSpeed: $('g-speed'),
    help: $('help'), end: $('end'), endTitle: $('end-title'), endSub: $('end-sub'), endHits: $('end-hits'),
    endLives: $('end-lives'), endTime: $('end-time'), watch: $('btn-watch'), status: $('status'),
    drag: $('drag'), dragLine: $('drag-line'), dragOrigin: $('drag-origin'), dragTip: $('drag-tip'),
    pauseIco: $('ico-pause'), playIco: $('ico-play'), radar: $('radar'),
  };

  // Gauge zones from the sim's own orbital numbers, laid out in drag space
  // (so the gauge shows how far your finger travels). Called on resize.
  function gaugePct(v) { return 100 * gaugeFrac(v); }
  function layoutGauge() {
    const pLand = gaugePct(S.LAND_LIMIT_SPEED), pLost = gaugePct(S.LOST_SPEED);
    $('z-drop').style.cssText = 'bottom:0;height:' + pLand + '%';
    $('z-orbit').style.cssText = 'bottom:' + pLand + '%;height:' + (pLost - pLand) + '%';
    $('z-esc').style.cssText = 'bottom:' + pLost + '%;height:' + (100 - pLost) + '%';
    $('g-circ').style.bottom = gaugePct(S.CIRCULAR_SPEED) + '%';
    const labels = document.querySelectorAll('.g-labels span');
    labels[2].style.bottom = (pLand / 2) + '%';
    labels[1].style.bottom = ((pLand + pLost) / 2) + '%';
    labels[0].style.bottom = ((pLost + 100) / 2) + '%';
  }

  const chipViews = [];
  function buildChips() {
    el.players.textContent = '';
    chipViews.length = 0;
    for (let i = 0; i < 4; i++) {
      const chip = document.createElement('div');
      chip.className = 'chip pchip' + (i === HUMAN ? ' me' : '');
      chip.style.setProperty('--c', SEAT_CSS[i]);
      const pips = document.createElement('div'); pips.className = 'pips';
      const pipEls = [];
      for (let k = 0; k < C.LIVES; k++) { const p = document.createElement('span'); p.className = 'pip on'; pips.appendChild(p); pipEls.push(p); }
      const ammo = document.createElement('div'); ammo.className = 'ammo';
      const ammoEls = [];
      for (let k = 0; k < C.MAX_CARRY; k++) { const a = document.createElement('i'); ammo.appendChild(a); ammoEls.push(a); }
      chip.appendChild(pips); chip.appendChild(ammo);
      if (i === HUMAN && !DEMO) { const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = 'YOU'; chip.appendChild(tag); }
      el.players.appendChild(chip);
      chipViews.push({ chip: chip, pips: pipEls, ammo: ammoEls, lives: -1, carried: -1, alive: null });
    }
  }
  buildChips();

  function flashChip(i) {
    const cv = chipViews[i];
    if (!cv) return;
    cv.chip.classList.remove('flash');
    void cv.chip.offsetWidth; // restart the CSS animation
    cv.chip.classList.add('flash');
  }
  // "No rock" feedback: the rock pips on that player's chip blink.
  function flashAmmo(i) {
    const cv = chipViews[i];
    if (!cv) return;
    cv.chip.classList.remove('noammo');
    void cv.chip.offsetWidth;
    cv.chip.classList.add('noammo');
  }

  // ---------------------------------------------------------------------------
  // Game session
  // ---------------------------------------------------------------------------
  let bots = [];
  const botInputs = [{}, {}, {}, {}];
  const inputs = [null, null, null, null];
  let lastSeq = 0;
  let paused = false, helpOpen = false;
  let endShown = '';           // '', 'out', 'end'
  let watching = false;
  let demoRestartAt = -1;
  let threats = [];
  let threatTimer = 0;
  let hurtUntil = 0;
  let clock = 0;               // wall-clock seconds since load (for animation)

  const humanCmd = { target: undefined, walk: undefined, aiming: false, face: undefined, throwDir: undefined, throwSpeed: undefined };
  const kbWalk = [0, 0, 0];

  const cam = { up: new THREE.Vector3(0, 1, 0), fwd: new THREE.Vector3(0, 0, 1), turn: 0, init: false };

  function newRound() {
    state = S.createState({ seed: seed });
    bots = [];
    for (let i = 0; i < state.players.length; i++) {
      bots.push(i === HUMAN && !DEMO ? null : S.createBot(i, seed));
    }
    ensureRockViews(state.rocks.length);
    for (const rv of rockViews) { rv.count = 0; rv.head = 0; rv.lastSample = -1; rv.trail.geometry.setDrawRange(0, 0); }
    lastSeq = 0;
    endShown = '';
    watching = false;
    demoRestartAt = -1;
    threats = [];
    hurtUntil = 0;
    cancelAim();
    humanCmd.target = undefined; humanCmd.throwDir = undefined; humanCmd.throwSpeed = undefined;
    walkMarker.visible = false;
    el.end.classList.add('hidden');
    for (const cv of chipViews) { cv.lives = -1; cv.carried = -1; cv.alive = null; }
    cam.init = false;
    toy.seed = seed;
  }

  function restart() {
    seed = (seed + 1) >>> 0;
    newRound();
    setPaused(false);
  }

  // The seat the camera follows: you, or a living player while you watch.
  function viewSeat() {
    const me = state.players[HUMAN];
    if (me.alive || !watching) return HUMAN;
    for (const p of state.players) if (p.alive) return p.seat;
    return HUMAN;
  }

  // ---------------------------------------------------------------------------
  // Input: pointer (mouse + touch in one path), keyboard, buttons
  // ---------------------------------------------------------------------------
  const ptr = { id: null, x0: 0, y0: 0, x: 0, y: 0, dragging: false, cancelled: false };
  const aim = { active: false, dir: [0, 0, 1], speed: 0, len: 0, valid: false, detent: false };
  // Current camera framing (set by onResize from VIEW and the screen shape).
  const frame3 = { height: VIEW.CAM_HEIGHT, back: VIEW.CAM_BACK, ahead: VIEW.CAM_LOOK_AHEAD, up: VIEW.CAM_LOOK_UP };
  let viewW = 1, viewH = 1;

  function canAct() {
    if (DEMO || paused || helpOpen || !state || state.over) return false;
    return state.players[HUMAN].alive;
  }

  /*
   * Pointer handling. A press starts on the canvas (HUD buttons sit above it
   * and keep their own events). Move/up/cancel are listened for on the window,
   * so they are never lost if capture fails or the pointer crosses the HUD.
   * Tap versus drag is decided from the total distance travelled, both on
   * move and again on release, so a release that arrives without any move
   * event in between (busy frame, coalesced input) is still a drag.
   */
  function onPointerDown(e) {
    if (ptr.id !== null) {
      // A second finger is ignored; the same pointer pressing again means its
      // release was lost (window blur, etc.): start over instead of sticking.
      if (e.pointerId !== ptr.id && e.pointerType !== 'mouse') return;
      cancelAim();
    }
    ptr.id = e.pointerId;
    ptr.x0 = ptr.x = e.clientX; ptr.y0 = ptr.y = e.clientY;
    ptr.dragging = false; ptr.cancelled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* window listeners cover it */ }
    e.preventDefault();
  }
  function trackDrag(x, y) {
    ptr.x = x; ptr.y = y;
    if (!ptr.dragging && Math.hypot(ptr.x - ptr.x0, ptr.y - ptr.y0) > VIEW.TAP_SLOP) {
      ptr.dragging = true;
      startAim();
    }
  }
  function onPointerMove(e) {
    if (e.pointerId !== ptr.id) return;
    trackDrag(e.clientX, e.clientY);
    if (e.cancelable) e.preventDefault();
  }
  function onPointerUp(e) {
    if (e.pointerId !== ptr.id) return;
    trackDrag(e.clientX, e.clientY);   // decides drag vs tap from the release point too
    if (!ptr.dragging) tapWalk(ptr.x, ptr.y);
    else if (aim.active && !ptr.cancelled) releaseThrow();
    aim.active = false; aim.valid = false;
    endPointer(e);
  }
  function onPointerCancel(e) {
    if (e.pointerId !== ptr.id) return;
    cancelAim();
    endPointer(e);
  }
  function endPointer(e) {
    try { if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    ptr.id = null; ptr.dragging = false; ptr.cancelled = false;
  }
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  // Block pinch/scroll gestures that some browsers still start on the page.
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
  document.addEventListener('touchmove', function (e) { if (e.target === canvas) e.preventDefault(); }, { passive: false });

  function startAim() {
    if (!canAct()) return;
    if (state.players[HUMAN].carried <= 0) {
      // No rock: say why by flashing your rock pips (and nudging the gauge).
      flashAmmo(HUMAN);
      el.gauge.classList.remove('empty'); void el.gauge.offsetWidth; el.gauge.classList.add('empty');
      return;
    }
    aim.active = true;
    humanCmd.target = null;   // aiming stops any walk (applied at the next step)
    walkMarker.visible = false;
  }
  function cancelAim() {
    aim.active = false;
    aim.valid = false;
    if (ptr.id !== null) ptr.cancelled = true;
  }
  // The throw stays queued until the sim accepts it (it can be refused for one
  // step by the short throw cooldown), so a release is never silently lost.
  let throwQueuedAt = -1;
  function releaseThrow() {
    computeAim();
    if (aim.valid && canAct() && state.players[HUMAN].carried > 0) {
      humanCmd.throwDir = aim.dir.slice();
      humanCmd.throwSpeed = aim.speed;
      humanCmd.target = null;
      throwQueuedAt = state.t;
    }
  }

  // Screen projection of a world point into CSS pixels (writes into out {x,y}).
  const projOut = { x: 0, y: 0 };
  function toScreen(v, out) {
    tE.copy(v).project(camera);
    out.x = (tE.x + 1) * 0.5 * viewW;
    out.y = (1 - tE.y) * 0.5 * viewH;
    return out;
  }

  /*
   * Slingshot mapping: the throw goes opposite to the drag. We find the
   * tangent-plane direction at the player's hand whose on-screen image points
   * the way the (reversed) drag points, by inverting the 2x2 map from the
   * tangent basis (forward f, right r) to screen pixels.
   */
  function computeAim() {
    const pl = state.players[HUMAN];
    const dx = ptr.x - ptr.x0, dy = ptr.y - ptr.y0;
    aim.len = Math.hypot(dx, dy);
    aim.speed = speedFromDrag(aim.len);
    aim.valid = aim.len >= VIEW.DRAG_CANCEL;
    if (!aim.valid) return;
    tA.fromArray(pl.u);                                       // up
    tB.copy(cam.fwd).addScaledVector(tA, -cam.fwd.dot(tA)).normalize(); // forward (tangent)
    tC.crossVectors(tB, tA).normalize();                      // right
    tD.copy(tA).multiplyScalar(S.R0);                         // hand
    toScreen(tD, projOut); const hx = projOut.x, hy = projOut.y;
    tD.addScaledVector(tB, 1); toScreen(tD, projOut); const fx_ = projOut.x - hx, fy_ = projOut.y - hy;
    tD.copy(tA).multiplyScalar(S.R0).addScaledVector(tC, 1); toScreen(tD, projOut); const rx = projOut.x - hx, ry = projOut.y - hy;
    const det = fx_ * ry - fy_ * rx;
    let a, b;
    if (Math.abs(det) < 1e-6) { a = -dy; b = dx; }           // degenerate view: fall back
    else {
      const sx = -dx, sy = -dy;                               // throw = opposite of drag
      a = (sx * ry - sy * rx) / det;
      b = (fx_ * sy - fy_ * sx) / det;
    }
    tD.copy(tB).multiplyScalar(a).addScaledVector(tC, b).normalize();
    aim.dir[0] = tD.x; aim.dir[1] = tD.y; aim.dir[2] = tD.z;
  }

  /*
   * Power curve. The usable drag (beyond the cancel length, up to "full") maps
   * to speed through piecewise-linear knots that give the 6.5-8.5 u/s band
   * about 40% of the length. A flat detent of +-DETENT_PX sits at the ring
   * (circular) speed so a deliberate ring shot is easy to hold with a thumb.
   */
  const KN = VIEW.POWER_KNOTS;
  function speedFromU(u) {
    u = Math.max(0, Math.min(1, u));
    for (let i = 1; i < KN.length; i++) {
      if (u <= KN[i][0]) {
        const a = KN[i - 1], b = KN[i];
        return a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0]);
      }
    }
    return KN[KN.length - 1][1];
  }
  function uFromSpeed(v) {
    v = Math.max(KN[0][1], Math.min(KN[KN.length - 1][1], v));
    for (let i = 1; i < KN.length; i++) {
      if (v <= KN[i][1]) {
        const a = KN[i - 1], b = KN[i];
        return a[0] + (b[0] - a[0]) * (v - a[1]) / (b[1] - a[1]);
      }
    }
    return 1;
  }
  const power = { usable: 200, curve: 186, ringPx: 0, detent: VIEW.DETENT_PX };
  function layoutPower() {
    const full = Math.max(VIEW.DRAG_FULL_MIN, Math.min(VIEW.DRAG_FULL_MAX, VIEW.DRAG_FULL_FRAC * Math.min(viewW, viewH)));
    power.usable = full - VIEW.DRAG_CANCEL;
    power.curve = power.usable - 2 * power.detent;
    power.ringPx = uFromSpeed(S.CIRCULAR_SPEED) * power.curve;
  }
  // Drag length (px) -> throw speed; sets aim.detent when inside the ring detent.
  function speedFromDrag(len) {
    const px = Math.max(0, Math.min(power.usable, len - VIEW.DRAG_CANCEL));
    aim.detent = false;
    if (px < power.ringPx) return speedFromU(px / power.curve);
    if (px <= power.ringPx + 2 * power.detent) { aim.detent = true; return S.CIRCULAR_SPEED; }
    return speedFromU((px - 2 * power.detent) / power.curve);
  }
  // Speed -> position along the gauge (0..1), in drag space so the gauge shows the thumb's travel.
  function gaugeFrac(v) {
    const px = uFromSpeed(v) * power.curve + (v > S.CIRCULAR_SPEED ? 2 * power.detent : (v === S.CIRCULAR_SPEED ? power.detent : 0));
    return px / power.usable;
  }

  const raycaster = new THREE.Raycaster();
  const planetSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), C.R);
  const ndc = new THREE.Vector2();
  function tapWalk(x, y) {
    if (!canAct()) return;
    ndc.set(x / viewW * 2 - 1, -(y / viewH) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    if (raycaster.ray.intersectSphere(planetSphere, tA)) {
      tA.normalize();
      humanCmd.target = [tA.x, tA.y, tA.z];
      placeOnSurface(walkMarker, tA.x, tA.y, tA.z, 0.08);
      walkMarker.visible = true;
    }
  }

  const keys = Object.create(null);
  window.addEventListener('keydown', function (e) {
    if (e.repeat && (e.code === 'KeyP' || e.code === 'KeyR' || e.code === 'KeyH')) return;
    keys[e.code] = true;
    switch (e.code) {
      case 'Escape':
        if (helpOpen) toggleHelp(false); else cancelAim();
        break;
      case 'KeyP': togglePause(); break;
      case 'KeyR': restart(); break;
      case 'KeyH': case 'Slash': toggleHelp(); break;
      default: break;
    }
    if (e.code.indexOf('Arrow') === 0 || e.code === 'Space') e.preventDefault();
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { for (const k in keys) keys[k] = false; cam.turn = 0; });

  function keyWalk() {
    const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
    const r = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
    if (f === 0 && r === 0) return false;
    tA.copy(cam.fwd); tB.crossVectors(cam.fwd, cam.up);
    tA.multiplyScalar(f).addScaledVector(tB, r);
    kbWalk[0] = tA.x; kbWalk[1] = tA.y; kbWalk[2] = tA.z;
    return true;
  }

  function hold(btn, dir) {
    const on = function (e) { cam.turn = dir; e.preventDefault(); };
    const off = function () { if (cam.turn === dir) cam.turn = 0; };
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointerleave', off);
    btn.addEventListener('pointercancel', off);
  }
  hold($('btn-left'), 1);
  hold($('btn-right'), -1);

  function setPaused(p) {
    paused = p;
    el.pauseIco.classList.toggle('hidden', p);
    el.playIco.classList.toggle('hidden', !p);
    if (p) cancelAim();
  }
  function togglePause() { setPaused(!paused); }
  function toggleHelp(force) {
    helpOpen = force !== undefined ? force : !helpOpen;
    el.help.classList.toggle('hidden', !helpOpen);
    if (helpOpen) cancelAim();
  }
  $('btn-restart').addEventListener('click', restart);
  $('btn-pause').addEventListener('click', togglePause);
  $('btn-help').addEventListener('click', function () { toggleHelp(); });
  $('btn-help-close').addEventListener('click', function () { toggleHelp(false); });
  $('btn-again').addEventListener('click', restart);
  el.watch.addEventListener('click', function () { watching = true; el.end.classList.add('hidden'); });

  // ---------------------------------------------------------------------------
  // Simulation stepping
  // ---------------------------------------------------------------------------
  function humanInput() {
    humanCmd.aiming = aim.active;
    humanCmd.face = aim.active && aim.valid ? aim.dir : undefined;
    humanCmd.walk = !aim.active && canAct() && keyWalk() ? kbWalk : undefined;
    if (humanCmd.walk) walkMarker.visible = false;
    return humanCmd;
  }

  // Bot throw searches (the expensive part of the bots) allowed per frame.
  let planTokens = VIEW.BOT_PLANS_PER_FRAME;
  function simStep() {
    const me = state.players[HUMAN];
    const throwsBefore = me.throws;
    for (let i = 0; i < state.players.length; i++) {
      const b = bots[i];
      if (b) {
        b.mayPlan = planTokens > 0;
        inputs[i] = S.botInput(b, state, botInputs[i]);
        if (b.plannedAt === state.t) planTokens--;
      } else inputs[i] = i === HUMAN ? humanInput() : null;
    }
    S.step(state, inputs);
    // One-shot walk command is consumed by the step. A queued throw is kept
    // until the sim takes it (or it can no longer happen).
    humanCmd.target = undefined;
    if (humanCmd.throwDir && (me.throws > throwsBefore || !me.alive || me.carried === 0 || state.over ||
        state.t - throwQueuedAt > 0.5)) {
      humanCmd.throwDir = undefined; humanCmd.throwSpeed = undefined;
    }
  }

  function processEvents() {
    const evs = state.events;
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i];
      if (ev.seq <= lastSeq) continue;
      lastSeq = ev.seq;
      if (ev.type === 'hit') {
        const pl = state.players[ev.seat];
        spawnFx(pl.u, SEAT_HEX[ev.seat], 1.4, 0.7);
        flashChip(ev.seat);
        if (ev.seat === viewSeat()) hurtUntil = clock + 0.35;
      } else if (ev.type === 'land') {
        spawnFx(ev.at, 0x9AA6C0, 0.6, 0.45);
      } else if (ev.type === 'out') {
        spawnFx(state.players[ev.seat].u, SEAT_HEX[ev.seat], 2.4, 1.0);
        if (ev.seat === HUMAN && !DEMO && !state.over) showEnd('out');
      } else if (ev.type === 'end') {
        if (DEMO) demoRestartAt = clock + VIEW.DEMO_RESTART;
        else showEnd('end');
      }
    }
  }

  function fmtTime(t) {
    const s = Math.max(0, Math.ceil(t));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function ordinal(n) { return n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'); }

  function showEnd(kind) {
    const me = state.players[HUMAN];
    endShown = kind;
    el.endTitle.classList.remove('win', 'lose');
    if (kind === 'out') {
      el.endTitle.textContent = 'OUT';
      el.endTitle.classList.add('lose');
      el.endSub.textContent = ordinal(me.place) + ' of ' + state.players.length;
      el.watch.classList.remove('hidden');
    } else {
      const won = state.winners.indexOf(HUMAN) >= 0;
      const shared = won && state.winners.length > 1;
      el.endTitle.textContent = won ? (shared ? 'TIE' : 'WIN') : 'LOST';
      el.endTitle.classList.add(won ? 'win' : 'lose');
      el.endSub.textContent = ordinal(me.place) + ' of ' + state.players.length + (state.endReason === 'time' ? '  ·  TIME' : '');
      el.watch.classList.add('hidden');
    }
    el.endHits.textContent = me.hits;
    el.endLives.textContent = me.lives;
    el.endTime.textContent = fmtTime(state.t);
    el.end.classList.remove('hidden');
    cancelAim();
  }

  // ---------------------------------------------------------------------------
  // Camera
  // ---------------------------------------------------------------------------
  function updateCamera(dt) {
    const pl = state.players[viewSeat()];
    tA.fromArray(pl.u);
    if (!cam.init) {
      cam.up.copy(tA);
      cam.fwd.fromArray(pl.facing);
      cam.init = true;
    }
    cam.up.lerp(tA, 1 - Math.exp(-dt * VIEW.CAM_FOLLOW)).normalize();
    // Keep forward tangent (parallel transport as the player walks).
    cam.fwd.addScaledVector(cam.up, -cam.fwd.dot(cam.up));
    if (cam.fwd.lengthSq() < 1e-8) cam.fwd.set(1, 0, 0).addScaledVector(cam.up, -cam.up.x);
    cam.fwd.normalize();
    // Turn smoothly toward the walking direction on tap-walks (not on WASD).
    if (pl.moveDir && pl.target) {
      tB.fromArray(pl.moveDir);
      tC.crossVectors(cam.fwd, tB);
      const ang = Math.atan2(tC.dot(cam.up), cam.fwd.dot(tB));
      const maxTurn = VIEW.CAM_AUTO_TURN * dt * Math.min(1, Math.abs(ang) * 1.5);
      cam.fwd.applyAxisAngle(cam.up, Math.max(-maxTurn, Math.min(maxTurn, ang)));
    }
    let turn = cam.turn;
    if (keys.KeyQ) turn += 1;
    if (keys.KeyE) turn -= 1;
    if (turn) cam.fwd.applyAxisAngle(cam.up, turn * VIEW.CAM_KEY_TURN * dt);

    camera.position.copy(cam.up).multiplyScalar(C.R + frame3.height).addScaledVector(cam.fwd, -frame3.back);
    tB.copy(cam.up).multiplyScalar(C.R + frame3.up).addScaledVector(cam.fwd, frame3.ahead);
    camera.up.copy(cam.up);
    camera.lookAt(tB);

    // Key light from the upper left of the view, rim light from behind the planet.
    tC.crossVectors(cam.fwd, cam.up); // right
    keyLight.position.copy(camera.position).addScaledVector(tC, -14).addScaledVector(cam.up, 18);
    rimLight.position.copy(cam.up).multiplyScalar(10).addScaledVector(cam.fwd, 30);
  }

  // ---------------------------------------------------------------------------
  // Scene update
  // ---------------------------------------------------------------------------
  function updatePlayers() {
    for (let i = 0; i < playerViews.length; i++) {
      const v = playerViews[i];
      const pl = state.players[i];
      if (!pl) { v.group.visible = false; continue; }
      v.group.visible = true;
      tA.fromArray(pl.u);
      tB.fromArray(pl.facing);
      v.group.position.copy(tA).multiplyScalar(C.R);
      orient(v.group, tA, tB);
      const blink = pl.invuln > 0 && Math.floor(clock * 14) % 2 === 0;
      v.body.visible = pl.alive && !blink;
      v.base.visible = pl.alive;
      v.band.visible = pl.alive && !blink;
      v.marker.visible = pl.alive;
      v.out.visible = !pl.alive;
      v.ring.material.opacity = pl.alive ? 0.65 : 0.2;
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

  function updateRocks(dt) {
    const n = VIEW.TRAIL_POINTS;
    for (let k = 0; k < state.rocks.length; k++) {
      const rock = state.rocks[k];
      const rv = rockViews[k];
      const p = rock.p;
      if (rock.mode === 'flying') {
        rv.rx += dt * rv.spin; rv.ry += dt * rv.spin * 0.7;
        tEuler.set(rv.rx, rv.ry, rv.rz);
        tQ.setFromEuler(tEuler);
        tA.set(p[0], p[1], p[2]);
        tS.set(rv.sx, rv.sy, 1);
        tM.compose(tA, tQ, tS);
        rockInst.setMatrixAt(k, tM);
        const hex = rock.meteor ? METEOR_HEX : (rock.owner >= 0 ? SEAT_HEX[rock.owner] : 0xffffff);
        if (rv.colorKey !== hex) { rv.colorKey = hex; tColor.setHex(hex); rockInst.setColorAt(k, tColor); colorsDirty = true; }
        // Ground shadow shrinks away with altitude.
        const r = Math.hypot(p[0], p[1], p[2]);
        const alt = r - C.R;
        if (alt < 6) {
          tA.multiplyScalar(1 / r);
          tB.copy(tA).multiplyScalar(C.R + 0.05);
          tQ.setFromUnitVectors(Z_AXIS, tA);
          tS.setScalar(0.34 * (1 - alt / 6) + 0.02);
          tM.compose(tB, tQ, tS);
        } else tM.makeScale(0, 0, 0);
        rockShadowInst.setMatrixAt(k, tM);
        // Trail samples on sim time.
        if (rv.count === 0 || state.t - rv.lastSample >= VIEW.TRAIL_SAMPLE) {
          rv.hist[rv.head * 3] = p[0]; rv.hist[rv.head * 3 + 1] = p[1]; rv.hist[rv.head * 3 + 2] = p[2];
          rv.head = (rv.head + 1) % n;
          rv.count = Math.min(rv.count + 1, n);
          rv.lastSample = state.t;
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
        if (rock.mode === 'ground') {
          tA.set(p[0], p[1], p[2]).normalize();
          tB.copy(tA).multiplyScalar(C.R + 0.12);
          tEuler.set(rv.rx, rv.ry, rv.rz);
          tQ.setFromEuler(tEuler);
          tS.set(rv.sx, rv.sy, 1);
          tM.compose(tB, tQ, tS);
          rockInst.setMatrixAt(k, tM);
          if (rv.colorKey !== -1) { rv.colorKey = -1; rockInst.setColorAt(k, GROUND_ROCK); colorsDirty = true; }
          tB.copy(tA).multiplyScalar(C.R + 0.04);
          tQ.setFromUnitVectors(Z_AXIS, tA);
          tS.setScalar(0.42);
          tM.compose(tB, tQ, tS);
          rockShadowInst.setMatrixAt(k, tM);
          rv.warn.visible = false;
        } else if (rock.mode === 'incoming') {
          tM.makeScale(0, 0, 0);
          rockInst.setMatrixAt(k, tM);
          rockShadowInst.setMatrixAt(k, tM);
          rv.warn.visible = true;
          tA.fromArray(rock.mp);
          rv.warn.position.copy(tA).multiplyScalar(C.R);
          rv.warn.quaternion.setFromUnitVectors(Y_AXIS, tA);
          const urgency = 1 - Math.max(0, rock.timer) / C.METEOR_DELAY;
          const pulse = 0.5 + 0.5 * Math.sin(clock * (6 + 10 * urgency));
          rv.wring.scale.setScalar(0.9 + 0.15 * pulse);
          rv.wring.material.opacity = 0.5 + 0.5 * pulse;
          rv.wring2.scale.setScalar(0.9 + 2.2 * (1 - urgency));
        } else {
          tM.makeScale(0, 0, 0);
          rockInst.setMatrixAt(k, tM);
          rockShadowInst.setMatrixAt(k, tM);
          rv.warn.visible = false;
        }
      }
    }
    rockInst.count = state.rocks.length;
    rockShadowInst.count = state.rocks.length;
    rockInst.instanceMatrix.needsUpdate = true;
    rockShadowInst.instanceMatrix.needsUpdate = true;
    if (colorsDirty) { rockInst.instanceColor.needsUpdate = true; colorsDirty = false; }
  }
  let colorsDirty = true;

  // Predicted path for the active aim (yours, or the demo bot's plan).
  const lastAim = { speed: -1, dx: 0, dy: 0, dz: 0, ux: 0, uy: 0, uz: 0, outcome: 'land' };
  let aimShown = null; // shownAim or null
  const shownAim = { seat: HUMAN, dir: null, speed: 0 };
  function currentAim() {
    if (DEMO) {
      const b = bots[HUMAN];
      if (b && b.plan && state.players[HUMAN].alive) {
        shownAim.dir = b.plan.dir; shownAim.speed = b.plan.speed;
        return shownAim;
      }
      return null;
    }
    if (aim.active) {
      computeAim();
      if (aim.valid) { shownAim.dir = aim.dir; shownAim.speed = aim.speed; return shownAim; }
    }
    return null;
  }

  function updateAimPath() {
    aimShown = currentAim();
    if (!aimShown) {
      pathLine.visible = false; pathDots.visible = false;
      landRing.visible = false; landRing2.visible = false; landFill.visible = false;
      lastAim.speed = -1;   // force a fresh prediction next time
      return;
    }
    const pl = state.players[aimShown.seat];
    const d = aimShown.dir, u = pl.u;
    const same = Math.abs(aimShown.speed - lastAim.speed) < 1e-4 && d[0] === lastAim.dx && d[1] === lastAim.dy && d[2] === lastAim.dz &&
      u[0] === lastAim.ux && u[1] === lastAim.uy && u[2] === lastAim.uz;
    if (!same) {
      lastAim.speed = aimShown.speed; lastAim.dx = d[0]; lastAim.dy = d[1]; lastAim.dz = d[2];
      lastAim.ux = u[0]; lastAim.uy = u[1]; lastAim.uz = u[2];
      const ls = S.launchState(u, d, aimShown.speed);
      const res = S.predictPath(ls.p, ls.v, { duration: C.PREDICT_TIME, sampleEvery: VIEW.PATH_EVERY, out: pathPos });
      lastAim.outcome = res.outcome;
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
        tC.set(tColor.r * f, tColor.g * f, tColor.b * f);
        dotColor.setRGB(tC.x, tC.y, tC.z);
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
  const dotColor = new THREE.Color();

  function updateFx(dt) {
    for (const f of fx) {
      if (!f.mesh.visible) continue;
      f.age += dt;
      const k = f.age / f.life;
      if (k >= 1) { f.mesh.visible = false; continue; }
      f.mesh.scale.setScalar(f.size * (0.4 + 1.2 * k));
      f.mesh.material.opacity = 0.9 * (1 - k);
    }
    if (walkMarker.visible) {
      const pl = state.players[HUMAN];
      if (!pl.target || !pl.alive) walkMarker.visible = false;
    }
  }

  // ---------------------------------------------------------------------------
  // HUD update (DOM writes only when something changed)
  // ---------------------------------------------------------------------------
  const hudCache = { flying: -1, secs: -1, low: null, gauge: '', speed: '', fill: '', status: '' };
  function setText(node, key, value) {
    if (hudCache[key] !== value) { hudCache[key] = value; node.textContent = value; }
  }
  function updateHud() {
    for (let i = 0; i < chipViews.length; i++) {
      const cv = chipViews[i], pl = state.players[i];
      if (!pl) continue;
      if (cv.lives !== pl.lives) {
        cv.lives = pl.lives;
        for (let k = 0; k < cv.pips.length; k++) cv.pips[k].classList.toggle('on', k < pl.lives);
      }
      if (cv.carried !== pl.carried) {
        cv.carried = pl.carried;
        for (let k = 0; k < cv.ammo.length; k++) cv.ammo[k].classList.toggle('on', k < pl.carried);
      }
      if (cv.alive !== pl.alive) { cv.alive = pl.alive; cv.chip.classList.toggle('out', !pl.alive); }
    }
    let flying = 0;
    for (const r of state.rocks) if (r.mode === 'flying') flying++;
    if (hudCache.flying !== flying) { hudCache.flying = flying; el.flyingN.textContent = String(flying); }
    const remain = Math.max(0, state.roundTime - state.t);
    const secs = Math.ceil(remain);
    if (hudCache.secs !== secs) {
      hudCache.secs = secs;
      el.timerN.textContent = fmtTime(remain);
      el.timerArc.style.strokeDashoffset = String(94.25 * (1 - remain / state.roundTime));
    }
    const low = remain < 20;
    if (hudCache.low !== low) { hudCache.low = low; el.timer.classList.toggle('low', low); }

    // Gauge.
    let gClass = '', speedTxt = '--', pct = 0;
    if (aimShown) {
      const ring = DEMO ? Math.abs(aimShown.speed - S.CIRCULAR_SPEED) < 0.01 : aim.detent;
      gClass = 'live ' + lastAim.outcome + (ring ? ' detent' : '');
      speedTxt = aimShown.speed.toFixed(2);
      // Your own aim: the marker follows the finger's travel exactly.
      pct = DEMO ? gaugePct(aimShown.speed)
        : 100 * Math.max(0, Math.min(1, (aim.len - VIEW.DRAG_CANCEL) / power.usable));
    } else if (aim.active) {
      gClass = 'live cancel';
    }
    if (hudCache.gauge !== gClass) {
      const shaking = el.gauge.classList.contains('empty');
      hudCache.gauge = gClass;
      el.gauge.className = 'panel' + (gClass ? ' ' + gClass : '') + (shaking ? ' empty' : '');
    }
    setText(el.gSpeed, 'speed', speedTxt);
    const fillStr = pct.toFixed(1) + '%';
    if (hudCache.fill !== fillStr) {
      hudCache.fill = fillStr;
      el.gFill.style.height = fillStr;
      el.gMarker.style.bottom = 'calc(' + fillStr + ' - 1px)';
      el.gMarker.style.background = aimShown ? OUTCOME_CSS[lastAim.outcome] : '';
    }

    // Slingshot line on screen.
    if (aim.active && ptr.id !== null) {
      el.drag.classList.remove('hidden');
      el.dragLine.setAttribute('x1', ptr.x0); el.dragLine.setAttribute('y1', ptr.y0);
      el.dragLine.setAttribute('x2', ptr.x); el.dragLine.setAttribute('y2', ptr.y);
      el.dragOrigin.setAttribute('cx', ptr.x0); el.dragOrigin.setAttribute('cy', ptr.y0);
      el.dragTip.setAttribute('cx', ptr.x); el.dragTip.setAttribute('cy', ptr.y);
      el.dragOrigin.setAttribute('r', aim.valid ? 7 : VIEW.DRAG_CANCEL);
    } else if (!el.drag.classList.contains('hidden')) {
      el.drag.classList.add('hidden');
    }

    // Status chip.
    let status = '';
    if (paused || helpOpen) status = 'PAUSED';
    else if (DEMO) status = 'DEMO';
    else if (watching && !state.players[HUMAN].alive && !state.over) status = 'WATCHING';
    if (hudCache.status !== status) {
      hudCache.status = status;
      el.status.textContent = status;
      el.status.classList.toggle('hidden', !status);
    }
    const hurt = clock < hurtUntil;
    if (el.hud.classList.contains('hurt') !== hurt) el.hud.classList.toggle('hurt', hurt);
  }

  // ---------------------------------------------------------------------------
  // Radar: azimuthal equidistant map centred on the viewed player.
  // Your antipode is the rim. "Up" on the radar is the camera's forward.
  // ---------------------------------------------------------------------------
  const rctx = el.radar.getContext('2d');
  let radarCss = 0, radarDpr = 1;
  const rp = { x: 0, y: 0 };
  const rUp = new THREE.Vector3(), rFwd = new THREE.Vector3(), rRight = new THREE.Vector3();
  let rcx = 0, rcy = 0, rrad = 1;
  function radarXY(x, y, z, out) {
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    const c = Math.acos(Math.max(-1, Math.min(1, x * rUp.x + y * rUp.y + z * rUp.z)));
    const px = x * rRight.x + y * rRight.y + z * rRight.z;
    const py = x * rFwd.x + y * rFwd.y + z * rFwd.z;
    const s = Math.hypot(px, py);
    const rr = c / Math.PI * rrad;
    if (s < 1e-9) { out.x = rcx; out.y = rcy - (c > 1 ? rrad : 0); return out; }
    out.x = rcx + rr * px / s;
    out.y = rcy - rr * py / s;
    return out;
  }
  let radarTimer = 0;          // s until the next radar redraw
  function resizeRadar() {
    const rect = el.radar.getBoundingClientRect();
    radarCss = Math.max(60, Math.round(rect.width));
    radarDpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(radarCss * radarDpr);
    // Assigning width clears the canvas, so only do it when the size changes.
    if (el.radar.width !== px) { el.radar.width = px; el.radar.height = px; }
    radarTimer = 0;   // redraw on the next frame
  }
  function drawRadar() {
    const ctx = rctx;
    const size = radarCss;
    ctx.setTransform(radarDpr, 0, 0, radarDpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    rcx = size / 2; rcy = size / 2; rrad = size / 2 - 5;
    const vs = state.players[viewSeat()];
    rUp.fromArray(vs.u);
    rFwd.copy(cam.fwd).addScaledVector(rUp, -cam.fwd.dot(rUp)).normalize();
    rRight.crossVectors(rFwd, rUp).normalize();
    const warn = threats.length > 0;
    const blinkOn = Math.floor(clock * 6) % 2 === 0;

    // Dial.
    ctx.beginPath(); ctx.arc(rcx, rcy, rrad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(11,16,32,0.75)'; ctx.fill();
    ctx.lineWidth = warn && blinkOn ? 2 : 1;
    ctx.strokeStyle = warn && blinkOn ? '#FF5A5F' : 'rgba(154,166,192,0.45)';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(154,166,192,0.16)';
    for (let k = 1; k <= 3; k++) { ctx.beginPath(); ctx.arc(rcx, rcy, rrad * k / 4, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath();
    ctx.moveTo(rcx - rrad, rcy); ctx.lineTo(rcx + rrad, rcy);
    ctx.moveTo(rcx, rcy - rrad); ctx.lineTo(rcx, rcy + rrad);
    ctx.stroke();
    // Horizon ring (90 degrees away) slightly stronger.
    ctx.strokeStyle = 'rgba(154,166,192,0.28)';
    ctx.beginPath(); ctx.arc(rcx, rcy, rrad / 2, 0, Math.PI * 2); ctx.stroke();
    // View direction tick at the top.
    ctx.fillStyle = 'rgba(244,241,234,0.7)';
    ctx.beginPath(); ctx.moveTo(rcx, rcy - rrad + 1); ctx.lineTo(rcx - 4, rcy - rrad + 8); ctx.lineTo(rcx + 4, rcy - rrad + 8); ctx.closePath(); ctx.fill();

    // Pickups.
    ctx.fillStyle = 'rgba(154,166,192,0.75)';
    for (const r of state.rocks) {
      if (r.mode !== 'ground') continue;
      radarXY(r.p[0], r.p[1], r.p[2], rp);
      ctx.fillRect(rp.x - 1.5, rp.y - 1.5, 3, 3);
    }
    // Meteor targets.
    ctx.strokeStyle = '#FF7A3C';
    ctx.lineWidth = 1.5;
    for (const r of state.rocks) {
      if (r.mode !== 'incoming') continue;
      radarXY(r.mp[0], r.mp[1], r.mp[2], rp);
      const s = 4;
      ctx.beginPath(); ctx.moveTo(rp.x - s, rp.y - s); ctx.lineTo(rp.x + s, rp.y + s);
      ctx.moveTo(rp.x + s, rp.y - s); ctx.lineTo(rp.x - s, rp.y + s); ctx.stroke();
    }
    // Predicted path ground track while aiming.
    if (aimShown && pathLine.visible) {
      const cnt = pathGeo.drawRange.count;
      ctx.strokeStyle = OUTCOME_CSS[lastAim.outcome];
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1;
      ctx.beginPath();
      let lastX = 0, lastY = 0;
      for (let j = 0; j < cnt; j += 3) {
        radarXY(pathPos[j * 3], pathPos[j * 3 + 1], pathPos[j * 3 + 2], rp);
        if (j === 0 || Math.hypot(rp.x - lastX, rp.y - lastY) > rrad) ctx.moveTo(rp.x, rp.y); else ctx.lineTo(rp.x, rp.y);
        lastX = rp.x; lastY = rp.y;
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // Flying rocks with short tails.
    for (let k = 0; k < state.rocks.length; k++) {
      const r = state.rocks[k];
      if (r.mode !== 'flying') continue;
      const rv = rockViews[k];
      const css = r.meteor ? '#FF7A3C' : (r.owner >= 0 ? SEAT_CSS[r.owner] : '#ffffff');
      ctx.strokeStyle = css;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      const tail = Math.min(rv.count, 14);
      let lastX = 0, lastY = 0;
      for (let j = 0; j < tail; j++) {
        const idx = (rv.head - tail + j + VIEW.TRAIL_POINTS) % VIEW.TRAIL_POINTS;
        radarXY(rv.hist[idx * 3], rv.hist[idx * 3 + 1], rv.hist[idx * 3 + 2], rp);
        if (j === 0 || Math.hypot(rp.x - lastX, rp.y - lastY) > rrad * 0.5) ctx.moveTo(rp.x, rp.y); else ctx.lineTo(rp.x, rp.y);
        lastX = rp.x; lastY = rp.y;
      }
      radarXY(r.p[0], r.p[1], r.p[2], rp);
      if (tail > 0 && Math.hypot(rp.x - lastX, rp.y - lastY) <= rrad * 0.5) ctx.lineTo(rp.x, rp.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#F4F1EA';
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = css;
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 1.4, 0, Math.PI * 2); ctx.fill();
    }
    // Threat markers.
    if (warn && blinkOn) {
      ctx.strokeStyle = '#FF5A5F';
      ctx.lineWidth = 1.5;
      for (const th of threats) {
        const r = state.rocks[th.rock];
        const src = r.mode === 'incoming' ? r.mp : r.p;
        radarXY(src[0], src[1], src[2], rp);
        ctx.beginPath(); ctx.arc(rp.x, rp.y, 6, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // Players.
    for (const pl of state.players) {
      radarXY(pl.u[0], pl.u[1], pl.u[2], rp);
      ctx.globalAlpha = pl.alive ? 1 : 0.35;
      ctx.fillStyle = SEAT_CSS[pl.seat];
      ctx.beginPath(); ctx.arc(rp.x, rp.y, pl.seat === vs.seat ? 4.5 : 4, 0, Math.PI * 2); ctx.fill();
      if (pl.seat === vs.seat) {
        ctx.strokeStyle = '#F4F1EA'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(rp.x, rp.y, 7, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------------------
  // Resize
  // ---------------------------------------------------------------------------
  function onResize() {
    // The canvas is sized by CSS (100% of the window); match its drawing buffer.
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
    resizeRadar();
    layoutPower();
    layoutGauge();
  }

  // Adaptive render scale: if frames are slow on average, render fewer pixels;
  // if they are fast again, step back up (never above the device ratio, max 2).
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
      toy.renderScale = renderDpr;
    }
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  onResize();

  // ---------------------------------------------------------------------------
  // Main loop: fixed sim steps, clamped frame delta
  // ---------------------------------------------------------------------------
  newRound();
  let lastSimNow = -1, lastRenderNow = -1;
  let acc = 0;

  // Advance the sim by elapsed real time in fixed steps (delta clamped).
  function advance(now) {
    let dt = lastSimNow < 0 ? 0 : (now - lastSimNow) / 1000;
    lastSimNow = now;
    if (!(dt >= 0)) dt = 0;
    dt = Math.min(dt, VIEW.MAX_FRAME_DT);
    if (paused || helpOpen) return;
    planTokens = VIEW.BOT_PLANS_PER_FRAME;
    acc += dt;
    let n = 0;
    while (acc >= C.DT && n < VIEW.MAX_STEPS_PER_FRAME) { simStep(); acc -= C.DT; n++; }
    if (n >= VIEW.MAX_STEPS_PER_FRAME) acc = 0;
    processEvents();
    threatTimer -= dt;
    if (threatTimer <= 0) {
      threatTimer = VIEW.THREAT_EVERY;
      threats = S.findThreats(state, viewSeat(), VIEW.THREAT_HORIZON, VIEW.THREAT_RADIUS, threats);
    }
    if (S.hasNaN(state)) { pushError('NaN in state; restarting round'); newRound(); }
  }

  function render(now) {
    let dt = lastRenderNow < 0 ? 0 : (now - lastRenderNow) / 1000;
    lastRenderNow = now;
    if (!(dt >= 0)) dt = 0;
    if (dt > 0) toy.fps = toy.fps ? toy.fps * 0.92 + (1 / dt) * 0.08 : 1 / dt;
    dt = Math.min(dt, VIEW.MAX_FRAME_DT);
    clock += dt;
    if (DEMO && demoRestartAt >= 0 && clock >= demoRestartAt) restart();
    const frozen = paused || helpOpen;
    const t0 = performance.now();
    updateCamera(dt);
    updatePlayers();
    updateRocks(frozen ? 0 : dt);
    updateAimPath();
    updateFx(dt);
    updateHud();
    const t1 = performance.now();
    radarTimer -= dt;
    if (radarTimer <= 0) { radarTimer = VIEW.RADAR_EVERY; drawRadar(); }
    const t2 = performance.now();
    renderer.render(scene, camera);
    const t3 = performance.now();
    profAdd('sceneHud', t1 - t0); profAdd('radar', t2 - t1); profAdd('gl', t3 - t2);
    toy.frames++;
    toy.drawCalls = renderer.info.render.calls;
  }

  // Per-frame cost profile (exponential moving averages, ms per frame).
  const prof = { sim: 0, sceneHud: 0, radar: 0, gl: 0 };
  toy.prof = prof;
  toy.frames = 0;
  function profAdd(key, ms) { prof[key] = +(prof[key] * 0.95 + ms * 0.05).toFixed(3); }

  let lastRafNow = -1;
  function frame() {
    requestAnimationFrame(frame);
    try {
      // One clock (performance.now) for the sim, whoever drives it.
      const now = performance.now();
      if (lastRafNow > 0) adaptQuality(now - lastRafNow);
      lastRafNow = now;
      const t0 = now;
      advance(now);
      profAdd('sim', performance.now() - t0);
      render(now);
    } catch (e) {
      pushError(e && e.stack ? e.stack : e);
    }
  }
  requestAnimationFrame(frame);

  // Fallback timer: only takes over when animation frames stop arriving
  // (headless screenshot tools); in a normal tab it does nothing, so the
  // sim is never stepped twice. Hidden tabs are paused (see below).
  setInterval(function () {
    const now = performance.now();
    if (now - lastRafNow < VIEW.RAF_STALL_MS) return;
    try {
      advance(now);
      if (now - lastRenderNow > 120) render(now);
    } catch (e) {
      pushError(e && e.stack ? e.stack : e);
    }
  }, 16);
  // Leaving the tab pauses a real game (the demo keeps running).
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && !DEMO && state && !state.over) setPaused(true);
  });

  toy.demo = DEMO;
  toy.restart = restart;
  toy.camera = camera;
  Object.defineProperty(toy, 'bots', { get: function () { return bots; } });
})();
