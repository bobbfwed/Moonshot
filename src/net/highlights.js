// The highlights at a round's end (0.1.00, the owner's request: "Show a 15-second montage of the player
// hitting other players, or close calls, or being hit or trick shots like catching and jump-shots. If
// possible, focus the majority highlights on interactions with other humans").
// Pure and deterministic (no clock, no page): the host runs it beside the simulation, the tests in Node.
//
//   const col = createCollector()
//   collectorNewRound(col, state)           a round's play is about to start (forgets the last round's moments)
//   collect(col, events, state) -> [clip]   one step's events: the new moments worth a mark (score >= HL.MARK_MIN)
//   collectorSkipped(col, from, to)         steps from..to were skipped (0.0.11): nothing in them can be chosen
//   chooseReel(col) -> [clip]               at the round's end: what to play, in order
//   reelPlayMs(clips)                       how long the reel plays (ms), the slow half second included
//   packCollector(col) / unpackCollector(o) the collector in a hand-over checkpoint
//
// A moment's score puts people first (the numbers are the owner's brief):
//   hit          5; +5 the thrower is a person; +5 the victim is a person; +6 a ring shot; +4 thrown in the
//                air (a jump shot); +3 it knocked the victim out of the round; +6 it decided the round (or a
//                Respawn match); +2 the rock flew more than 5 s; +1 a heavy rock, a splitter or a mine
//   catch        6; +5 the catcher is a person; +3 the thrower is a person
//   close call   3; +5 the player is a person; +3 he was in the air (he jumped it)
//   self         a hit on yourself: 4; +5 a person
// Lava, and rocks nobody threw landing on someone, are not moments (a meteor's hit on someone is: 5, +5 a person).
//
// A clip runs from HL.PRE_S before the moment (or from the throw, if later, less HL.LEAD_S) to HL.POST_S
// after it, never before the round's play began, at most HL.CLIP_MAX_S. Its main player is the thrower of
// a hit (the victim for a meteor's), the catcher of a catch, the player who escaped a close call; the other
// is the victim, the thrower, the thrower.
//
// A clip, as it travels (a mark, the round's end, a checkpoint), is an array:
//   [id, kind, a, b, f, l, m, score, how, flags]
//   kind: CLIP_KINDS index; a: the main seat; b: the other seat (-1 none); f, l: the first and last step;
//   m: the moment's step; how: HOWS index (the picture between the colour marks, as in the hit feed);
//   flags: CF bits (a ring shot, a jump shot, it decided the round, he jumped it, a person is in it).
import { C, ticksFor, modeOf } from '../sim/index.js';

/** Tuning of the highlights (seconds unless named). */
export const HL = Object.freeze({
  PRE_S: 3,              // a clip starts this long before its moment...
  LEAD_S: 0.3,           // ...or this long before the throw, if that is later
  POST_S: 0.8,           // ...and ends this long after it
  CLIP_MAX_S: 4.5,       // the longest clip (a merged one too)
  MARK_MIN: 5,           // a moment scoring less is not marked (computer players' close calls, their own goals)
  KEEP: 24,              // the host keeps this many best moments of a round
  REEL_MAX: 5,           // the reel has at most this many clips...
  REEL_MAX_S: 15,        // ...and plays at most this long (the slow half seconds included)
  PEOPLE_MIN: 3,         // a clip between computer players only is used only while fewer clips than this involve a person
  SLOW_S: 0.5,           // the last half second before a moment plays...
  SLOW_RATE: 0.4,        // ...at this speed
  LONG_FLIGHT_S: 5,      // a rock that flew longer than this scores more
  // The sequence at a round's end (the host's wait and every page's timeline).
  WINNER_S: 2.5,         // the winner shown
  STANDINGS_MIN_S: 5,    // the standings stay up at least this long once everyone has seen the highlights
  EXTRA_S: 6,            // the wait's limit: the winner, the highlights and this
  TRIM_PRE_S: 1.2,       // a clip trimmed so as not to overlap another keeps at least this before its moment...
  TRIM_POST_S: 0.4,      // ...and this after it
});

export const CLIP_KINDS = Object.freeze(['hit', 'catch', 'near', 'self']);
/** The pictures (src/ui/pics.js names): a hit's rock kind or what it was, a catch, a close call. */
export const HOWS = Object.freeze(['plain', 'heavy', 'split', 'part', 'mine', 'meteor', 'catch', 'near']);
/** Clip flags. */
export const CF = Object.freeze({ RING: 1, JUMP: 2, DECIDED: 4, DODGE: 8, PERSON: 16 });
/** Where things are in a clip array. */
export const CL = Object.freeze({ ID: 0, KIND: 1, A: 2, B: 3, F: 4, L: 5, M: 6, S: 7, HOW: 8, FLAGS: 9, LENGTH: 10 });

/** How a hit was made, as a HOWS index (rock kinds: 0 plain, 1 heavy, 2 splitter, 3 mine). */
export function hitHowIndex(ev) {
  if (ev.cause === 'mine' || ev.kind === 3) return 4;
  if (ev.meteor) return 5;
  if (ev.kind === 1) return 1;
  if (ev.kind === 2) return ev.frag ? 3 : 2;
  return 0;
}

/** A new collector (the host's, one per match). */
export function createCollector() {
  return { round: 0, playStart: 0, nextId: 1, cands: [], skips: [], thrown: [], startHits: [] };
}

/** A round's play is about to start (or a match): the last round's moments are forgotten. */
export function collectorNewRound(col, state) {
  col.round = state.round;
  col.playStart = state.phase === 'play' ? state.playStartTick : state.phaseEndTick >= 0 ? state.phaseEndTick : state.tick;
  col.cands.length = 0;
  col.skips.length = 0;
  col.startHits = state.players.map((p) => p.hits);
}

/** Steps from..to were skipped (0.0.11): nothing in them can be chosen. */
export function collectorSkipped(col, from, to) {
  col.skips.push([from, to]);
}

/** A seat's kind is a person's. */
const person = (state, s) => s >= 0 && !!state.players[s] && state.players[s].kind === 'human';

/** The clip's first and last step for a moment at step m (the throw at step `thrown`, or -1). */
function span(col, m, thrown) {
  let f = m - ticksFor(HL.PRE_S);
  if (thrown >= 0) f = Math.max(f, thrown - ticksFor(HL.LEAD_S));
  const l = m + ticksFor(HL.POST_S);
  f = Math.max(f, col.playStart, l - ticksFor(HL.CLIP_MAX_S));
  return [Math.min(f, m), l];
}

/**
 * One step's events: scores the moments in them and keeps the best HL.KEEP of the round. Returns the
 * new clips worth a mark (score >= HL.MARK_MIN), possibly none (a shared empty list).
 */
export function collect(col, events, state) {
  if (!events || !events.length) return NONE;
  let out = NONE;
  // A round (or a Respawn match) decided in this step: its knock-out hits decided it.
  let decided = false;
  for (const e of events) {
    if (e.type === 'phase' && (e.phase === 'roundEnd' || e.phase === 'matchEnd') && e.reason !== 'time') decided = true;
    else if (e.type === 'phase' && e.phase === 'play') col.playStart = e.tick;
    else if (e.type === 'thrown' && e.rock >= 0) col.thrown[e.rock] = e.tick;
  }
  const lives = modeOf(state.rules).lives;
  for (const e of events) {
    let kind = -1, a = -1, b = -1, score = 0, how = 0, flags = 0, rock = -1;
    if (e.type === 'hit') {
      if (e.cause === 'lava') continue;
      const by = e.meteor ? -1 : e.by;
      rock = e.rock >= 0 ? e.rock : -1;
      how = hitHowIndex(e);
      if (by === e.seat) {
        kind = 3; a = e.seat; score = 4 + (person(state, e.seat) ? 5 : 0);
      } else {
        kind = 0;
        a = by >= 0 ? by : e.seat; b = by >= 0 ? e.seat : -1;
        score = 5 + (person(state, by) ? 5 : 0) + (person(state, e.seat) ? 5 : 0);
        if (e.ring) { score += 6; flags |= CF.RING; }
        if (e.jump) { score += 4; flags |= CF.JUMP; }
        const out1 = lives ? e.lives === 0 : true;
        if (lives && e.lives === 0) score += 3;
        if (decided && out1) { score += 6; flags |= CF.DECIDED; }
        const t0 = rock >= 0 && col.thrown[rock] >= 0 ? col.thrown[rock] : -1;
        if (by >= 0 && t0 >= 0 && (e.tick - t0) * C.DT > HL.LONG_FLIGHT_S) score += 2;
        if (e.kind >= 1 || e.cause === 'mine') score += 1;
      }
    } else if (e.type === 'caught') {
      kind = 1; a = e.seat; b = e.meteor ? -1 : e.by; rock = e.rock;
      how = 6;
      score = 6 + (person(state, a) ? 5 : 0) + (person(state, b) ? 3 : 0);
    } else if (e.type === 'near') {
      kind = 2; a = e.seat; b = e.by; rock = e.rock;
      how = 7;
      score = 3 + (person(state, a) ? 5 : 0);
      if (e.air) { score += 3; flags |= CF.DODGE; }
    } else continue;
    if (person(state, a) || person(state, b)) flags |= CF.PERSON;
    const thrown = kind !== 3 && rock >= 0 && col.thrown[rock] >= 0 && e.cause !== 'mine' ? col.thrown[rock] : -1;
    const [f, l] = span(col, e.tick, thrown);
    const clip = [col.nextId++, kind, a, b, f, l, e.tick, score, how, flags];
    keep(col, clip);
    if (score >= HL.MARK_MIN) { if (out === NONE) out = []; out.push(clip); }
  }
  return out;
}
const NONE = Object.freeze([]);

/** Keeps a moment among the round's best HL.KEEP (the lowest goes when a better one comes). */
function keep(col, clip) {
  const c = col.cands;
  if (c.length < HL.KEEP) { c.push(clip); return; }
  let lo = 0;
  for (let i = 1; i < c.length; i++) if (c[i][CL.S] < c[lo][CL.S]) lo = i;
  if (clip[CL.S] > c[lo][CL.S]) c[lo] = clip;
}

/** The seats in a clip (a and b, as a bit mask). */
const seatMask = (c) => (c[CL.A] >= 0 ? 1 << c[CL.A] : 0) | (c[CL.B] >= 0 ? 1 << c[CL.B] : 0);
const overlaps = (x, y) => x[CL.F] <= y[CL.L] && y[CL.F] <= x[CL.L];
/** A clip's length as it plays (s): the slow half second before its moment plays longer. */
export function clipPlayS(c, slow = true) {
  const len = (c[CL.L] - c[CL.F]) * C.DT;
  if (!slow) return len;
  const s = Math.min(HL.SLOW_S, Math.max(0, (c[CL.M] - c[CL.F]) * C.DT));
  return len - s + s / HL.SLOW_RATE;
}
/** How long a reel plays (ms). */
export const reelPlayMs = (clips, slow = true) => Math.round(1000 * clips.reduce((t, c) => t + clipPlayS(c, slow), 0));

/** The order clips are compared in: higher score first, then the earlier moment, then the lower id. */
const byScore = (x, y) => y[CL.S] - x[CL.S] || x[CL.M] - y[CL.M] || x[CL.ID] - y[CL.ID];

/**
 * Trims clip g so it overlaps none of `chosen`: its start moved after a clip that ends before its moment,
 * its end moved before one that starts after it, keeping at least HL.TRIM_PRE_S before its moment and
 * HL.TRIM_POST_S after. Returns false (g unchanged) if that cannot be done.
 */
function trimToFit(g, chosen) {
  let f = g[CL.F], l = g[CL.L];
  const m = g[CL.M];
  for (const x of chosen) {
    if (x[CL.F] > l || f > x[CL.L]) continue;
    if (x[CL.L] < m) f = Math.max(f, x[CL.L] + 1);
    else if (x[CL.F] > m) l = Math.min(l, x[CL.F] - 1);
    else return false; // its moment is inside the other clip
  }
  if (m - f < ticksFor(HL.TRIM_PRE_S) || l - m < ticksFor(HL.TRIM_POST_S)) return false;
  if (chosen.some((x) => x[CL.F] <= l && f <= x[CL.L])) return false;
  g[CL.F] = f; g[CL.L] = l;
  return true;
}

/**
 * The reel at a round's end: by score, without overlaps (two that overlap and share a player become one
 * clip, if that is no longer than HL.CLIP_MAX_S; a clip overlapping one already chosen is trimmed to fit,
 * keeping HL.TRIM_PRE_S before its moment, or left out), at most HL.REEL_MAX clips and HL.REEL_MAX_S of
 * play, in the order they happened, the round-deciding hit last. A clip between computer players only is
 * used only while fewer than HL.PEOPLE_MIN clips involve a person. Nothing that touches a skipped part of
 * the round. Returns new clip arrays (the collector's are not changed).
 */
export function chooseReel(col) {
  const skipped = (c) => col.skips.some(([a, b]) => c[CL.F] <= b && a <= c[CL.L]);
  const pool = col.cands.filter((c) => !skipped(c)).map((c) => c.slice()).sort(byScore);
  // Merging: a clip overlapping a better one it shares a player with joins it.
  const groups = [];
  for (const c of pool) {
    const g = groups.find((x) => overlaps(x, c) && (seatMask(x) & seatMask(c)));
    if (!g) { groups.push(c); continue; }
    const f = Math.min(g[CL.F], c[CL.F]), l = Math.max(g[CL.L], c[CL.L]);
    if ((l - f) * C.DT > HL.CLIP_MAX_S + 1e-9) { groups.push(c); continue; } // too long merged: apart (trimmed below if it must be)
    g[CL.F] = f; g[CL.L] = l;
    g[CL.S] = Math.round((g[CL.S] + c[CL.S] / 2) * 10) / 10;
    g[CL.FLAGS] |= c[CL.FLAGS] & (CF.PERSON | CF.DECIDED);
  }
  groups.sort(byScore);
  // People first: their clips by score, then (only while fewer than HL.PEOPLE_MIN involve a person) the
  // computer players' by score in what room is left.
  const people = groups.filter((g) => g[CL.FLAGS] & CF.PERSON);
  const bots = people.length < HL.PEOPLE_MIN ? groups.filter((g) => !(g[CL.FLAGS] & CF.PERSON)) : [];
  const chosen = [];
  let total = 0;
  for (const g of people.concat(bots)) {
    if (chosen.length >= HL.REEL_MAX) break;
    const keep = [g[CL.F], g[CL.L]];
    if (chosen.some((x) => overlaps(x, g)) && !trimToFit(g, chosen)) continue;
    const t = clipPlayS(g);
    if (total + t > HL.REEL_MAX_S + 1e-9) { g[CL.F] = keep[0]; g[CL.L] = keep[1]; continue; }
    chosen.push(g);
    total += t;
  }
  chosen.sort((x, y) => ((x[CL.FLAGS] & CF.DECIDED) - (y[CL.FLAGS] & CF.DECIDED)) || x[CL.M] - y[CL.M] || x[CL.ID] - y[CL.ID]);
  return chosen;
}

/** This round's hits per seat (the match's hits less those at the round's start). */
export const roundHits = (col, state) => state.players.map((p, i) => Math.max(0, p.hits - (col.startHits[i] || 0)));

/** True if `c` is a well-formed clip array (checked on every page and in a checkpoint). */
export function isClip(c) {
  if (!Array.isArray(c) || c.length !== CL.LENGTH) return false;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!int(c[CL.ID], 1, 2 ** 31 - 1) || !int(c[CL.KIND], 0, CLIP_KINDS.length - 1) || !int(c[CL.A], 0, C.MAX_SEATS - 1) || !int(c[CL.B], -1, C.MAX_SEATS - 1)) return false;
  if (!int(c[CL.F], 0, 2 ** 40) || !int(c[CL.L], 0, 2 ** 40) || !int(c[CL.M], 0, 2 ** 40)) return false;
  if (c[CL.F] > c[CL.M] || c[CL.M] > c[CL.L] || c[CL.L] - c[CL.F] > ticksFor(HL.CLIP_MAX_S) + 1) return false;
  if (typeof c[CL.S] !== 'number' || !Number.isFinite(c[CL.S]) || c[CL.S] < 0 || c[CL.S] > 1000) return false;
  return int(c[CL.HOW], 0, HOWS.length - 1) && int(c[CL.FLAGS], 0, 31);
}

/** The collector as a checkpoint carries it (small: the round's kept moments, the skipped steps, the hits at the round's start). */
export function packCollector(col, max = HL.KEEP) {
  const c = col.cands.length > max ? col.cands.slice().sort(byScore).slice(0, max) : col.cands;
  return { r: col.round, p: col.playStart, i: col.nextId, c: c.map((x) => x.slice()), k: col.skips.map((s) => s.slice()), h: col.startHits.slice() };
}

/** A collector from a checkpoint (anything malformed is left out; a bad one gives a fresh collector). */
export function unpackCollector(o, state) {
  const col = createCollector();
  if (!o || typeof o !== 'object') { if (state) collectorNewRound(col, state); return col; }
  col.round = Number.isInteger(o.r) ? o.r : 0;
  col.playStart = Number.isInteger(o.p) && o.p >= 0 ? o.p : 0;
  col.nextId = Number.isInteger(o.i) && o.i >= 1 && o.i < 2 ** 31 ? o.i : 1;
  if (Array.isArray(o.c)) for (const c of o.c.slice(0, HL.KEEP)) if (isClip(c)) col.cands.push(c.slice());
  if (Array.isArray(o.k)) for (const s of o.k.slice(0, 16)) if (Array.isArray(s) && Number.isInteger(s[0]) && Number.isInteger(s[1])) col.skips.push([s[0], s[1]]);
  if (Array.isArray(o.h)) col.startHits = o.h.slice(0, C.MAX_SEATS).map((x) => (Number.isInteger(x) && x >= 0 ? x : 0));
  if (state && col.round !== state.round) collectorNewRound(col, state);
  return col;
}
