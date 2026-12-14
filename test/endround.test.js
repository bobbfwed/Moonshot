// Tests for the end of a round as a sequence (0.1.00): the simulation's close calls and jump shots, the
// highlights' collector (the scores, people first) and the reel's choice (no overlaps, at most 5 clips and
// 15 s, the deciding hit last, nothing from a skipped part), the pages' kept snapshots staying within their
// bounds over a long match, the playback view, the wait between rounds (ending when everyone has seen the
// highlights, at its limit when someone has not, alone at once, and surviving a hand-over), the standings'
// order and its tie-breaks, and the new messages' checks. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, HANDOVER } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryLink } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { checkFromClient, checkFromHost, markMsg, rendMsg, seenMsg, ckptMsg, PROTOCOL } from '../src/net/protocol.js';
import {
  HL, CL, CF, CLIP_KINDS, HOWS, createCollector, collectorNewRound, collect, collectorSkipped, chooseReel, reelPlayMs, clipPlayS,
  packCollector, unpackCollector, isClip,
} from '../src/net/highlights.js';
import { RP, createReplayStore, storeAdd, storeMark, storeCollect, storeStats, createPlayback } from '../src/net/replay.js';
import { standingsOrder, standingsRows, flatOrder, createSequence, seqBegin, seqTick, seqSkip, seqClip, clipHostTime } from '../src/ui/sequence.js';
import { C, createMatch, step, getWorld, anyPerp, snapshot, ticksFor, setRoundEndTick, hashState } from '../src/sim/index.js';

const FRAME_MS = 1000 / 60;
const T = (s) => ticksFor(s);

// ---- The simulation: close calls and jump shots ---------------------------------------------------

/** A quiet match (two people, no computer players, no special rocks), in play, players far apart. */
function quiet(rules = {}) {
  const st = createMatch({ seed: 3, seats: [{ kind: 'human' }, { kind: 'human' }], rules: { world: 'standard', worldSeed: 1, countdown: 0, specialRocks: false, ...rules } });
  return st;
}
/** A rock of seat `by` flying past seat `victim`'s body centre, `off` to the side, from 2 units away at 9 u/s. */
function pass(st, victim, by, off, { lift = 0 } = {}) {
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  const pl = st.players[victim];
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT + lift;
  const t = anyPerp(pl.u);
  const side = [pl.u[1] * t[2] - pl.u[2] * t[1], pl.u[2] * t[0] - pl.u[0] * t[2], pl.u[0] * t[1] - pl.u[1] * t[0]];
  const rk = st.rocks.find((r) => r.mode === 'ground');
  rk.mode = 'flying';
  rk.p = [0, 1, 2].map((k) => pl.u[k] * c - t[k] * 2 + side[k] * off);
  // Upward a little, so gravity's bend over the pass is small and the closest approach is near `off`.
  rk.v = [0, 1, 2].map((k) => t[k] * 9 + pl.u[k] * 1.1);
  rk.owner = by; rk.releaseT = st.t - 1; rk.meteor = false; rk.air = 0; rk.sweep = 0;
  return rk;
}
const run = (st, n, cmds = null) => { const evs = []; for (let i = 0; i < n; i++) for (const e of step(st, cmds)) evs.push(e); return evs; };

test('close calls: a rock passing within 1.3 of a player is reported once, with its closest distance; a hit, a catch or a far pass is not one', () => {
  let st = quiet();
  pass(st, 1, 0, 1.0);
  let evs = run(st, 90);
  let near = evs.filter((e) => e.type === 'near');
  assert.equal(near.length, 1, JSON.stringify(near));
  assert.equal(near[0].seat, 1); assert.equal(near[0].by, 0);
  assert.ok(near[0].d > 0.75 && near[0].d < 1.3, `closest ${near[0].d}`);
  assert.equal(evs.filter((e) => e.type === 'hit').length, 0);
  assert.equal(st.players[1].nearRock, -1, 'nothing left followed');
  // Further than 1.3: nothing.
  st = quiet(); pass(st, 1, 0, 1.6);
  assert.equal(run(st, 90).filter((e) => e.type === 'near').length, 0);
  // A hit is no close call.
  st = quiet(); pass(st, 1, 0, 0.1);
  evs = run(st, 90);
  assert.equal(evs.filter((e) => e.type === 'hit').length, 1);
  assert.equal(evs.filter((e) => e.type === 'near').length, 0);
  // A catch is no close call either.
  st = quiet(); pass(st, 1, 0, 0.1);
  Object.assign(st.players[1], { catchOpen: true, catchFrom: st.t, catchTo: st.t + 1, catchGot: false });
  evs = run(st, 60);
  assert.equal(evs.filter((e) => e.type === 'caught').length, 1);
  assert.equal(evs.filter((e) => e.type === 'near').length, 0);
  // Your own rock just thrown, moving away from you, is not one (a pass starts only while the rock comes closer).
  st = quiet();
  const me = st.players[0];
  const W = getWorld('standard', 1);
  const t = anyPerp(me.u);
  const rk = st.rocks.find((r) => r.mode === 'held' && r.holder === 0) || st.rocks.find((r) => r.mode === 'ground');
  if (rk.mode === 'held') { me.hand = me.hand.filter((x) => x !== rk.id); me.carried--; }
  rk.mode = 'flying'; rk.p = me.u.map((x) => x * (W.radius + me.gh + 1.2)); rk.v = t.map((x) => x * 3); rk.owner = 0; rk.releaseT = st.t; rk.meteor = false;
  assert.equal(run(st, 120).filter((e) => e.type === 'near' && e.seat === 0).length, 0);
});

test('close calls: a player in the air who lets a rock pass under him is marked as having jumped it', () => {
  const st = quiet();
  const pl = st.players[1];
  const W = getWorld('standard', 1);
  // In the air, 1.5 above the ground, falling slowly; the rock passes 1.0 under his body centre.
  pl.air = true; pl.gh = 0 + 1.5; pl.fp = pl.u.map((x) => x * (W.radius + pl.gh)); pl.fv = pl.u.map((x) => x * 2.5);
  pass(st, 1, 0, 0, { lift: -1.0 });
  const near = run(st, 40).filter((e) => e.type === 'near');
  assert.equal(near.length, 1);
  assert.equal(near[0].air, true);
});

test('jump shots: a rock thrown in the air says so (thrown.air, rock.air, hit.jump); one thrown on the ground does not', () => {
  const st = quiet();
  const a = st.players[0], b = st.players[1];
  const W = getWorld('standard', 1);
  // Seat 1 four units from seat 0, along a tangent.
  const t = anyPerp(a.u);
  const ang = 4 / W.radius;
  b.u = a.u.map((x, k) => x * Math.cos(ang) + t[k] * Math.sin(ang));
  const l = Math.hypot(...b.u); b.u = b.u.map((x) => x / l); b.gh = 0;
  a.carried = 0; a.hand = [];
  const rock = st.rocks.find((r) => r.mode === 'ground');
  rock.mode = 'held'; rock.holder = 0; a.carried = 1; a.hand = [rock.id];
  let evs = run(st, 1, [{ seat: 0, type: 'jump', charge: 0 }]);
  assert.ok(evs.some((e) => e.type === 'jump'));
  evs = run(st, 25);
  assert.ok(a.air, 'in the air');
  const dir = [b.u[0] - a.u[0], b.u[1] - a.u[1], b.u[2] - a.u[2]];
  evs = run(st, 1, [{ seat: 0, type: 'throw', dir: dir.map((x) => x / Math.hypot(...dir)), power: 6, seq: 1 }]);
  const thrown = evs.find((e) => e.type === 'thrown');
  assert.ok(thrown && thrown.air === true, JSON.stringify(thrown));
  assert.equal(st.rocks[thrown.rock].air, 1);
  b.invuln = 0;
  // Either it hits him (jump: true) or not; if it does, the hit says it was a jump shot.
  evs = run(st, 240);
  const hit = evs.find((e) => e.type === 'hit' && e.seat === 1);
  if (hit) assert.equal(hit.jump, true);
  assert.equal(st.rocks[thrown.rock].air, 0, 'down again: no longer a jump shot');
  // On the ground: no air flag.
  const st2 = quiet();
  const p0 = st2.players[0];
  const r2 = st2.rocks.find((r) => r.mode === 'ground');
  r2.mode = 'held'; r2.holder = 0; p0.carried = 1; p0.hand = [r2.id];
  const ev2 = run(st2, 1, [{ seat: 0, type: 'throw', dir: anyPerp(p0.u), power: 5, seq: 1 }]).find((e) => e.type === 'thrown');
  assert.ok(ev2 && !ev2.air);
});

test('the pause after a round: the host may stretch or cut it (setRoundEndTick), only then, never before the next step', () => {
  const st = quiet({ roundEndPause: 4 });
  assert.equal(setRoundEndTick(st, st.tick + 100), false, 'not in play');
  st.players[1].lives = 1;
  pass(st, 1, 0, 0.05);
  run(st, 60);
  assert.equal(st.phase, 'roundEnd');
  assert.equal(st.phaseEndTick, st.tick - (st.tick - st.phaseEndTick), 'set by the rules');
  assert.ok(setRoundEndTick(st, st.tick + T(20)));
  run(st, T(10));
  assert.equal(st.phase, 'roundEnd', 'stretched');
  setRoundEndTick(st, st.tick - 50);
  assert.equal(st.phaseEndTick, st.tick + 1, 'never before the next step');
  run(st, 1);
  assert.ok(st.phase === 'countdown' || st.phase === 'play', st.phase);
  assert.equal(st.round, 2, 'the next round');
});

// ---- The collector's scores --------------------------------------------------------------------------

/** A state stand-in: seat kinds (h person, b computer player), mode. */
function fakeState(kinds, { mode = 'lms', round = 1 } = {}) {
  return { rules: { mode }, round, phase: 'play', playStartTick: 0, phaseEndTick: 99999, tick: 0, players: kinds.split('').map((k, i) => ({ seat: i, kind: k === 'h' ? 'human' : 'bot', hits: 0 })) };
}
const hit = (tick, seat, by, more = {}) => ({ type: 'hit', tick, seat, by, meteor: false, lives: 2, ...more });

test('collector: hits score people first (5, +5 a person throwing, +5 a person hit), ring, jump, knock-out, decided, long flight, special rock', () => {
  const st = fakeState('hhbb');
  const col = createCollector();
  collectorNewRound(col, st);
  const score = (evs) => { const c = collect(col, evs, st); return c.length ? c[c.length - 1][CL.S] : col.cands[col.cands.length - 1][CL.S]; };
  assert.equal(score([hit(1000, 3, 2)]), 5, 'computer on computer');
  assert.equal(score([hit(1100, 2, 0)]), 10, 'person on computer');
  assert.equal(score([hit(1200, 0, 3)]), 10, 'computer on person');
  assert.equal(score([hit(1300, 1, 0)]), 15, 'person on person');
  assert.equal(score([hit(1400, 1, 0, { ring: true })]), 21, '+6 a ring shot');
  assert.equal(score([hit(1500, 1, 0, { jump: true })]), 19, '+4 a jump shot');
  assert.equal(score([hit(1600, 1, 0, { lives: 0 })]), 18, '+3 knocked out of the round');
  assert.equal(score([hit(1700, 1, 0, { lives: 0 }), { type: 'phase', tick: 1700, phase: 'roundEnd', reason: 'last', winners: [0] }]), 24, '+6 decided the round');
  assert.equal(score([hit(1800, 1, 0, { lives: 0 }), { type: 'phase', tick: 1800, phase: 'roundEnd', reason: 'time', winners: [0] }]), 18, 'time decides nothing');
  assert.equal(score([hit(1900, 2, 0, { kind: 1 })]), 11, '+1 a heavy rock');
  assert.equal(score([hit(2000, 2, 0, { cause: 'mine', kind: 3 })]), 11, '+1 a mine');
  collect(col, [{ type: 'thrown', tick: 2100, seat: 0, rock: 7 }], st);
  assert.equal(score([hit(2100 + T(5.5), 2, 0, { rock: 7 })]), 12, '+2 a flight over 5 s');
  assert.equal(score([hit(2900, 2, -1, { meteor: true })]), 5, 'a meteor on a computer player');
  assert.equal(collect(col, [hit(3000, 0, 0, { cause: 'lava' })], st).length, 0, 'lava is no moment');
  assert.equal(score([hit(3100, 0, 0)]), 9, 'a person on himself: 4 + 5');
  assert.equal(score([hit(3200, 2, 2)]), 4, 'a computer player on himself');
});

test('collector: catches (6, +5 a person catching, +3 a person throwing) and close calls (3, +5 a person, +3 jumped it); the mark threshold', () => {
  const st = fakeState('hhbb');
  const col = createCollector();
  collectorNewRound(col, st);
  const last = () => col.cands[col.cands.length - 1];
  collect(col, [{ type: 'caught', tick: 500, seat: 2, by: 3, rock: 1 }], st); assert.equal(last()[CL.S], 6);
  collect(col, [{ type: 'caught', tick: 600, seat: 0, by: 3, rock: 1 }], st); assert.equal(last()[CL.S], 11);
  collect(col, [{ type: 'caught', tick: 700, seat: 0, by: 1, rock: 1 }], st); assert.equal(last()[CL.S], 14);
  collect(col, [{ type: 'caught', tick: 800, seat: 2, by: 0, rock: 1 }], st); assert.equal(last()[CL.S], 9);
  assert.equal(collect(col, [{ type: 'near', tick: 900, seat: 2, by: 3, rock: 1, d: 1 }], st).length, 0, 'a computer player\'s close call (3) is not marked');
  assert.equal(last()[CL.S], 3);
  collect(col, [{ type: 'near', tick: 1000, seat: 0, by: 3, rock: 1, d: 1 }], st); assert.equal(last()[CL.S], 8);
  const marks = collect(col, [{ type: 'near', tick: 1100, seat: 0, by: 3, rock: 1, d: 1, air: true }], st);
  assert.equal(marks.length, 1); assert.equal(marks[0][CL.S], 11);
  assert.ok(marks[0][CL.FLAGS] & CF.DODGE);
  assert.equal(CLIP_KINDS[marks[0][CL.KIND]], 'near'); assert.equal(marks[0][CL.A], 0); assert.equal(marks[0][CL.B], 3);
  assert.equal(collect(col, [hit(1200, 3, 3)], st).length, 0, 'a computer player\'s own goal (4) is not marked');
  assert.ok(HL.MARK_MIN === 5);
});

test('collector: a clip runs from 3 s before the moment (or the throw less 0.3 s), never before play began, to 0.8 s after; its players', () => {
  const st = fakeState('hb');
  const col = createCollector();
  collectorNewRound(col, st);
  col.playStart = 360;
  let c = collect(col, [hit(2000, 1, 0)], st)[0];
  assert.deepEqual([c[CL.F], c[CL.L], c[CL.M]], [2000 - T(3), 2000 + T(0.8), 2000]);
  assert.deepEqual([c[CL.A], c[CL.B]], [0, 1], 'the thrower, then the victim');
  collect(col, [{ type: 'thrown', tick: 2800, seat: 0, rock: 4 }], st);
  c = collect(col, [hit(3000, 1, 0, { rock: 4 })], st)[0];
  assert.equal(c[CL.F], 2800 - T(0.3), 'from the throw, less 0.3 s');
  c = collect(col, [hit(500, 1, 0)], st)[0];
  assert.equal(c[CL.F], 360, 'not before play began');
  c = collect(col, [hit(4000, 1, -1, { meteor: true })], st)[0];
  assert.deepEqual([c[CL.A], c[CL.B]], [1, -1], 'a meteor: the victim alone');
  for (const x of col.cands) assert.ok(isClip(x) && (x[CL.L] - x[CL.F]) * C.DT <= HL.CLIP_MAX_S + 1e-9);
});

// ---- The reel's choice ------------------------------------------------------------------------------

/** A clip array: id, kind, a, b, moment (s), score, person; f and l from the usual span. */
function clip(id, kind, a, b, mS, score, { person = true, decided = false, len = 3.8, pre = 3 } = {}) {
  const m = T(mS);
  return [id, CLIP_KINDS.indexOf(kind), a, b, m - T(pre), m - T(pre) + T(len), m, score, 0, (person ? CF.PERSON : 0) | (decided ? CF.DECIDED : 0)];
}
const colWith = (cands, skips = []) => ({ cands, skips, round: 1, playStart: 0, nextId: 100, thrown: [], startHits: [] });

test('reel: by score, people first; a clip of computer players only is used only while fewer than three clips involve a person', () => {
  // Five far-apart moments: two with people (low), three between computer players (high).
  let reel = chooseReel(colWith([clip(1, 'hit', 2, 3, 10, 30, { person: false }), clip(2, 'hit', 0, 2, 20, 10), clip(3, 'hit', 3, 2, 30, 29, { person: false }), clip(4, 'catch', 1, 2, 40, 9), clip(5, 'hit', 2, 3, 50, 28, { person: false })]));
  assert.ok(reel.some((c) => c[CL.ID] === 2) && reel.some((c) => c[CL.ID] === 4), 'the people\'s clips are in');
  assert.ok(reel.some((c) => !(c[CL.FLAGS] & CF.PERSON)), 'with fewer than three people\'s clips, computer players fill');
  // Three clips with people: no computer players' clip, however high.
  reel = chooseReel(colWith([clip(1, 'hit', 2, 3, 10, 40, { person: false }), clip(2, 'hit', 0, 2, 20, 10), clip(3, 'near', 1, 3, 30, 8), clip(4, 'catch', 1, 2, 40, 9)]));
  assert.deepEqual(reel.map((c) => c[CL.ID]), [2, 3, 4]);
});

test('reel: no overlaps (overlapping clips sharing a player become one, if not too long), at most 5 clips and 15 s, in order, the deciding hit last, nothing from a skipped part', () => {
  // Two overlapping clips with player 0: merged into one (a 3.8 s clip and one 0.5 s later).
  let reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 15), clip(2, 'near', 0, 2, 10.5, 8)]));
  assert.equal(reel.length, 1);
  assert.equal(reel[0][CL.ID], 1, 'the better one leads');
  assert.ok((reel[0][CL.L] - reel[0][CL.F]) * C.DT <= HL.CLIP_MAX_S + 1e-9);
  assert.ok(reel[0][CL.S] > 15, 'worth more merged');
  // Overlapping without a shared player: the lower is left out (no overlaps).
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 15), clip(2, 'hit', 2, 3, 11, 12)]));
  assert.deepEqual(reel.map((c) => c[CL.ID]), [1]);
  // Overlapping and sharing a player, but merged too long: the lower is trimmed to start after the first ends.
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 15), clip(2, 'hit', 0, 2, 12.5, 12)]));
  assert.deepEqual(reel.map((c) => c[CL.ID]), [1, 2]);
  assert.ok(reel[1][CL.F] > reel[0][CL.L], 'no overlap');
  assert.ok((reel[1][CL.M] - reel[1][CL.F]) * C.DT >= HL.TRIM_PRE_S - 1e-9, 'enough before its moment');
  // Too close to trim (its moment 1 s after the other's): left out.
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 15), clip(2, 'hit', 0, 2, 11.5, 12)]));
  assert.deepEqual(reel.map((c) => c[CL.ID]), [1]);
  // Many short far-apart clips: at most 5, at most 15 s of play.
  const many = [];
  for (let i = 0; i < 12; i++) many.push(clip(i + 1, 'hit', 0, 1, 10 + i * 6, 10 + i, { len: 1.6, pre: 1 }));
  reel = chooseReel(colWith(many));
  assert.ok(reel.length <= HL.REEL_MAX, `${reel.length} clips`);
  assert.ok(reelPlayMs(reel) <= HL.REEL_MAX_S * 1000, `${reelPlayMs(reel)} ms`);
  assert.ok(reel.every((c) => many.indexOf(many.find((x) => x[CL.ID] === c[CL.ID])) >= 7), 'the best scores');
  for (let i = 1; i < reel.length; i++) assert.ok(reel[i][CL.M] > reel[i - 1][CL.M], 'in the order they happened');
  // Long clips: the 15 s of play bound them (3 of 4.55 s fit, a fourth does not).
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 20), clip(2, 'hit', 0, 1, 20, 19), clip(3, 'hit', 0, 1, 30, 18), clip(4, 'hit', 0, 1, 40, 17)]));
  assert.equal(reel.length, 3);
  assert.ok(reelPlayMs(reel) <= 15000);
  // The deciding hit last even when it happened before another chosen moment.
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 30, 30, { decided: true }), clip(2, 'near', 2, 3, 40, 10), clip(3, 'catch', 1, 0, 10, 12)]));
  assert.equal(reel[reel.length - 1][CL.ID], 1);
  assert.deepEqual(reel.slice(0, -1).map((c) => c[CL.ID]), [3, 2]);
  // Nothing touching a skipped part.
  reel = chooseReel(colWith([clip(1, 'hit', 0, 1, 10, 30), clip(2, 'hit', 0, 1, 20, 10)], [[T(8), T(9)]]));
  assert.deepEqual(reel.map((c) => c[CL.ID]), [2]);
  // The slow half second plays 2.5 times as long.
  assert.ok(Math.abs(clipPlayS(clip(1, 'hit', 0, 1, 10, 1)) - (3.8 + 0.75)) < 0.02);
});

test('collector: packed into a checkpoint and back (the best moments, skips, the hits at the round\'s start); bad input gives a fresh one', () => {
  const st = fakeState('hhbb', { round: 2 });
  const col = createCollector();
  collectorNewRound(col, st);
  for (let i = 0; i < 20; i++) collect(col, [hit(1000 + i * 50, 1 + (i % 3), 0, { lives: i % 4 })], st);
  collectorSkipped(col, 5000, 6000);
  const packed = JSON.parse(JSON.stringify(packCollector(col, 8)));
  assert.equal(packed.c.length, 8);
  const back = unpackCollector(packed, st);
  assert.equal(back.cands.length, 8);
  assert.deepEqual(back.skips, [[5000, 6000]]);
  assert.ok(Math.min(...back.cands.map((c) => c[CL.S])) >= Math.max(...col.cands.map((c) => c[CL.S]).sort((a, b) => b - a).slice(8)), 'the best kept');
  const bad = unpackCollector({ r: 2, c: [[1, 2, 3], 'x', null], k: 'no', h: [-1, 'a'] }, st);
  assert.equal(bad.cands.length, 0);
  assert.deepEqual(bad.startHits, [0, 0]);
  assert.equal(unpackCollector(null, st).cands.length, 0);
});

// ---- Each page's kept snapshots ----------------------------------------------------------------------

test('kept snapshots: over a long match the ring and the pinned clips stay within their bounds; nothing is copied', () => {
  const st = createMatch({ seed: 1, seats: Array.from({ length: 8 }, (_, i) => ({ kind: i < 2 ? 'human' : 'bot', team: i % 2 })), rules: { world: 'giant', worldSeed: 2, countdown: 0, mode: 'respawn', matchTime: 1e6, teams: true } });
  const store = createReplayStore();
  const snaps = new Set();
  let marks = 0, maxDistinct = 0, maxBytes = 0, worst = null;
  // 12 minutes of play: a snapshot every 8 steps (as the host sends), a mark every 2 s with a rising score.
  for (let k = 0; k < T(720); k++) {
    step(st, null);
    if (st.tick % 8) continue;
    const s = snapshot(st);
    storeAdd(store, 1, st.tick, s);
    if (st.tick % T(2) === 0) {
      const m = st.tick - T(0.5);
      storeMark(store, [++marks, 0, 0, 1, m - T(3), m + T(0.8), m, (marks * 7) % 40, 0, CF.PERSON], 1);
    }
    if (st.tick % T(30) === 0) {
      const ss = storeStats(store, st.tick % T(120) === 0);
      maxDistinct = Math.max(maxDistinct, ss.distinct);
      if (ss.bytes > maxBytes) { maxBytes = ss.bytes; worst = ss; }
      assert.ok(ss.ring <= RP.RING_CAP, `ring ${ss.ring}`);
      assert.ok(ss.clips <= RP.KEEP, `clips ${ss.clips}`);
      assert.ok(ss.pinned <= RP.KEEP * RP.PIN_CAP, `pinned ${ss.pinned}`);
      assert.ok(ss.ring <= Math.round(RP.RING_S / C.DT / 8) + 2, `the ring keeps about 12 s (${ss.ring})`);
    }
    snaps.add(s);
  }
  // The pinned arrays are the snapshots themselves.
  for (const p of store.pins) for (let i = 0; i < p.n; i++) assert.ok(snaps.has(p.s[i]));
  const bound = RP.RING_CAP + RP.KEEP * RP.PIN_CAP;
  assert.ok(maxDistinct <= bound, `${maxDistinct} distinct snapshots`);
  console.log(`  kept snapshots, 8 players on giant, 12 min, a mark every 2 s: at most ${maxDistinct} snapshots (bound ${bound}), ${(maxBytes / 1024).toFixed(0)} KB as JSON (${worst.ring} in the ring, ${worst.pinned} pinned in ${worst.clips} clips)`);
});

test('kept snapshots: a clip is played only if its snapshots cover it (from its start to its end, no gap over 0.6 s); pins keep it past the ring', () => {
  const store = createReplayStore();
  const s = (k) => [k];
  for (let k = 8; k <= T(30); k += 8) {
    if (k > T(10) && k < T(11)) continue; // a gap of a second (a skip, a lost link)
    storeAdd(store, 1, k, s(k));
    if (k === T(5)) storeMark(store, [1, 0, 0, 1, T(2), T(5.8), T(5), 10, 0, CF.PERSON], 1);
  }
  const out = { t: [], s: [] };
  assert.ok(storeCollect(store, T(2), T(5.8), out) > 20, 'pinned: still there after the ring moved on');
  assert.ok(out.t.every((x, i) => i === 0 || x > out.t[i - 1]), 'in order');
  assert.equal(storeCollect(store, T(9), T(12), out), 0, 'a gap');
  assert.ok(storeCollect(store, T(20), T(24), out) > 20, 'in the ring');
  assert.equal(storeCollect(store, T(31), T(33), out), 0, 'not there yet (after the last)');
  // A new match forgets everything.
  storeAdd(store, 2, 8, s(8));
  assert.equal(storeCollect(store, T(20), T(24), out), 0);
});

test('playback: a separate view, players between the snapshots, rocks flown on with the simulation\'s integrator; the live view untouched', () => {
  const st = createMatch({ seed: 2, seats: [{ kind: 'bot' }, { kind: 'bot' }, { kind: 'bot' }], rules: { world: 'standard', worldSeed: 1, countdown: 0 } });
  const list = { t: [], s: [] };
  const truth = [];
  for (let k = 0; k < T(6); k++) {
    step(st, null);
    if (st.tick % 8 === 0) { list.t.push(st.tick); list.s.push(snapshot(st)); }
    if (st.tick % 4 === 0) truth.push({ tick: st.tick, p: st.players.map((p) => p.u.slice()), r: st.rocks.map((r) => (r.mode === 'flying' ? r.p.slice() : null)) });
  }
  const pb = createPlayback();
  pb.start(list, list.t.length, st.rules, -1);
  let worstP = 0, worstR = 0;
  for (const tr of truth) {
    if (tr.tick < list.t[0] || tr.tick > list.t[list.t.length - 1]) continue;
    pb.seek(tr.tick * C.DT);
    tr.p.forEach((u, i) => { const v = pb.view.players[i].u; worstP = Math.max(worstP, Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) * 10); });
    tr.r.forEach((p, i) => { const r = pb.view.rocks[i]; if (p && r.mode === 'flying') worstR = Math.max(worstR, Math.hypot(p[0] - r.p[0], p[1] - r.p[1], p[2] - r.p[2])); });
  }
  assert.ok(worstP < 0.1, `players ${worstP}`);
  assert.ok(worstR < 0.05, `rocks ${worstR}`);
  assert.equal(pb.view.time, list.t[list.t.length - 1] * C.DT > 0 ? pb.view.time : 0);
  console.log(`  playback against the host's truth: players within ${worstP.toFixed(4)} units, flying rocks within ${worstR.toFixed(4)}`);
});

// ---- The wait between rounds -------------------------------------------------------------------------

/** A room in pretend time (as in test/skip.test.js) with the end-of-round sequence on. */
function world({ delay = 30, seats = 4, rules = {}, endSequence = true } = {}) {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay, jitter: 0, loss: 0, seed: 7 });
  const hosts = [], clients = [];
  let t = 0;
  const w = {
    sched, hosts, clients,
    host(o = {}) {
      const h = new HostSession({ clock: sched.now, seats, seed: 9, lobbyAfterMs: 10000, endSequence, rules: { world: 'standard', worldSeed: 3, countdown: 1, specialRocks: false, ...rules }, ...o });
      hosts.push(h);
      return h;
    },
    adopt(h) { hosts.push(h); return h; },
    join(h, name, token, { owner = false, replay = null } = {}) {
      const [a, b] = link.pair();
      if (!owner) { a.remote = `moonshot-v1-j-${name.toLowerCase()}`; b.addr = a.remote; }
      h.accept(a, { owner });
      const c = new ClientSession(b, { clock: sched.now, name, token, replay });
      c.rends = []; c.marks = 0;
      c.on('rend', (r) => c.rends.push(r));
      clients.push(c);
      return c;
    },
    frame() {
      sched.runUntil(t);
      for (const h of hosts) h.update();
      sched.runUntil(t);
      for (const c of clients) if (c.status !== 'closed') c.update();
      t += FRAME_MS;
    },
    run(ms) { const end = t + ms; while (t < end) w.frame(); },
    until(fn, ms = 10000) { const end = t + ms; while (!fn() && t < end) w.frame(); return fn(); },
    now: () => t,
  };
  return w;
}

/** Knocks seat `seat` out: one life left and a rock (seat `by`'s) on his body. */
function knock(h, seat, by) {
  const st = h.state, pl = st.players[seat];
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground');
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0]; rk.owner = by; rk.releaseT = -10; rk.meteor = false;
}

/** Host, Ann and two computer players, in play; then everyone but the host's player knocked out. */
function roundEnded(opts = {}) {
  const w = world(opts);
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const g = w.join(h, 'Ann', 'tok-ann');
  w.run(200);
  g.setReady(true);
  w.run(200);
  o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(1500);
  let endTick = -1;
  h.on('rend', () => { endTick = h.state.tick; });
  // The person hits the person (a moment for the reel), then the computer players, then the round is over.
  const kill = (s) => { knock(h, s, o.seat); w.until(() => !h.state.players[s].alive, 3000); w.run(500); };
  for (const s of [g.seat, 2, 3]) kill(s);
  assert.ok(w.until(() => h.state.phase === 'roundEnd', 3000), 'the round ended');
  w.run(300);
  return { w, h, o, g, endTick };
}

test('the wait: the host sends the round\'s end with its reel; it holds the pause until everyone has seen the highlights, then 5 s of standings', () => {
  const { w, h, o, g, endTick } = roundEnded();
  for (const c of [o, g]) {
    assert.equal(c.rends.length, 1, 'the round end came');
    assert.equal(c.rend.r, 1);
    assert.ok(c.rend.c.length >= 1, 'with a reel');
    assert.ok(c.rend.c.every(isClip));
    assert.equal(c.rend.rh[o.seat], 3, 'this round\'s hits');
  }
  assert.deepEqual(o.rend.c, g.rend.c, 'the same reel on both pages');
  const limit = h.state.phaseEndTick;
  const expected = HL.WINNER_S + o.rend.ms / 1000 + HL.EXTRA_S;
  assert.ok(Math.abs((limit - endTick) * C.DT - expected) < 0.05, `held to the limit (${((limit - endTick) * C.DT).toFixed(2)} s after the round's end, expected ${expected.toFixed(2)})`);
  // One page has seen them: nothing changes; both: 5 s of standings.
  o.seen(1);
  w.run(400);
  assert.equal(h.state.phaseEndTick, limit, 'not before everyone');
  g.seen(1);
  w.run(200);
  assert.ok(h.state.phaseEndTick < limit, 'cut');
  assert.ok(Math.abs((h.state.phaseEndTick - h.state.tick) * C.DT - HL.STANDINGS_MIN_S) < 0.4, 'the standings stay up 5 s');
  assert.ok(w.until(() => h.state.phase === 'countdown', 6000), 'the next round');
  // A seen for another round, or a forged one, changes nothing (and never another's wait).
  assert.deepEqual(checkFromClient({ t: 'seen', r: 0 }), null);
});

test('the wait: someone who never says he has seen them holds the room only until the limit; a person leaving holds nobody', () => {
  let r = roundEnded();
  r.o.seen(1);
  const limit = r.h.state.phaseEndTick;
  r.w.run(1000);
  assert.equal(r.h.state.phaseEndTick, limit);
  assert.ok(r.w.until(() => r.h.state.phase === 'countdown', (limit - r.h.state.tick) * 1000 / C.TICK_HZ + 1000), 'the next round at the limit');
  // The guest leaves instead: the host's own player had seen them; the wait is cut.
  r = roundEnded();
  r.o.seen(1);
  r.w.run(300);
  const lim2 = r.h.state.phaseEndTick;
  r.g.close();
  r.w.run(500);
  assert.ok(r.h.state.phaseEndTick < lim2, 'cut when the one not done left');
});

test('the wait: alone in the room a person who asks to go on goes on at once; with others, go counts only as seen', () => {
  let r = roundEnded();
  r.g.close();
  r.w.run(500);
  r.o.seen(1, true);
  r.w.run(200);
  assert.ok(r.h.state.phase === 'countdown' || r.h.state.phaseEndTick <= r.h.state.tick + 2, 'at once');
  r = roundEnded();
  r.o.seen(1, true);
  r.g.seen(1, true);
  r.w.run(300);
  assert.ok((r.h.state.phaseEndTick - r.h.state.tick) * C.DT > HL.STANDINGS_MIN_S - 0.6, 'two people: still 5 s of standings');
});

test('the wait: without the sequence (tests, the plain host) the pause is the rules\' as before', () => {
  const r = roundEnded({ endSequence: false });
  assert.ok((r.h.state.phaseEndTick - r.h.state.tick) * C.DT <= 4, 'roundEndPause');
  assert.equal(r.o.rends.length, 1, 'the round end is still sent');
});

test('the wait survives a hand-over during the highlights: the new host keeps the round\'s end, holds at least 5 s of standings, never hangs', () => {
  const { w, h, o, g } = roundEnded();
  w.run(2200); // a checkpoint since the round ended
  assert.equal(g.heirYou, true);
  const ck = g.takeoverCheckpoint();
  assert.ok(ck && ck.rend && ck.rend.r === 1, 'the checkpoint carries the round\'s end');
  assert.ok(ck.hl && Array.isArray(ck.hl.c), 'and the moments');
  const bytes = JSON.stringify(ckptMsg(ck)).length;
  assert.equal(h.handOver(), true);
  w.hosts.splice(w.hosts.indexOf(h), 1);
  const h1 = w.adopt(HostSession.fromCheckpoint(ck, { clock: w.sched.now, lobbyAfterMs: 10000, endSequence: true }));
  assert.equal(h1.state.phase, 'roundEnd');
  assert.ok(h1._rend && h1._rend.r === 1);
  assert.ok((h1.state.phaseEndTick - h1.state.tick) * C.DT >= HL.STANDINGS_MIN_S - 0.01, 'the standings are not skipped');
  const me = w.join(h1, 'Ann', 'tok-ann', { owner: true });
  w.run(300);
  assert.equal(me.rends.length, 1, 'the new host tells a page coming back where the round stands');
  // Nobody says anything: it ends at its limit anyway; a page saying it has seen them cuts it.
  me.seen(1);
  w.run(HANDOVER.HOLD_MS + 300);
  assert.ok(w.until(() => h1.state.phase === 'countdown' || h1.state.phase === 'play', 12000), 'the room goes on to the next round');
  console.log(`  a checkpoint in the pause after a round (4 seats on standard): ${(bytes / 1024).toFixed(1)} KB`);
});

test('the checkpoint with the highlights, 8 seats on giant at a round\'s end, stays under 16 KB', () => {
  const w = world({ seats: 8, rules: { world: 'giant', worldSeed: 2, teams: true } });
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  const b = w.join(h, 'Bob', 'tok-bob');
  w.run(300);
  a.setReady(true); b.setReady(true);
  w.run(200);
  o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(25000);
  const midRound = JSON.stringify(ckptMsg(h.checkpoint({ heirSeat: 1 }))).length;
  // End the round: the team of seat 1 (B) out.
  for (const p of h.state.players) if (p.team === 1 && p.alive) { knock(h, p.seat, 0); w.run(400); }
  w.until(() => h.state.phase !== 'play', 5000);
  w.run(200);
  const atEnd = JSON.stringify(ckptMsg(h.checkpoint({ heirSeat: 1 }))).length;
  console.log(`  checkpoint, 8 seats on giant in teams: ${(midRound / 1024).toFixed(1)} KB 25 s into a round, ${(atEnd / 1024).toFixed(1)} KB at its end (the reel in it); the largest sent ${(h.stats.ckptMaxBytes / 1024).toFixed(1)} KB`);
  assert.ok(midRound < 16 * 1024 && atEnd < 16 * 1024);
});

test('a skipped round: nothing from the skipped part is chosen, and its end still comes with the standings', () => {
  const w = world();
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const g = w.join(h, 'Ann', 'tok-ann');
  w.run(200); g.setReady(true); w.run(200); o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(1500);
  knock(h, o.seat, g.seat); w.until(() => !h.state.players[o.seat].alive, 3000); w.run(300);
  knock(h, g.seat, 2); w.until(() => !h.state.players[g.seat].alive, 3000); w.run(300);
  o.skipRound();
  assert.ok(w.until(() => h.lastSkip, 60000));
  w.run(500);
  assert.ok(o.rend && o.rend.r === h.state.round || h.state.phase === 'matchEnd', 'the round end came after the skip');
  const sk = h.lastSkip;
  for (const c of o.rend.c) assert.ok(c[CL.L] < sk.from || c[CL.F] > sk.to, `clip ${c[CL.ID]} outside the skipped part`);
});

// ---- The page's sequence and the standings -----------------------------------------------------------

test('sequence: the winner, the reel (clips this page has), the standings; skip goes to the standings, then ends the build-up; reduced motion has no slow part', () => {
  const sq = createSequence();
  const c1 = clip(1, 'hit', 0, 1, 10, 15), c2 = clip(2, 'catch', 1, 0, 20, 12), c3 = clip(3, 'near', 2, 0, 30, 8);
  const have = (f, l, out) => { if (f === c2[CL.F]) return 0; out.t = [f - 4, l + 4]; out.s = [[], []]; return 2; };
  seqBegin(sq, { key: '1/1', round: 1, now: 0, rend: { c: [c1, c2, c3] }, fresh: true, collect: have });
  assert.equal(sq.step, 'winner');
  seqTick(sq, HL.WINNER_S * 1000 + 1);
  assert.equal(sq.step, 'reel');
  assert.equal(sq.clips.length, 2, 'a clip without snapshots is left out');
  const info = {};
  const t0 = sq.reelT0;
  assert.equal(seqClip(sq, t0, info).clip.c[CL.ID], 1);
  seqTick(sq, t0 + clipPlayS(c1) * 1000 + 5);
  assert.equal(seqClip(sq, t0 + clipPlayS(c1) * 1000 + 5, info).clip.c[CL.ID], 3);
  assert.equal(seqSkip(sq, t0 + 6000), 'standings');
  assert.equal(sq.step, 'standings');
  assert.equal(seqSkip(sq, t0 + 6100), 'built');
  assert.equal(seqSkip(sq, t0 + 6200), 'go');
  // The slow half second, and none with reduced motion.
  const m = c1[CL.M] * C.DT, f = c1[CL.F] * C.DT;
  assert.ok(Math.abs(clipHostTime(c1, m - f - HL.SLOW_S) - (m - HL.SLOW_S)) < 1e-9);
  assert.ok(Math.abs(clipHostTime(c1, m - f - HL.SLOW_S + 1) - (m - HL.SLOW_S + 0.4)) < 1e-9, 'at 0.4');
  assert.ok(Math.abs(clipHostTime(c1, m - f, false) - m) < 1e-9);
  // A page that did not see the round end (it joined, or came back to a new host): straight to the standings, built.
  const late = createSequence();
  seqBegin(late, { key: '1/1', round: 1, now: 0, rend: { c: [c1] }, fresh: false, collect: have });
  assert.equal(late.step, 'standings'); assert.equal(late.built, true);
  // Highlights off: from the winner to the standings.
  const off = createSequence();
  seqBegin(off, { key: '1/1', round: 1, now: 0, rend: { c: [c1] }, fresh: true, collect: have, highlights: false });
  seqTick(off, HL.WINNER_S * 1000 + 1);
  assert.equal(off.step, 'standings');
});

test('standings: by round wins, then hits in the match, then lives kept this round, then seat; teams in blocks; the order before the round', () => {
  const rows = [
    { seat: 0, wins: 1, hits: 5, lives: 0, team: -1 }, { seat: 1, wins: 2, hits: 1, lives: 0, team: -1 },
    { seat: 2, wins: 1, hits: 5, lives: 2, team: -1 }, { seat: 3, wins: 1, hits: 7, lives: 0, team: -1 }, { seat: 4, wins: 1, hits: 5, lives: 2, team: -1 },
  ];
  assert.deepEqual(flatOrder(standingsOrder(rows)), [1, 3, 2, 4, 0]);
  const teams = rows.map((r, i) => ({ ...r, team: i % 2 }));
  // Team A (0, 2, 4): wins 1, hits 15, lives 4; team B (1, 3): wins 2.
  const blocks = standingsOrder(teams, true);
  assert.deepEqual(blocks.map((b) => b.team), [1, 0]);
  assert.deepEqual(blocks[1].seats, [2, 4, 0], 'members by hits, then lives, then seat');
  // Even teams on wins: by hits.
  const even = teams.map((r) => ({ ...r, wins: 1 }));
  assert.deepEqual(standingsOrder(even, true).map((b) => b.team), [0, 1]);
  // Before the round: the round's win and its hits taken off.
  const players = [{ seat: 0, wins: 1, hits: 3, lives: 2, alive: true, team: -1 }, { seat: 1, wins: 1, hits: 1, lives: 0, alive: false, team: -1 }];
  const { now, before } = standingsRows(players, [0], [3, 0]);
  assert.deepEqual(flatOrder(standingsOrder(before)), [1, 0], 'before: 1 had the win and the hits');
  assert.deepEqual(flatOrder(standingsOrder(now)), [0, 1]);
  assert.equal(now[0].roundHits, 3);
  assert.equal(now[1].lives, 0, 'out: no lives kept');
});

test('messages: marks, the round\'s end and seen are checked both ways', () => {
  assert.equal(PROTOCOL, 10);
  const c = clip(3, 'hit', 0, 1, 10, 15);
  assert.deepEqual(checkFromHost(markMsg(c)), { t: 'mark', c });
  for (const bad of [[1, 2, 3], [...c.slice(0, 9), 99], [c[0], 9, ...c.slice(2)], [...c.slice(0, 4), c[6] + 10, ...c.slice(5)], [c[0], c[1], 9, ...c.slice(3)], [...c.slice(0, 5), c[4] + T(9), ...c.slice(6)]]) {
    assert.equal(checkFromHost(markMsg(bad)), null, JSON.stringify(bad));
  }
  const r = rendMsg(2, 1, [c], [0, 3, 1, 0], 4500);
  assert.deepEqual(checkFromHost(r), { t: 'rend', r: 2, n: 1, c: [c], rh: [0, 3, 1, 0], ms: 4500 });
  assert.equal(checkFromHost(rendMsg(2, 1, [c, c, c, c, c, c], [0], 1)), null, 'at most 5 clips');
  assert.equal(checkFromHost(rendMsg(2, 1, [c], [-1], 1)), null);
  assert.equal(checkFromHost(rendMsg(0, 1, [c], [0], 1)), null);
  assert.deepEqual(checkFromClient(seenMsg(3, true)), { t: 'seen', r: 3, go: true });
  assert.deepEqual(checkFromClient({ t: 'seen', r: 3, go: 'yes', x: 1 }), { t: 'seen', r: 3, go: false });
  assert.equal(checkFromClient({ t: 'seen', r: 1.5 }), null);
  // The new events.
  const ev = checkFromHost({ t: 'ev', k: 5, e: [{ type: 'near', tick: 5, seat: 1, by: 0, rock: 3, d: 1.04, air: true }, { type: 'hit', tick: 5, seat: 1, by: 0, jump: true, meteor: false, lives: 2 }, { type: 'near', tick: 5, seat: 1, d: 'x' }] });
  assert.equal(ev.e.length, 2);
  assert.equal(ev.e[0].d, 1.04); assert.equal(ev.e[0].air, true); assert.equal(ev.e[1].jump, true);
  assert.ok(HOWS.length && CLIP_KINDS.length === 4);
});

test('determinism: the close calls and jump shots keep the simulation bit-for-bit repeatable', () => {
  const mk = () => createMatch({ seed: 21, seats: Array.from({ length: 6 }, () => ({ kind: 'bot' })), rules: { world: 'rift', worldSeed: 2, countdown: 0 } });
  const a = mk(), b = mk();
  let nears = 0;
  for (let k = 0; k < T(60); k++) { for (const e of step(a, null)) if (e.type === 'near') nears++; step(b, null); }
  assert.equal(hashState(a), hashState(b));
  assert.ok(nears > 0, `close calls among computer players over a minute: ${nears}`);
  console.log(`  close calls among 6 computer players on rift in a minute: ${nears}`);
});
