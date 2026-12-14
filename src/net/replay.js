// Keeping the pictures for the highlights, and playing them back (0.1.00). Each page keeps the snapshots
// it was sent over the last RP.RING_S seconds in a ring, and pins those inside every clip the host marks
// (src/net/highlights.js), so they outlive the ring: at most RP.KEEP clips of a round, the lowest scored
// going when a better one comes. That bounds the memory whatever the length of the round or the match:
// RP.RING_CAP snapshots in the ring plus RP.KEEP x RP.PIN_CAP pinned (references to the same arrays the
// connection made; nothing is copied). At a round's end the reel's clips are played from them through a
// separate playback view, never the live one: the live client's view, clock and prediction are untouched
// and go on receiving (the warning of 0.0.07: a clock left behind drew the player racing).
// Pure (no page, no clock): the client feeds the store, the page plays; the tests run both in Node.
//
//   const st = createReplayStore()
//   storeAdd(st, matchNo, tick, snap)      a snapshot arrived (the client calls it; a new match forgets everything)
//   storeMark(st, clip, round)             the host marked a clip: its snapshots are pinned
//   storeCollect(st, f, l, out) -> n       the snapshots for steps f..l, in order, into out { t: [], s: [] }:
//                                          0 if they do not cover it (joined late, a gap, a skip, a new host)
//   storeReset(st, matchNo)                forgets everything (a new room, a new match)
//   storeStats(st, bytes)                  what is kept (with bytes: the JSON size of every snapshot kept)
//   const pb = createPlayback()            pb.view is what the renderer draws during a replay
//   pb.start(list, n, rules, tag)          a clip's snapshots (from storeCollect); tag changes the view's
//                                          `jumps` so the renderer drops its rock trails
//   pb.seek(T)                             brings the view to host time T (s): players interpolated between
//                                          the snapshots around it, rocks carried forward from the one before
//                                          it with the simulation's own integrator (advanceRocks), as in live play
import { C, createView, applySnapshot, advanceRocks, worldOfRules, handRadius, P_FIELDS, PF, S_FIELDS } from '../sim/index.js';
import { CL } from './highlights.js';

/** Tuning (seconds unless named). */
export const RP = Object.freeze({
  RING_S: 12,             // the ring keeps the last this many seconds of snapshots...
  RING_CAP: 200,          // ...and never more than this many (15 a second)
  KEEP: 8,                // clips pinned at most (the best scored of the round)
  PIN_CAP: 80,            // snapshots a pinned clip holds at most (4.5 s at 15 a second, and its edges)
  EDGE: 8,                // a clip keeps the snapshot just outside each end (steps; the host sends one every 8)
  COVER: 12,              // a clip is played only if its first snapshot is this close to its start, its last to its end (steps)...
  GAP_S: 0.6,             // ...and no two snapshots in it are further apart than this
});

const RING_T = Math.round(RP.RING_S / C.DT);

/** A new store (a page keeps one, passed to every client session it makes, so a new host keeps the pictures). */
export function createReplayStore() {
  const st = {
    n: -1,
    ringT: new Float64Array(RP.RING_CAP), ringS: new Array(RP.RING_CAP).fill(null), ringN: 0,
    pins: [],
    round: 0,
    stats: { added: 0, marks: 0, kept: 0, replaced: 0 },
  };
  for (let i = 0; i < RP.KEEP; i++) st.pins.push({ used: false, clip: null, round: 0, t: new Float64Array(RP.PIN_CAP), s: new Array(RP.PIN_CAP).fill(null), n: 0 });
  return st;
}

/** Forgets everything (a new room, or a new match). */
export function storeReset(st, matchNo = -1) {
  st.n = matchNo;
  st.ringN = 0;
  st.ringS.fill(null);
  st.round = 0;
  for (const p of st.pins) freePin(p);
}

function freePin(p) {
  p.used = false; p.clip = null; p.n = 0;
  p.s.fill(null);
}

/** Inserts (tick, snap) into sorted arrays t/s of length n (capacity cap); returns the new length (a duplicate is not added). */
function insert(t, s, n, cap, tick, snap) {
  let i = n;
  while (i > 0 && t[i - 1] > tick) i--;
  if (i > 0 && t[i - 1] === tick) return n;
  if (n >= cap) {
    if (i === 0) return n; // older than everything in a full list
    // Full: the oldest goes.
    for (let k = 1; k < n; k++) { t[k - 1] = t[k]; s[k - 1] = s[k]; }
    n--; i--;
  }
  for (let k = n; k > i; k--) { t[k] = t[k - 1]; s[k] = s[k - 1]; }
  t[i] = tick; s[i] = snap;
  return n + 1;
}

/** A snapshot arrived (match number, host step, the checked snapshot array). */
export function storeAdd(st, matchNo, tick, snap) {
  if (matchNo !== st.n) storeReset(st, matchNo);
  st.stats.added++;
  // The ring: the last RP.RING_S seconds.
  const newest = st.ringN ? Math.max(st.ringT[st.ringN - 1], tick) : tick;
  let drop = 0;
  while (drop < st.ringN && st.ringT[drop] < newest - RING_T) drop++;
  if (drop) {
    for (let k = drop; k < st.ringN; k++) { st.ringT[k - drop] = st.ringT[k]; st.ringS[k - drop] = st.ringS[k]; }
    for (let k = st.ringN - drop; k < st.ringN; k++) st.ringS[k] = null;
    st.ringN -= drop;
  }
  if (tick >= newest - RING_T) st.ringN = insert(st.ringT, st.ringS, st.ringN, RP.RING_CAP, tick, snap);
  // The pinned clips this snapshot belongs to.
  for (const p of st.pins) {
    if (!p.used || tick < p.clip[CL.F] - RP.EDGE || tick > p.clip[CL.L] + RP.EDGE) continue;
    p.n = insert(p.t, p.s, p.n, RP.PIN_CAP, tick, snap);
  }
}

/** The host marked a clip (round: the round it belongs to): its snapshots are pinned (see the top of this file). */
export function storeMark(st, clip, round) {
  st.stats.marks++;
  // A new round: the last round's clips are done with (its reel has been played).
  if (round > st.round) {
    for (const p of st.pins) if (p.used && p.round < round) freePin(p);
    st.round = round;
  }
  let slot = null, low = null;
  for (const p of st.pins) {
    if (p.used && p.clip[CL.ID] === clip[CL.ID]) return true;
    if (!p.used) { if (!slot) slot = p; } else if (!low || p.clip[CL.S] < low.clip[CL.S]) low = p;
  }
  if (!slot) {
    if (!low || clip[CL.S] <= low.clip[CL.S]) return false;
    freePin(low);
    slot = low;
    st.stats.replaced++;
  }
  slot.used = true; slot.clip = clip; slot.round = round; slot.n = 0;
  for (let k = 0; k < st.ringN; k++) {
    const tk = st.ringT[k];
    if (tk >= clip[CL.F] - RP.EDGE && tk <= clip[CL.L] + RP.EDGE) slot.n = insert(slot.t, slot.s, slot.n, RP.PIN_CAP, tk, st.ringS[k]);
  }
  st.stats.kept++;
  return true;
}

/**
 * The snapshots for steps f..l (with the one just outside each end), in order, from the pinned clips and
 * the ring, into out = { t: [], s: [] }. Returns how many, or 0 if they do not cover the clip: the first must
 * be at most RP.COVER steps after f, the last at most RP.COVER before l, and none more than RP.GAP_S apart
 * (a page that joined late, missed the start, lost its pictures to a skip or a new host leaves the clip out).
 */
export function storeCollect(st, f, l, out) {
  out.t.length = 0; out.s.length = 0;
  const lo = f - RP.EDGE, hi = l + RP.EDGE;
  const add = (tk, s) => { if (tk >= lo && tk <= hi && s) { out.t.push(tk); out.s.push(s); } };
  for (const p of st.pins) if (p.used) for (let k = 0; k < p.n; k++) add(p.t[k], p.s[k]);
  for (let k = 0; k < st.ringN; k++) add(st.ringT[k], st.ringS[k]);
  // In order, each step once.
  const idx = out.t.map((_, i) => i).sort((a, b) => out.t[a] - out.t[b]);
  const t = [], s = [];
  for (const i of idx) if (!t.length || t[t.length - 1] !== out.t[i]) { t.push(out.t[i]); s.push(out.s[i]); }
  out.t = t; out.s = s;
  const n = t.length;
  if (n < 2 || t[0] > f + RP.COVER || t[n - 1] < l - RP.COVER) return 0;
  const gap = Math.round(RP.GAP_S / C.DT);
  for (let k = 1; k < n; k++) if (t[k] - t[k - 1] > gap) return 0;
  return n;
}

/** What is kept: snapshots in the ring, pinned references, distinct snapshots; with `bytes`, their JSON size. */
export function storeStats(st, bytes = false) {
  const seen = new Set();
  for (let k = 0; k < st.ringN; k++) seen.add(st.ringS[k]);
  let pinned = 0, clips = 0;
  for (const p of st.pins) if (p.used) { clips++; pinned += p.n; for (let k = 0; k < p.n; k++) seen.add(p.s[k]); }
  let size = 0;
  if (bytes) for (const s of seen) size += JSON.stringify(s).length;
  return { ring: st.ringN, clips, pinned, distinct: seen.size, bytes: size, ...st.stats };
}

// ---- Playing back ---------------------------------------------------------------------------------

/** A snapshot player entry's feet height above the ground (0 on the ground). */
function entryAlt(e) {
  const f = e[0];
  if (!(f & PF.AIR)) return 0;
  return e[P_FIELDS.T + (f & PF.TARGET ? 3 : 0) + (f & PF.POWER ? 1 : 0)];
}

/** A playback view and its player (see the top of this file). Nothing is made per frame. */
export function createPlayback() {
  const model = createView();
  const view = {
    tick: 0, t: 0, time: 0, rockT: 0, phase: 'play', phaseEndTick: 0, round: 0, playStartTick: 0, winners: [], matchWinners: [], endReason: '',
    sudden: false, players: model.players, rocks: [], frags: [], stats: null, rules: null, handoffs: [], jumps: -1, ready: true, hold: 0,
    skipping: false, mySeat: -1, replay: true,
  };
  const cur = { list: null, n: 0, j: -1, modelT: 0, W: null };

  /** The drawn rocks: the rocks, then the splitters' parts (as the live client lists them). */
  function syncRocks() {
    const want = model.rocks.length + model.frags.length;
    if (view.rocks.length === want && view.rocks[0] === model.rocks[0]) return;
    view.rocks.length = 0;
    for (const r of model.rocks) view.rocks.push(r);
    for (const f of model.frags) view.rocks.push(f);
  }

  return {
    view,
    /** Starts a clip: its snapshots (t: steps, s: snapshots, n of them), the match's rules, a tag for the trails. */
    start(list, n, rules, tag) {
      cur.list = list; cur.n = n; cur.j = -1;
      cur.W = worldOfRules(rules);
      view.rules = rules;
      view.jumps = tag;
      model.rules = rules;
    },
    /** Brings the view to host time T (s). */
    seek(T) {
      const L = cur.list, n = cur.n, W = cur.W;
      if (!L || !n) return;
      let j = cur.j < 0 ? 0 : cur.j;
      while (j + 1 < n && L.t[j + 1] * C.DT <= T) j++;
      while (j > 0 && L.t[j] * C.DT > T) j--;
      if (j !== cur.j) {
        applySnapshot(model, L.s[j], W);
        cur.j = j;
        cur.modelT = L.t[j] * C.DT;
        view.players = model.players;
        syncRocks();
      }
      // Players: between the snapshots around T (held still past the last).
      const t0 = L.t[j] * C.DT, s0 = L.s[j][S_FIELDS.PLAYERS];
      const s1 = j + 1 < n ? L.s[j + 1][S_FIELDS.PLAYERS] : null;
      const a = s1 ? Math.max(0, Math.min(1, (T - t0) / ((L.t[j + 1] - L.t[j]) * C.DT))) : 0;
      const U = P_FIELDS.U, F = P_FIELDS.F;
      for (let i = 0; i < model.players.length; i++) {
        const pl = model.players[i], e0 = s0[i], e1 = s1 ? s1[i] : null;
        if (!e0) continue;
        if (e1) {
          let x = e0[U] + (e1[U] - e0[U]) * a, y = e0[U + 1] + (e1[U + 1] - e0[U + 1]) * a, z = e0[U + 2] + (e1[U + 2] - e0[U + 2]) * a;
          const l = Math.hypot(x, y, z) || 1;
          pl.u[0] = x / l; pl.u[1] = y / l; pl.u[2] = z / l;
          x = e0[F] + (e1[F] - e0[F]) * a; y = e0[F + 1] + (e1[F + 1] - e0[F + 1]) * a; z = e0[F + 2] + (e1[F + 2] - e0[F + 2]) * a;
          const lf = Math.hypot(x, y, z) || 1;
          pl.facing[0] = x / lf; pl.facing[1] = y / lf; pl.facing[2] = z / lf;
          const alt0 = entryAlt(e0), alt1 = entryAlt(e1);
          pl.alt = alt0 + (alt1 - alt0) * a;
        } else {
          pl.u[0] = e0[U]; pl.u[1] = e0[U + 1]; pl.u[2] = e0[U + 2];
          pl.alt = entryAlt(e0);
        }
        pl.air = pl.alt > 0.001;
      }
      // Rocks: carried forward from the snapshot before T with the simulation's own integrator.
      if (T > cur.modelT) { advanceRocks(model, T - cur.modelT, W); cur.modelT = T; }
      for (const rk of model.rocks) {
        if (rk.mode !== 'held') continue;
        const h = model.players[rk.holder];
        if (h) { const hr = handRadius(W, h.u) + (h.alt || 0); rk.p[0] = h.u[0] * hr; rk.p[1] = h.u[1] * hr; rk.p[2] = h.u[2] * hr; }
      }
      view.time = T; view.t = T; view.tick = L.t[j];
      view.phase = model.phase; view.round = model.round; view.playStartTick = model.playStartTick;
    },
    /** The snapshot list being played (for checks). */
    get playing() { return cur.n; },
  };
}
