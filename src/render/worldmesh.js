// The drawn world: the terrain mesh (a subdivided icosahedron pushed out by the ground height,
// flat-shaded, coloured by height and ground zone from the world's palette), the cover objects
// (boulders and walls as simple solid meshes), faint guide lines that follow the ground, a thin
// atmosphere rim, and the moon with its orbit line. Built once per world (buildWorldScene) and
// thrown away when the world changes (disposeWorldScene). Reads the world, never changes it.
import { groundHeight, zoneAt, ZONE, height } from '../sim/index.js';

const THREE = globalThis.THREE;

/** Mesh tuning (drawing only). */
export const MESH = Object.freeze({
  DETAIL: 29,           // icosahedron subdivision: 20 x 30^2 = 18,000 triangles
  GRID_SEG: 160,        // segments per guide line
  GRID_OPACITY: 0.07,
  ATMO_SCALE: 1.07,     // atmosphere radius over (radius + 0.5)
  BOULDER_JITTER: 0.18, // how lumpy boulders are
  WALL_SEG: 0.9,        // wall pieces this long (units)
});

/** A small hash of a direction (stable per face): 0..1. */
function hash3(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Linear mix of two hex colours into a THREE.Color. */
function mixHex(out, a, b, t) {
  const ca = new THREE.Color(a), cb = new THREE.Color(b);
  return out.copy(ca).lerp(cb, Math.max(0, Math.min(1, t)));
}

const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const crossA = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A matrix that stands an object on the ground at unit u: +y up (u), +x along `tangent`. */
function standMatrix(W, u, tangent, sink) {
  const up = new THREE.Vector3(u[0], u[1], u[2]);
  const x = new THREE.Vector3(tangent[0], tangent[1], tangent[2]);
  x.addScaledVector(up, -x.dot(up)).normalize();
  const z = new THREE.Vector3().crossVectors(x, up).normalize();
  const m = new THREE.Matrix4().makeBasis(x, up, z);
  const r = W.radius + groundHeight(W, u) - sink;
  m.setPosition(u[0] * r, u[1] * r, u[2] * r);
  return m;
}

/** Concatenates non-indexed geometries (positions only) into one, with flat normals. */
function merge(parts) {
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  let k = 0;
  for (const g of parts) { pos.set(g.attributes.position.array, k); k += g.attributes.position.array.length; g.dispose(); }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.computeVertexNormals();
  return out;
}

/** The terrain: three meshes (ordinary ground, ice, lava), each one draw call. */
function buildTerrain(W, group, meshes) {
  const R = W.radius, pal = W.palette;
  const src = new THREE.IcosahedronGeometry(1, MESH.DETAIL);
  const sp = src.attributes.position.array;
  const nv = sp.length / 3;
  const P = new Float32Array(nv * 3), H = new Float32Array(nv);
  const u = [0, 0, 0];
  for (let i = 0; i < nv; i++) {
    const l = Math.hypot(sp[i * 3], sp[i * 3 + 1], sp[i * 3 + 2]);
    u[0] = sp[i * 3] / l; u[1] = sp[i * 3 + 1] / l; u[2] = sp[i * 3 + 2] / l;
    const h = groundHeight(W, u);
    H[i] = h;
    P[i * 3] = u[0] * (R + h); P[i * 3 + 1] = u[1] * (R + h); P[i * 3 + 2] = u[2] * (R + h);
  }
  src.dispose();
  const buckets = { ground: [], ice: [], lava: [] };
  const col = new THREE.Color(), tmp = new THREE.Color();
  const faceColor = [];
  for (let f = 0; f < nv / 3; f++) {
    const a = f * 3;
    u[0] = sp[a * 3] + sp[a * 3 + 3] + sp[a * 3 + 6];
    u[1] = sp[a * 3 + 1] + sp[a * 3 + 4] + sp[a * 3 + 7];
    u[2] = sp[a * 3 + 2] + sp[a * 3 + 5] + sp[a * 3 + 8];
    const l = Math.hypot(u[0], u[1], u[2]);
    u[0] /= l; u[1] /= l; u[2] /= l;
    const h = (H[a] + H[a + 1] + H[a + 2]) / 3;
    const z = zoneAt(W, u);
    const noise = hash3(u[0], u[1], u[2]);
    let bucket = 'ground';
    if (z === ZONE.LAVA) {
      bucket = 'lava';
      mixHex(col, 0xD9441C, 0xFF9A3C, noise * 0.45 + 0.2);
    } else if (z === ZONE.ICE) {
      bucket = 'ice';
      col.setHex(pal.ice).multiplyScalar(0.62 + 0.08 * noise);
    } else {
      // Height: low ground darker, high ground lighter; a little per-face variation.
      if (h < 0) mixHex(col, pal.ground, pal.low, -h / 1.8);
      else mixHex(col, pal.ground, pal.high, h / 3);
      col.multiplyScalar(0.95 + 0.07 * noise);
      if (z === ZONE.DUST) { tmp.setHex(pal.dust); col.lerp(tmp, 0.78); col.multiplyScalar(0.92 + 0.1 * noise); }
    }
    buckets[bucket].push(f);
    faceColor[f] = [col.r, col.g, col.b];
  }
  const mats = {
    ground: new THREE.MeshLambertMaterial({ vertexColors: true }),
    ice: new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 60, specular: 0x3a4a5c }),
    lava: new THREE.MeshBasicMaterial({ vertexColors: true }),
  };
  for (const key of Object.keys(buckets)) {
    const faces = buckets[key];
    if (!faces.length) continue;
    const pos = new Float32Array(faces.length * 9), cols = new Float32Array(faces.length * 9);
    faces.forEach((f, j) => {
      pos.set(P.subarray(f * 9, f * 9 + 9), j * 9);
      const c = faceColor[f];
      for (let k = 0; k < 3; k++) { cols[j * 9 + k * 3] = c[0]; cols[j * 9 + k * 3 + 1] = c[1]; cols[j * 9 + k * 3 + 2] = c[2]; }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, mats[key]);
    group.add(mesh);
    meshes.push(mesh);
  }
  return mats;
}

/** Boulders and walls, merged into one mesh. */
function buildCover(W, group, meshes) {
  const parts = [];
  W.cover.forEach((c, idx) => {
    if (c.type === 'boulder') {
      const u = unit(c.at);
      const g = new THREE.IcosahedronGeometry(1, 1);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const j = 1 + MESH.BOULDER_JITTER * (hash3(x + idx, y, z) - 0.5) * 2;
        p.setXYZ(i, x * j, (y * j + 0.85) * 0.54, z * j);
      }
      g.scale(c.radius * 1.02, c.height, c.radius * 1.02);
      const ref = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      g.applyMatrix4(standMatrix(W, u, crossA(u, ref), 0.08));
      parts.push(g);
    } else if (c.type === 'wall') {
      const a = unit(c.from), b0 = unit(c.to);
      const n = unit(crossA(a, b0)), e = crossA(n, a);
      const L = Math.atan2(b0[0] * e[0] + b0[1] * e[1] + b0[2] * e[2], b0[0] * a[0] + b0[1] * a[1] + b0[2] * a[2]);
      const len = Math.max(0.01, L * W.radius);
      const k = Math.max(1, Math.ceil(len / MESH.WALL_SEG));
      for (let i = 0; i < k; i++) {
        const t = L * (i + 0.5) / k;
        const u = [a[0] * Math.cos(t) + e[0] * Math.sin(t), a[1] * Math.cos(t) + e[1] * Math.sin(t), a[2] * Math.cos(t) + e[2] * Math.sin(t)];
        const tan = [-a[0] * Math.sin(t) + e[0] * Math.cos(t), -a[1] * Math.sin(t) + e[1] * Math.cos(t), -a[2] * Math.sin(t) + e[2] * Math.cos(t)];
        const g = new THREE.BoxGeometry(len / k * 1.04, c.height + 0.2, c.thickness).toNonIndexed();
        g.translate(0, (c.height + 0.2) / 2, 0);
        g.applyMatrix4(standMatrix(W, u, tan, 0.2));
        parts.push(g);
      }
    }
  });
  if (!parts.length) return null;
  const mat = new THREE.MeshLambertMaterial({ color: W.palette.cover, emissive: 0x0b1020, emissiveIntensity: 0.4 });
  const mesh = new THREE.Mesh(merge(parts), mat);
  group.add(mesh);
  meshes.push(mesh);
  return mesh;
}

/** Faint latitude/longitude guide lines that follow the ground. */
function buildGrid(W, group) {
  const pts = [];
  const seg = MESH.GRID_SEG;
  const at = (x, y, z) => {
    const u = unit([x, y, z]);
    const r = W.radius + groundHeight(W, u) + 0.05;
    return [u[0] * r, u[1] * r, u[2] * r];
  };
  for (let lat = -60; lat <= 60; lat += 30) {
    const phi = lat * Math.PI / 180;
    for (let i = 0; i < seg; i++) {
      const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
      pts.push(...at(Math.cos(phi) * Math.cos(a0), Math.sin(phi), Math.cos(phi) * Math.sin(a0)), ...at(Math.cos(phi) * Math.cos(a1), Math.sin(phi), Math.cos(phi) * Math.sin(a1)));
    }
  }
  for (let lon = 0; lon < 180; lon += 30) {
    const th = lon * Math.PI / 180;
    for (let i = 0; i < seg; i++) {
      const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
      pts.push(...at(Math.cos(a0) * Math.cos(th), Math.sin(a0), Math.cos(a0) * Math.sin(th)), ...at(Math.cos(a1) * Math.cos(th), Math.sin(a1), Math.cos(a1) * Math.sin(th)));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x9AA6C0, transparent: true, opacity: MESH.GRID_OPACITY, depthWrite: false })));
}

/** A thin fresnel glow on a sphere a little larger than the world. */
function buildAtmosphere(W, group) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(W.palette.atmo) } },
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
  group.add(new THREE.Mesh(new THREE.SphereGeometry((W.radius + 0.5) * MESH.ATMO_SCALE, 64, 48), mat));
}

/** The moon (a small flat-shaded body) and a faint line along its orbit. */
function buildMoon(W, group) {
  const m = W.moon;
  if (!m) return { moon: null, orbit: null };
  const geo = new THREE.IcosahedronGeometry(m.radius, 2);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const j = 1 + 0.06 * (hash3(x, y, z) - 0.5);
    p.setXYZ(i, x * j, y * j, z * j);
  }
  geo.computeVertexNormals();
  const moon = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: W.palette.moon || 0x8D93A3, emissive: 0x1a1f2c }));
  const pts = [];
  for (let i = 0; i < 160; i++) {
    const a = 2 * Math.PI * i / 160, c = Math.cos(a) * m.orbit, s = Math.sin(a) * m.orbit;
    pts.push(m.e1[0] * c + m.e2[0] * s, m.e1[1] * c + m.e2[1] * s, m.e1[2] * c + m.e2[2] * s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const orbit = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color: 0x9AA6C0, transparent: true, opacity: 0.14, depthWrite: false }));
  group.add(moon, orbit);
  return { moon, orbit };
}

/**
 * Builds everything drawn for a world. Returns { group (add it to the scene), pick (meshes a tap
 * can land on), mats (terrain materials, for the lava's glow), moon (mesh or null), triangles }.
 */
export function buildWorldScene(W) {
  const group = new THREE.Group();
  const pick = [];
  const mats = buildTerrain(W, group, pick);
  buildCover(W, group, pick);
  buildGrid(W, group);
  buildAtmosphere(W, group);
  const { moon } = buildMoon(W, group);
  let triangles = 0;
  group.traverse((o) => { if (o.isMesh && o.geometry.attributes.position) triangles += o.geometry.attributes.position.count / 3; });
  return { group, pick, mats, moon, triangles, world: W };
}

/** Frees a world scene's geometries and materials. */
export function disposeWorldScene(ws) {
  if (!ws) return;
  ws.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
  if (ws.group.parent) ws.group.parent.remove(ws.group);
}

/** Ground radius under unit direction (x, y, z) of a world (what things stand on). */
export const groundR = (W, u) => W.radius + height(W, u);

