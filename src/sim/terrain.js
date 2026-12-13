// Terrain: the ground of a world as a function of direction. Height is the sum of a short list of
// features, each with compact support (peaks, ridges, craters, trenches, and the cover objects:
// boulders and walls); hazard ground (lava, ice, dust) is a list of blobs. A coarse grid of cells
// over the sphere (a cube map) lists the features that can touch each cell, so a height, a zone
// or a "may I walk here" question looks at one or two features, not all of them.
// Also here: the walking grid (a subdivided icosahedron with clear edges) and path finding over
// it, used by people's walk commands, computer players and the client's own prediction alike.
// Everything is deterministic and reads no clock. The functions that run every step (height,
// zoneAt, blockedAt, lineClear) make no objects.
/** Feature kinds (compiled records). */
export const FK = Object.freeze({ PEAK: 0, RIDGE: 1, CRATER: 2, TRENCH: 3, BOULDER: 4, WALL: 5 });
const FK_BY_TYPE = { peak: FK.PEAK, ridge: FK.RIDGE, crater: FK.CRATER, trench: FK.TRENCH, boulder: FK.BOULDER, wall: FK.WALL };
/** Ground zones. */
export const ZONE = Object.freeze({ NONE: 0, LAVA: 1, ICE: 2, DUST: 3 });
export const ZONE_NAMES = Object.freeze(['none', 'lava', 'ice', 'dust']);
const ZONE_BY_TYPE = { lava: ZONE.LAVA, ice: ZONE.ICE, dust: ZONE.DUST };
/** Which zone wins where two overlap: lava, then dust, then ice. */
const ZONE_PRIORITY = [0, 3, 1, 2];

/** Terrain tuning (shapes and the grid; walking and rock tuning are in constants.js). */
export const TERRAIN = Object.freeze({
  H_MIN: -2.5,              // total height is clamped to this range (units)
  H_MAX: 5,
  BIN_N: 16,                // cube-map cells per face edge (6 x 16 x 16 cells)
  CRATER_FLOOR: 0.45,       // a crater's flat floor, as a share of its radius
  CRATER_RIM_W: 0.4,        // half-width of a crater's rim, as a share of its radius
  TRENCH_FLOOR: 0.4,        // a trench's flat floor, as a share of its half-width
  NAV_MARGIN: 0.4,          // paths keep this far from cover and lava (units)
  LINE_STEP: 0.2,           // units between samples when checking a straight walk
  NAV_SPACING: 2.4,         // walking-grid points at most about this far apart (units)
  SLOPE_COST: 1.5,          // path cost per unit of climb, on top of the distance
  DUST_COST: 1 / 0.55,      // path cost factor on dust (walking is slower there)
  ICE_COST: 1.25,           // ...and on ice (sliding is awkward)
  PATH_CACHE: 12,           // paths remembered (the client asks for the same ones every frame)
});

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const chord2 = (ang) => { const c = 2 * Math.sin(Math.min(Math.PI, ang) / 2); return c * c; };

// ---- Compiling a world's plain description into records ------------------------------------------

function unit(v) {
  const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function crossU(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function perp(u) { return unit(crossU(u, Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])); }

/** Sets the arc fields (start a, plane normal n, e = n x a, arc angle L, end b) on a record. */
function setArc(rec, from, to) {
  const a = unit(from), b0 = unit(to);
  let n = crossU(a, b0);
  if (Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) < 1e-9) n = perp(a);
  n = unit(n);
  const e = crossU(n, a);
  const L = Math.atan2(dot3(b0, e), dot3(b0, a));
  const b = [a[0] * Math.cos(L) + e[0] * Math.sin(L), a[1] * Math.cos(L) + e[1] * Math.sin(L), a[2] * Math.cos(L) + e[2] * Math.sin(L)];
  Object.assign(rec, { ax: a[0], ay: a[1], az: a[2], nx: n[0], ny: n[1], nz: n[2], ex: e[0], ey: e[1], ez: e[2],
    bx: b[0], by: b[1], bz: b[2], L: Math.max(0, L) });
  const m = Math.max(0, L) / 2;
  return [a[0] * Math.cos(m) + e[0] * Math.sin(m), a[1] * Math.cos(m) + e[1] * Math.sin(m), a[2] * Math.cos(m) + e[2] * Math.sin(m)];
}

/** A height feature or cover object (plain description, distances in units) into a record. */
function compileFeature(f, R, cover) {
  const k = FK_BY_TYPE[f.type];
  if (k === undefined) throw new Error(`unknown terrain feature ${f.type}`);
  const rec = { k, cover: !!cover, h: 0, cx: 0, cy: 0, cz: 0, bound: 0, cosB: 1, maxH: 0 };
  let centre, bound;
  if (k === FK.PEAK || k === FK.BOULDER || k === FK.CRATER) {
    centre = unit(f.at);
    const th = f.radius / R;
    rec.px = centre[0]; rec.py = centre[1]; rec.pz = centre[2];
    rec.th = th;
    rec.kc = 1 / chord2(th);
    if (k === FK.CRATER) {
      rec.depth = f.depth; rec.rim = f.rim || 0;
      bound = th * (1 + TERRAIN.CRATER_RIM_W);
      rec.maxH = rec.rim;
    } else {
      rec.h = f.height;
      bound = th;
      rec.maxH = f.height;
    }
  } else {
    centre = setArc(rec, f.from, f.to);
    const w = (k === FK.WALL ? f.thickness / 2 : f.width) / R;
    rec.w = w;
    bound = rec.L / 2 + w;
    if (k === FK.TRENCH) { rec.depth = f.depth; rec.maxH = 0; } else { rec.h = f.height; rec.maxH = f.height; }
  }
  if (cover) bound += TERRAIN.NAV_MARGIN / R;
  rec.cx = centre[0]; rec.cy = centre[1]; rec.cz = centre[2];
  rec.bound = bound + 1e-6;
  rec.cosB = Math.cos(Math.min(Math.PI, rec.bound));
  return rec;
}

/** A zone blob (plain description) into a record. */
function compileZone(z, R) {
  const k = ZONE_BY_TYPE[z.type];
  if (k === undefined) throw new Error(`unknown zone ${z.type}`);
  const c = unit(z.at);
  const e1 = perp(c), e2 = crossU(c, e1);
  const w = z.waves || [3, 0, 5, 0];
  const rho = z.radius / R, amp = z.wobble || 0;
  const bound = rho * (1 + amp) + TERRAIN.NAV_MARGIN / R + 1e-6;
  return { k, cx: c[0], cy: c[1], cz: c[2], rho, amp, k1: w[0], p1: w[1], k2: w[2], p2: w[3],
    e1x: e1[0], e1y: e1[1], e1z: e1[2], e2x: e2[0], e2y: e2[1], e2z: e2[2], bound, cosB: Math.cos(Math.min(Math.PI, bound)) };
}

// ---- Evaluating one record --------------------------------------------------------------------------

/** Angle from an arc record's centre line (with round ends) to the unit point (x, y, z). */
function arcAngle(f, x, y, z) {
  const ua = x * f.ax + y * f.ay + z * f.az;
  const ue = x * f.ex + y * f.ey + z * f.ez;
  const phi = Math.atan2(ue, ua);
  if (phi >= 0 && phi <= f.L) return Math.asin(Math.min(1, Math.abs(x * f.nx + y * f.ny + z * f.nz)));
  const db = x * f.bx + y * f.by + z * f.bz;
  return Math.acos(Math.min(1, Math.max(ua, db)));
}

/** One feature's height at the unit point (x, y, z). */
function featureHeight(f, x, y, z) {
  if (x * f.cx + y * f.cy + z * f.cz < f.cosB) return 0;
  switch (f.k) {
    case FK.PEAK: {
      const q = (2 - 2 * (x * f.px + y * f.py + z * f.pz)) * f.kc;
      if (q >= 1) return 0;
      const t = 1 - q;
      return f.h * t * t;
    }
    case FK.BOULDER: {
      const q = (2 - 2 * (x * f.px + y * f.py + z * f.pz)) * f.kc;
      if (q >= 1) return 0;
      return f.h * (1 - q * q * q);
    }
    case FK.CRATER: {
      const q = (2 - 2 * (x * f.px + y * f.py + z * f.pz)) * f.kc;
      const s = Math.sqrt(Math.max(0, q));
      const rw = TERRAIN.CRATER_RIM_W;
      if (s >= 1 + rw) return 0;
      let v = 0;
      if (s < 1) v -= f.depth * (1 - smooth(TERRAIN.CRATER_FLOOR, 1, s));
      const d = (s - 1) / rw;
      if (d > -1 && d < 1) { const t = 1 - d * d; v += f.rim * t * t; }
      return v;
    }
    case FK.RIDGE: {
      const s = arcAngle(f, x, y, z) / f.w;
      if (s >= 1) return 0;
      const t = 1 - s * s;
      return f.h * t * t;
    }
    case FK.TRENCH: {
      const s = arcAngle(f, x, y, z) / f.w;
      if (s >= 1) return 0;
      return -f.depth * (1 - smooth(TERRAIN.TRENCH_FLOOR, 1, s));
    }
    case FK.WALL: {
      const s = arcAngle(f, x, y, z) / f.w;
      if (s >= 1) return 0;
      const s2 = s * s;
      return f.h * (1 - s2 * s2 * s2);
    }
    default: return 0;
  }
}

/** True if a cover record's footprint, grown by the angle mm, covers (x, y, z). */
function coverHas(f, x, y, z, mm) {
  if (x * f.cx + y * f.cy + z * f.cz < f.cosB) return false;
  if (f.k === FK.BOULDER) {
    const d = x * f.px + y * f.py + z * f.pz;
    return d > Math.cos(f.th + mm);
  }
  return arcAngle(f, x, y, z) < f.w + mm;
}

/** A zone's edge radius (angle) in the direction of (x, y, z), and whether the point is inside (grown by mm). */
function zoneHas(z, x, y, zz, mm) {
  const d = x * z.cx + y * z.cy + zz * z.cz;
  if (d < z.cosB) return false;
  const ang = Math.acos(Math.min(1, d));
  if (ang < z.rho * (1 - z.amp) + mm) return true;
  const az = Math.atan2(x * z.e2x + y * z.e2y + zz * z.e2z, x * z.e1x + y * z.e1y + zz * z.e1z);
  const rr = z.rho * (1 + z.amp * (0.6 * Math.sin(z.k1 * az + z.p1) + 0.4 * Math.sin(z.k2 * az + z.p2)));
  return ang < rr + mm;
}

// ---- The cell grid --------------------------------------------------------------------------------

/** The cube-map cell of a direction (any length). */
export function cellOf(x, y, z) {
  const N = TERRAIN.BIN_N;
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face, a, b;
  if (ax >= ay && ax >= az) { face = x > 0 ? 0 : 1; a = y / ax; b = z / ax; }
  else if (ay >= az) { face = y > 0 ? 2 : 3; a = x / ay; b = z / ay; }
  else { face = z > 0 ? 4 : 5; a = x / az; b = y / az; }
  let i = Math.floor((a + 1) * 0.5 * N), j = Math.floor((b + 1) * 0.5 * N);
  if (i < 0) i = 0; else if (i >= N) i = N - 1;
  if (j < 0) j = 0; else if (j >= N) j = N - 1;
  return (face * N + i) * N + j;
}

/** The unit direction of face point (a, b) on a cube face. */
function facePoint(face, a, b) {
  switch (face) {
    case 0: return unit([1, a, b]);
    case 1: return unit([-1, a, b]);
    case 2: return unit([a, 1, b]);
    case 3: return unit([a, -1, b]);
    case 4: return unit([a, b, 1]);
    default: return unit([a, b, -1]);
  }
}

/** For each cell, the records whose bounding caps reach it (flattened: start offsets and items). */
function binRecords(recs, cells) {
  const lists = cells.map(() => []);
  for (let c = 0; c < cells.length; c++) {
    const cell = cells[c];
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      const ang = Math.acos(clamp(cell.d[0] * r.cx + cell.d[1] * r.cy + cell.d[2] * r.cz, -1, 1));
      if (ang <= cell.rad + r.bound) lists[c].push(i);
    }
  }
  const start = new Int32Array(cells.length + 1);
  let n = 0;
  for (let c = 0; c < cells.length; c++) { start[c] = n; n += lists[c].length; }
  start[cells.length] = n;
  const items = new Uint16Array(Math.max(1, n));
  for (let c = 0, k = 0; c < cells.length; c++) for (const i of lists[c]) items[k++] = i;
  return { start, items };
}

/** The cells' centre directions and angular radii. */
function makeCells() {
  const N = TERRAIN.BIN_N;
  const cells = [];
  for (let face = 0; face < 6; face++) {
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const a0 = -1 + 2 * i / N, a1 = -1 + 2 * (i + 1) / N, b0 = -1 + 2 * j / N, b1 = -1 + 2 * (j + 1) / N;
        const d = facePoint(face, (a0 + a1) / 2, (b0 + b1) / 2);
        let rad = 0;
        for (const [a, b] of [[a0, b0], [a0, b1], [a1, b0], [a1, b1]]) {
          rad = Math.max(rad, Math.acos(clamp(dot3(d, facePoint(face, a, b)), -1, 1)));
        }
        cells.push({ d, rad: rad + 1e-4 });
      }
    }
  }
  return cells;
}

/**
 * Builds the terrain part of a world from its plain description (world.features, world.cover,
 * world.zones, world.radius): compiled records, the cell lists and each cell's highest possible
 * ground. Writes them onto the world under `terrain`.
 */
export function buildTerrain(world) {
  const R = world.radius;
  const feats = [];
  for (const f of world.features) feats.push(compileFeature(f, R, false));
  for (const f of world.cover) feats.push(compileFeature(f, R, true));
  const zones = world.zones.map((z) => compileZone(z, R));
  const cells = makeCells();
  const fb = binRecords(feats, cells);
  const zb = binRecords(zones, cells);
  const cellMax = new Float64Array(cells.length);
  const cellBlock = new Uint8Array(cells.length);
  let maxH = 0;
  for (let c = 0; c < cells.length; c++) {
    let m = 0;
    for (let k = fb.start[c]; k < fb.start[c + 1]; k++) {
      const f = feats[fb.items[k]];
      m += f.maxH;
      if (f.cover) cellBlock[c] = 1;
    }
    for (let k = zb.start[c]; k < zb.start[c + 1]; k++) if (zones[zb.items[k]].k === ZONE.LAVA) cellBlock[c] = 1;
    cellMax[c] = Math.min(TERRAIN.H_MAX, m);
    maxH = Math.max(maxH, cellMax[c]);
  }
  world.terrain = { feats, zones, fStart: fb.start, fItems: fb.items, zStart: zb.start, zItems: zb.items, cellMax, cellBlock, maxH, cells };
  return world.terrain;
}

// ---- Questions about the ground (no objects made) -------------------------------------------------

/** Ground height (units above the radius) at unit vector u, cover included. */
export function height(W, u) {
  return heightXYZ(W, u[0], u[1], u[2]);
}

/** height() for a unit direction given as three numbers. */
export function heightXYZ(W, x, y, z) {
  const T = W.terrain;
  const c = cellOf(x, y, z);
  const end = T.fStart[c + 1];
  let h = 0;
  for (let k = T.fStart[c]; k < end; k++) h += featureHeight(T.feats[T.fItems[k]], x, y, z);
  return h < TERRAIN.H_MIN ? TERRAIN.H_MIN : h > TERRAIN.H_MAX ? TERRAIN.H_MAX : h;
}

/** Ground height without the cover objects (the drawn landscape under them; what walkers feel). */
export function groundHeight(W, u) {
  return groundXYZ(W, u[0], u[1], u[2]);
}

/** groundHeight() for three numbers. */
export function groundXYZ(W, x, y, z) {
  const T = W.terrain;
  const c = cellOf(x, y, z);
  let h = 0;
  for (let k = T.fStart[c]; k < T.fStart[c + 1]; k++) {
    const f = T.feats[T.fItems[k]];
    if (!f.cover) h += featureHeight(f, x, y, z);
  }
  return clamp(h, TERRAIN.H_MIN, TERRAIN.H_MAX);
}

/** The highest the ground can be in the cell of direction (x, y, z) (a quick upper bound). */
export function cellMaxHeight(W, x, y, z) {
  return W.terrain.cellMax[cellOf(x, y, z)];
}

/** The zone at unit vector u: ZONE.NONE, LAVA, ICE or DUST. */
export function zoneAt(W, u) {
  return zoneXYZ(W, u[0], u[1], u[2]);
}

/** zoneAt() for three numbers. */
export function zoneXYZ(W, x, y, z) {
  const T = W.terrain;
  const c = cellOf(x, y, z);
  let best = 0;
  for (let k = T.zStart[c]; k < T.zStart[c + 1]; k++) {
    const zr = T.zones[T.zItems[k]];
    if (ZONE_PRIORITY[zr.k] > ZONE_PRIORITY[best] && zoneHas(zr, x, y, z, 0)) best = zr.k;
  }
  return best;
}

/** True if the unit point (x, y, z) is on cover or lava, grown by `margin` units. */
export function blockedXYZ(W, x, y, z, margin = 0) {
  const T = W.terrain;
  const c = cellOf(x, y, z);
  if (!T.cellBlock[c]) return false;
  const mm = margin / W.radius;
  for (let k = T.fStart[c]; k < T.fStart[c + 1]; k++) {
    const f = T.feats[T.fItems[k]];
    if (f.cover && coverHas(f, x, y, z, mm)) return true;
  }
  for (let k = T.zStart[c]; k < T.zStart[c + 1]; k++) {
    const zr = T.zones[T.zItems[k]];
    if (zr.k === ZONE.LAVA && zoneHas(zr, x, y, z, mm)) return true;
  }
  return false;
}

/** True if nobody may stand at unit vector u (cover or lava), grown by `margin` units. */
export function blockedAt(W, u, margin = 0) {
  return blockedXYZ(W, u[0], u[1], u[2], margin);
}

/** True if u stands on a cover object (not lava). */
export function onCover(W, u) {
  const T = W.terrain;
  const c = cellOf(u[0], u[1], u[2]);
  for (let k = T.fStart[c]; k < T.fStart[c + 1]; k++) {
    const f = T.feats[T.fItems[k]];
    if (f.cover && coverHas(f, u[0], u[1], u[2], 0)) return true;
  }
  return false;
}

/**
 * True if walking the great circle from unit a to unit b never touches cover or lava (grown by
 * `margin`), checked every LINE_STEP units. Makes no objects.
 */
export function lineClear(W, a, b, margin = 0) {
  const d = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1);
  const ang = Math.acos(d);
  let wx = b[0] - a[0] * d, wy = b[1] - a[1] * d, wz = b[2] - a[2] * d;
  const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
  if (wl < 1e-12) return !blockedXYZ(W, b[0], b[1], b[2], margin);
  wx /= wl; wy /= wl; wz /= wl;
  const n = Math.max(1, Math.ceil(ang * W.radius / TERRAIN.LINE_STEP));
  for (let i = 1; i <= n; i++) {
    const s = ang * i / n, cs = Math.cos(s), sn = Math.sin(s);
    if (blockedXYZ(W, a[0] * cs + wx * sn, a[1] * cs + wy * sn, a[2] * cs + wz * sn, margin)) return false;
  }
  return true;
}

/**
 * The slope (rise per unit walked) of the ground (cover left out: nobody climbs it) at unit u in
 * the unit tangent direction (dx, dy, dz); h0 is the ground height at u.
 */
export function slopeAlong(W, u, h0, dx, dy, dz) {
  const e = 0.3 / W.radius, cs = Math.cos(e), sn = Math.sin(e);
  return (groundXYZ(W, u[0] * cs + dx * sn, u[1] * cs + dy * sn, u[2] * cs + dz * sn) - h0) / 0.3;
}

/** The ground's outward normal at u (numerically), written into `out`. */
export function normalAt(W, u, out = [0, 0, 0]) {
  const R = W.radius, e = 0.15 / R;
  const ref = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const t1 = unit(crossU(u, ref)), t2 = crossU(u, t1);
  const at = (t, s) => heightXYZ(W, u[0] + t[0] * s, u[1] + t[1] * s, u[2] + t[2] * s);
  const g1 = (at(t1, e) - at(t1, -e)) / (2 * e * R), g2 = (at(t2, e) - at(t2, -e)) / (2 * e * R);
  const n = unit([u[0] - t1[0] * g1 - t2[0] * g2, u[1] - t1[1] * g1 - t2[1] * g2, u[2] - t1[2] * g1 - t2[2] * g2]);
  out[0] = n[0]; out[1] = n[1]; out[2] = n[2];
  return out;
}

/**
 * The nearest point to u where one may stand (not cover or lava, grown by `margin` units), as a
 * new unit vector: u itself if it is free. Searched in rings 0.12 units apart.
 */
export function freePoint(W, u, margin = 0) {
  if (!blockedXYZ(W, u[0], u[1], u[2], margin)) return [u[0], u[1], u[2]];
  const e1 = perp(u), e2 = crossU(u, e1);
  for (let k = 1; k <= 120; k++) {
    const ang = k * 0.12 / W.radius, cs = Math.cos(ang), sn = Math.sin(ang);
    const n = 12 + k;
    for (let j = 0; j < n; j++) {
      const ph = 2 * Math.PI * j / n, c1 = Math.cos(ph) * sn, c2 = Math.sin(ph) * sn;
      const x = u[0] * cs + e1[0] * c1 + e2[0] * c2, y = u[1] * cs + e1[1] * c1 + e2[1] * c2, z = u[2] * cs + e1[2] * c1 + e2[2] * c2;
      if (!blockedXYZ(W, x, y, z, margin)) return unit([x, y, z]);
    }
  }
  const nav = W.nav;
  const i = nav ? nav.mainNode : 0;
  return nav ? [nav.pos[i * 3], nav.pos[i * 3 + 1], nav.pos[i * 3 + 2]] : [u[0], u[1], u[2]];
}

// ---- The walking grid --------------------------------------------------------------------------------

/** A subdivided icosahedron: unit vertex positions and each vertex's neighbours. */
export function icosphere(sub) {
  const t = (1 + Math.sqrt(5)) / 2;
  const verts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) {
    const mid = new Map();
    const midOf = (a, b) => {
      const key = a < b ? a * 100000 + b : b * 100000 + a;
      let m = mid.get(key);
      if (m === undefined) {
        m = verts.length;
        verts.push(unit([verts[a][0] + verts[b][0], verts[a][1] + verts[b][1], verts[a][2] + verts[b][2]]));
        mid.set(key, m);
      }
      return m;
    };
    const next = [];
    for (const [a, b, c] of faces) {
      const ab = midOf(a, b), bc = midOf(b, c), ca = midOf(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const n = verts.length;
  const nb = Array.from({ length: n }, () => new Set());
  for (const [a, b, c] of faces) { nb[a].add(b); nb[a].add(c); nb[b].add(a); nb[b].add(c); nb[c].add(a); nb[c].add(b); }
  const pos = new Float64Array(n * 3);
  verts.forEach((v, i) => { pos[i * 3] = v[0]; pos[i * 3 + 1] = v[1]; pos[i * 3 + 2] = v[2]; });
  const nbStart = new Int32Array(n + 1);
  let k = 0;
  for (let i = 0; i < n; i++) { nbStart[i] = k; k += nb[i].size; }
  nbStart[n] = k;
  const nbList = new Int32Array(k);
  for (let i = 0, j = 0; i < n; i++) for (const m of [...nb[i]].sort((x, y) => x - y)) nbList[j++] = m;
  return { n, pos, nbStart, nbList, faces };
}

/** Node i's position as a new array. */
const nodeVec = (nav, i) => [nav.pos[i * 3], nav.pos[i * 3 + 1], nav.pos[i * 3 + 2]];

/** The path-cost factor of the ground at unit u (dust and ice are slow). */
function zoneCost(W, u) {
  const z = zoneAt(W, u);
  return z === ZONE.DUST ? TERRAIN.DUST_COST : z === ZONE.ICE ? TERRAIN.ICE_COST : 1;
}

/**
 * Builds a world's walking grid: icosphere points about NAV_SPACING apart, which of them are free
 * (clear of cover and lava by NAV_MARGIN), which edges can be walked straight, their costs
 * (distance, climbing, dust, ice), and the connected regions (the largest is the main one).
 */
export function buildNav(W) {
  const R = W.radius;
  let sub = 3;
  while (sub < 4 && 1.107 * R / 2 ** sub > TERRAIN.NAV_SPACING) sub++;
  const g = icosphere(sub);
  const n = g.n;
  const free = new Uint8Array(n);
  const hgt = new Float64Array(n);
  const zc = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = nodeVec(g, i);
    free[i] = blockedAt(W, v, TERRAIN.NAV_MARGIN) ? 0 : 1;
    hgt[i] = height(W, v);
    zc[i] = zoneCost(W, v);
  }
  const cost = new Float64Array(g.nbList.length).fill(Infinity);
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    const a = nodeVec(g, i);
    for (let k = g.nbStart[i]; k < g.nbStart[i + 1]; k++) {
      const j = g.nbList[k];
      if (!free[j]) continue;
      if (j < i) { // symmetric: copy the cost worked out from the other end
        for (let m = g.nbStart[j]; m < g.nbStart[j + 1]; m++) if (g.nbList[m] === i) cost[k] = cost[m];
        continue;
      }
      const b = nodeVec(g, j);
      if (!lineClear(W, a, b, TERRAIN.NAV_MARGIN)) continue;
      const len = Math.acos(clamp(dot3(a, b), -1, 1)) * R;
      const mid = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
      const hm = height(W, mid);
      const climb = Math.abs(hm - hgt[i]) + Math.abs(hgt[j] - hm);
      cost[k] = (len + TERRAIN.SLOPE_COST * climb) * (zc[i] + zc[j] + 2 * zoneCost(W, mid)) / 4;
    }
  }
  // Connected regions over walkable edges.
  const comp = new Int32Array(n).fill(-1);
  const sizes = [];
  for (let s = 0; s < n; s++) {
    if (!free[s] || comp[s] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [s];
    comp[s] = id;
    while (stack.length) {
      const i = stack.pop();
      size++;
      for (let k = g.nbStart[i]; k < g.nbStart[i + 1]; k++) {
        const j = g.nbList[k];
        if (cost[k] < Infinity && comp[j] < 0) { comp[j] = id; stack.push(j); }
      }
    }
    sizes.push(size);
  }
  let main = 0;
  for (let c = 1; c < sizes.length; c++) if (sizes[c] > sizes[main]) main = c;
  let freeCount = 0;
  for (let i = 0; i < n; i++) freeCount += free[i];
  let mainNode = 0;
  for (let i = 0; i < n; i++) if (comp[i] === main) { mainNode = i; break; }
  // Each cell's nearest grid point (a start for the nearest-point search).
  const cells = W.terrain.cells;
  const cellNode = new Int32Array(cells.length);
  let guess = 0;
  for (let c = 0; c < cells.length; c++) {
    // Greedy walk from the last cell's answer (neighbouring cells are close together).
    const d0 = cells[c].d;
    let i = guess, bd = d0[0] * g.pos[i * 3] + d0[1] * g.pos[i * 3 + 1] + d0[2] * g.pos[i * 3 + 2];
    for (let moved = true; moved;) {
      moved = false;
      for (let k = g.nbStart[i]; k < g.nbStart[i + 1]; k++) {
        const j = g.nbList[k];
        const d = d0[0] * g.pos[j * 3] + d0[1] * g.pos[j * 3 + 1] + d0[2] * g.pos[j * 3 + 2];
        if (d > bd) { bd = d; i = j; moved = true; }
      }
    }
    cellNode[c] = i;
    guess = i;
  }
  W.nav = { n, sub, pos: g.pos, nbStart: g.nbStart, nbList: g.nbList, cost, free, comp, mainComp: main, mainSize: sizes[main] || 0,
    freeCount, mainNode, cellNode, height: hgt, spacing: 1.107 * R / 2 ** sub };
  return W.nav;
}

/** The grid point nearest to unit u (greedy walk from the cell's guess). */
export function nearestNode(W, u) {
  const nav = W.nav, p = nav.pos;
  let i = nav.cellNode[cellOf(u[0], u[1], u[2])];
  let bd = u[0] * p[i * 3] + u[1] * p[i * 3 + 1] + u[2] * p[i * 3 + 2];
  for (let moved = true; moved;) {
    moved = false;
    for (let k = nav.nbStart[i]; k < nav.nbStart[i + 1]; k++) {
      const j = nav.nbList[k];
      const d = u[0] * p[j * 3] + u[1] * p[j * 3 + 1] + u[2] * p[j * 3 + 2];
      if (d > bd) { bd = d; i = j; moved = true; }
    }
  }
  return i;
}

// Scratch space for path finding, reused between calls (sized for the largest grid seen).
const PF = { n: 0, g: null, prev: null, closed: null, goal: null, stamp: null, stampN: 0, hf: null, hn: null, hs: 0, list: null };
function pfScratch(n) {
  if (PF.n >= n) return PF;
  PF.n = n;
  PF.g = new Float64Array(n); PF.prev = new Int32Array(n); PF.closed = new Uint8Array(n); PF.goal = new Float64Array(n);
  PF.stamp = new Uint32Array(n); PF.stampN = 0;
  PF.hf = new Float64Array(n * 8); PF.hn = new Int32Array(n * 8);
  PF.list = new Int32Array(n);
  return PF;
}

/** Free grid points near unit u (up to `rings` steps of neighbours) that u can walk straight to. */
function linkNodes(W, u, rings, toward) {
  const nav = W.nav, S = pfScratch(nav.n);
  const stampN = ++S.stampN;
  const list = S.list;
  let n = 0;
  list[n++] = nearestNode(W, u);
  S.stamp[list[0]] = stampN;
  let from = 0;
  for (let r = 0; r < rings; r++) {
    const to = n;
    for (let q = from; q < to; q++) {
      const i = list[q];
      for (let k = nav.nbStart[i]; k < nav.nbStart[i + 1]; k++) {
        const j = nav.nbList[k];
        if (S.stamp[j] !== stampN) { S.stamp[j] = stampN; list[n++] = j; }
      }
    }
    from = to;
  }
  const out = [];
  for (let q = 0; q < n; q++) {
    const i = list[q];
    if (!nav.free[i]) continue;
    const v = nodeVec(nav, i);
    if (toward ? lineClear(W, v, u, 0.05) : lineClear(W, u, v, 0.05)) out.push(i);
  }
  return out;
}

/** The binary heap of (f, node) in the scratch space. */
function heapPush(S, f, i) {
  let k = S.hs++;
  const hf = S.hf, hn = S.hn;
  while (k > 0) {
    const p = (k - 1) >> 1;
    if (hf[p] <= f) break;
    hf[k] = hf[p]; hn[k] = hn[p]; k = p;
  }
  hf[k] = f; hn[k] = i;
}
function heapPop(S) {
  const hf = S.hf, hn = S.hn;
  const top = hn[0];
  const n = --S.hs;
  const f = hf[n], i = hn[n];
  let k = 0;
  for (;;) {
    const l = 2 * k + 1;
    if (l >= n) break;
    const c = l + 1 < n && hf[l + 1] < hf[l] ? l + 1 : l;
    if (hf[c] >= f) break;
    hf[k] = hf[c]; hn[k] = hn[c]; k = c;
  }
  hf[k] = f; hn[k] = i;
  return top;
}

/** Arc distance in units between unit u and grid point i. */
function arcTo(W, u, i) {
  const p = W.nav.pos;
  return Math.acos(clamp(u[0] * p[i * 3] + u[1] * p[i * 3 + 1] + u[2] * p[i * 3 + 2], -1, 1)) * W.radius;
}

const pathCache = [];

/**
 * A walking path from unit `from` to unit `to` (which should be free ground): an array of unit
 * waypoints ending with `to`. A straight walk when that is clear; otherwise A* over the walking
 * grid, then shortened by skipping waypoints that can be walked past in a straight line. If no
 * path exists, the straight line (the walker then slides along what is in the way). The result
 * is shared (cached): do not change it.
 */
export function findPath(W, from, to) {
  for (const e of pathCache) {
    if (e.W === W && e.f0 === from[0] && e.f1 === from[1] && e.f2 === from[2] && e.t0 === to[0] && e.t1 === to[1] && e.t2 === to[2]) return e.path;
  }
  const path = computePath(W, from, to);
  if (pathCache.length >= TERRAIN.PATH_CACHE) pathCache.shift();
  pathCache.push({ W, f0: from[0], f1: from[1], f2: from[2], t0: to[0], t1: to[1], t2: to[2], path });
  return path;
}

function computePath(W, from, to0) {
  const tl = Math.sqrt(to0[0] * to0[0] + to0[1] * to0[1] + to0[2] * to0[2]) || 1;
  const to = [to0[0] / tl, to0[1] / tl, to0[2] / tl];
  const direct = [to];
  if (!W.nav || lineClear(W, from, to, 0.25)) return direct;
  // Starting or ending right beside cover or lava: a straight line that only grazes it will do.
  const nearEdge = blockedXYZ(W, from[0], from[1], from[2], 0.3) || blockedXYZ(W, to[0], to[1], to[2], 0.3);
  if (nearEdge && lineClear(W, from, to, 0.05)) return direct;
  const nav = W.nav, n = nav.n;
  let starts = linkNodes(W, from, 2, false);
  if (!starts.length) starts = linkNodes(W, from, 4, false);
  let goals = linkNodes(W, to, 2, true);
  if (!goals.length) goals = linkNodes(W, to, 4, true);
  if (!starts.length || !goals.length) return direct;
  const S = pfScratch(n);
  const goalExtra = S.goal, g = S.g, prev = S.prev, closed = S.closed;
  goalExtra.fill(-1, 0, n); g.fill(Infinity, 0, n); prev.fill(-1, 0, n); closed.fill(0, 0, n);
  for (const i of goals) goalExtra[i] = arcTo(W, to, i);
  S.hs = 0;
  const cap = S.hf.length - 8;
  for (const i of starts) { g[i] = arcTo(W, from, i); heapPush(S, g[i] + arcTo(W, to, i), i); }
  let best = Infinity, bestNode = -1;
  while (S.hs > 0) {
    if (S.hf[0] >= best) break;
    const i = heapPop(S);
    if (closed[i]) continue;
    closed[i] = 1;
    if (goalExtra[i] >= 0 && g[i] + goalExtra[i] < best) { best = g[i] + goalExtra[i]; bestNode = i; }
    for (let k = nav.nbStart[i]; k < nav.nbStart[i + 1]; k++) {
      const c = nav.cost[k];
      if (c === Infinity) continue;
      const j = nav.nbList[k];
      const ng = g[i] + c;
      if (ng < g[j] && S.hs < cap) { g[j] = ng; prev[j] = i; heapPush(S, ng + arcTo(W, to, j), j); }
    }
  }
  if (bestNode < 0) return direct;
  const nodes = [];
  for (let i = bestNode; i >= 0; i = prev[i]) nodes.push(i);
  nodes.reverse();
  // Shorten: from each point, jump to the furthest later point reachable in a straight line.
  const pts = [from, ...nodes.map((i) => nodeVec(nav, i)), to];
  const out = [];
  let i = 0;
  while (i < pts.length - 1) {
    let j = Math.min(pts.length - 1, i + 14);
    while (j > i + 1 && !lineClear(W, pts[i], pts[j], j === pts.length - 1 || i === 0 ? 0.1 : 0.25)) j--;
    out.push(pts[j]);
    i = j;
  }
  return out;
}

/** True if unit u is in (or next to) the main walkable region of the grid. */
export function onMainRegion(W, u) {
  const nav = W.nav;
  if (!nav) return true;
  const i = nearestNode(W, u);
  if (nav.comp[i] === nav.mainComp) return true;
  for (let k = nav.nbStart[i]; k < nav.nbStart[i + 1]; k++) if (nav.comp[nav.nbList[k]] === nav.mainComp) return true;
  return false;
}

/** The share of the sphere's area where the zone of kind `k` is (estimated on the grid points). */
export function zoneShare(W, k) {
  const g = icosphere(4);
  let c = 0;
  for (let i = 0; i < g.n; i++) if (zoneAt(W, nodeVec(g, i)) === k) c++;
  return c / g.n;
}

/** Ground radius at unit u plus `lift`: where to put things that stand on the ground. */
export const surfaceRadius = (W, u, lift = 0) => W.radius + height(W, u) + lift;

