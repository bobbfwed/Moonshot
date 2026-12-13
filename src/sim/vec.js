// Small maths helpers for the simulation: a seeded random number generator and 3-vector
// operations on plain [x, y, z] arrays. Nothing here reads the clock or Math.random, so the
// simulation stays deterministic.
import { C } from './constants.js';

/** Next random number in [0, 1) from any object carrying an unsigned 32-bit `rng` field (mulberry32). */
export function rand(holder) {
  holder.rng = (holder.rng + 0x6D2B79F5) >>> 0;
  let t = holder.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** A normally distributed random number (mean 0, sd 1). */
export function randGauss(holder) {
  const u = Math.max(1e-9, rand(holder));
  const v = rand(holder);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** A random unit vector, uniform over the sphere. */
export function randUnit(holder) {
  const z = 2 * rand(holder) - 1;
  const phi = 2 * Math.PI * rand(holder);
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = (a) => Math.sqrt(dot(a, a));
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Cross product a x b. */
export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** a scaled to length 1 (or [0, 0, 0] if it has no length). */
export function norm(a) {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

/** Distance between two points. */
export function dist(a, b) {
  const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
}

/** True if `a` is an array whose first three entries are finite numbers. */
export function finite3(a) {
  return Array.isArray(a) && a.length >= 3 &&
    Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);
}

/** Any unit vector perpendicular to unit vector u. */
export function anyPerp(u) {
  const ref = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return norm(cross(u, ref));
}

/** Unit tangent at u (unit) pointing along the great circle toward unit b. */
export function tangentToward(u, b) {
  const d = dot(u, b);
  const w = [b[0] - u[0] * d, b[1] - u[1] * d, b[2] - u[2] * d];
  return len(w) > 1e-9 ? norm(w) : anyPerp(u);
}

/** A vector projected onto the tangent plane at unit u, normalised. */
export function tangentOf(u, v) {
  const d = dot(u, v);
  return norm([v[0] - u[0] * d, v[1] - u[1] * d, v[2] - u[2] * d]);
}

/** Moves unit u along unit tangent w by an arc angle s. Returns [u', w']. */
export function slide(u, w, s) {
  const c = Math.cos(s), sn = Math.sin(s);
  const u2 = norm([u[0] * c + w[0] * sn, u[1] * c + w[1] * sn, u[2] * c + w[2] * sn]);
  const w2 = norm([w[0] * c - u[0] * sn, w[1] * c - u[1] * sn, w[2] * c - u[2] * sn]);
  return [u2, w2];
}

/** Great-circle distance between two unit vectors on a sphere of radius R (in units). */
export function surfaceDist(a, b, R = C.R) {
  return R * Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
}

/**
 * Walks unit vector `u` toward unit vector `target` by an arc angle (radians), in place and
 * without making new arrays (clients call it every frame). Returns true if it arrived, in which
 * case `u` equals `target`. The host walks step by step with slide(); this is the same great
 * circle in one go.
 */
export function walkToward(u, target, angle) {
  const d = Math.max(-1, Math.min(1, u[0] * target[0] + u[1] * target[1] + u[2] * target[2]));
  const ang = Math.acos(d);
  if (ang <= angle + 1e-12) {
    u[0] = target[0]; u[1] = target[1]; u[2] = target[2];
    return true;
  }
  let wx = target[0] - u[0] * d, wy = target[1] - u[1] * d, wz = target[2] - u[2] * d;
  const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
  if (wl < 1e-9) return false; // exactly opposite: no defined direction (the host never asks this)
  wx /= wl; wy /= wl; wz /= wl;
  const c = Math.cos(angle), s = Math.sin(angle);
  const x = u[0] * c + wx * s, y = u[1] * c + wy * s, z = u[2] * c + wz * s;
  const l = Math.sqrt(x * x + y * y + z * z);
  u[0] = x / l; u[1] = y / l; u[2] = z / l;
  return false;
}

/** Writes the unit tangent at u toward target into `out` (no new arrays); false if undefined. */
export function tangentInto(u, target, out) {
  const d = u[0] * target[0] + u[1] * target[1] + u[2] * target[2];
  const x = target[0] - u[0] * d, y = target[1] - u[1] * d, z = target[2] - u[2] * d;
  const l = Math.sqrt(x * x + y * y + z * z);
  if (l < 1e-9) return false;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return true;
}

/** Writes normalise(a + b) into `out` (no new arrays). */
export function addNormInto(a, b, out) {
  const x = a[0] + b[0], y = a[1] + b[1], z = a[2] + b[2];
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return out;
}
