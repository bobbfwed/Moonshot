// Whether a point, and a player's body, can truly be seen from the camera (0.0.11). The names over
// other players (src/ui/names.js) must never give away a hidden player: a name shows only while
// most of the player's body is in sight, not behind the world's horizon, a mountain, a crater's rim
// or cover. Cover (boulders, walls) is part of the world's height function (src/sim/terrain.js), so
// one test covers it all: the straight line from the camera to the point must stay above the ground
// everywhere along it. Only the part of the line low enough to meet the highest ground the world has
// is sampled, so a test is a few dozen height lookups at most. A world with a moon also has the moon
// in the way now and then. Pure and allocation-free (no three.js), so the tests run it in Node.
import { heightXYZ, TERRAIN } from '../sim/index.js';

/** Line of sight tuning (units). */
export const SIGHT = Object.freeze({
  STEP: 0.2,              // between samples along the line (the thinnest wall is wider than this)
  NEAR: 0.35,             // the first stretch from the point is not tested: the ground it stands on
  MAX_SAMPLES: 400,
  // The points tested on a body, above its feet: feet (just above the ground), middle, head. A body
  // is in sight when at least NEED of them are.
  BODY: [0.2, 0.7, 1.3],
  NEED: 2,
});

/**
 * True if the straight line from the camera (cx, cy, cz) to the point (px, py, pz) stays above the
 * ground (cover included) and, with a moon given ({ x, y, z, r }), clear of it.
 */
export function lineOfSight(W, cx, cy, cz, px, py, pz, moon = null) {
  const dx = cx - px, dy = cy - py, dz = cz - pz;
  const L = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (L < 1e-9) return true;
  const ux = dx / L, uy = dy / L, uz = dz / L;
  if (moon && segmentMeetsSphere(px, py, pz, ux, uy, uz, L, moon.x, moon.y, moon.z, moon.r)) return false;
  // Along the line Q(s) = P + s u, the distance from the world's centre is lowest in one place: the
  // ground can only be met where it is under the world's highest possible ground.
  const top = W.radius + (W.terrain ? W.terrain.maxH : TERRAIN.H_MAX) + 0.01;
  const b = px * ux + py * uy + pz * uz;
  const c = px * px + py * py + pz * pz - top * top;
  const disc = b * b - c;
  if (disc <= 0) return true;
  const root = Math.sqrt(disc);
  const s0 = Math.max(SIGHT.NEAR, -b - root), s1 = Math.min(L, -b + root);
  if (s1 <= s0) return true;
  const n = Math.max(1, Math.min(SIGHT.MAX_SAMPLES, Math.ceil((s1 - s0) / SIGHT.STEP)));
  const floor = W.radius + TERRAIN.H_MIN;
  for (let i = 0; i <= n; i++) {
    const s = s0 + (s1 - s0) * i / n;
    const x = px + ux * s, y = py + uy * s, z = pz + uz * s;
    const r = Math.sqrt(x * x + y * y + z * z);
    if (r <= floor) return false; // inside the world wherever this is
    if (r < W.radius + heightXYZ(W, x / r, y / r, z / r)) return false;
  }
  return true;
}

/** True if the segment from P along unit u for length L passes within r of the centre (mx, my, mz). */
function segmentMeetsSphere(px, py, pz, ux, uy, uz, L, mx, my, mz, r) {
  const wx = mx - px, wy = my - py, wz = mz - pz;
  const t = Math.max(0, Math.min(L, wx * ux + wy * uy + wz * uz));
  const qx = px + ux * t - mx, qy = py + uy * t - my, qz = pz + uz * t - mz;
  return qx * qx + qy * qy + qz * qz < r * r;
}

/**
 * True if most of a body standing at unit u (its feet `alt` above the ground: in the air) is in sight
 * from the camera (cx, cy, cz): at least SIGHT.NEED of the SIGHT.BODY points are on screen
 * (`onScreen(x, y, z)`, if given: true when the point is in front of the camera and inside the
 * picture) and in the line of sight. Stops as soon as the answer is known.
 */
export function bodyInSight(W, cx, cy, cz, u, alt, onScreen = null, moon = null) {
  const g = W.radius + heightXYZ(W, u[0], u[1], u[2]) + (alt > 0 ? alt : 0);
  const pts = SIGHT.BODY, need = SIGHT.NEED;
  let seen = 0, missed = 0;
  for (let k = 0; k < pts.length; k++) {
    const r = g + pts[k];
    const px = u[0] * r, py = u[1] * r, pz = u[2] * r;
    const ok = (!onScreen || onScreen(px, py, pz)) && lineOfSight(W, cx, cy, cz, px, py, pz, moon);
    if (ok) { if (++seen >= need) return true; } else if (++missed > pts.length - need) return false;
  }
  return false;
}
