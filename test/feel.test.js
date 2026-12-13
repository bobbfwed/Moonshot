// Tests for release 0.0.09 (feel and feedback) in the simulation and the messages: ring shots (a
// rock's sweep about the world's centre summed along its flight; a hit on an opponent after three
// quarters of the way round is marked, counted, and scores 2 in Respawn; on yourself or a team-mate
// it costs what any hit does; in Last One Standing it takes one life), a splitter's parts carrying
// on their splitter's sweep, the score target and sudden death with 2-point hits, the awards'
// counters (throws, hits, ring shots, catches, longest flight, time in play), their travel in the
// snapshot once a match has ended and in the hand-over checkpoint, and the message checks.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, createMatch, step, getWorld, height, KIND, norm, tangentOf, slide, spawnFlyingRock, snapshot, applySnapshot, createView,
  S_FIELDS, ST_FIELDS, ticksFor, POINTS, hitPoints, onOpponent,
} from '../src/sim/index.js';
import { decodeSnapshot, checkFromHost } from '../src/net/protocol.js';
import { packState, unpackState } from '../src/net/checkpoint.js';

const humans = (n) => Array.from({ length: n }, () => ({ kind: 'human' }));
const worldOf = (st) => getWorld(st.rules.world, st.rules.worldSeed);
const flat = (more = {}) => ({ countdown: 0, world: 'flat', specialRocks: false, ...more });

/** Puts seat i standing at unit u, still, hittable. */
function stand(st, i, u, f = [1, 0, 0]) {
  const W = worldOf(st), pl = st.players[i];
  pl.u = norm(u); pl.gh = height(W, pl.u); pl.vel = [0, 0, 0]; pl.air = false; pl.target = null; pl.path = null; pl.facing = tangentOf(pl.u, f); pl.invuln = 0;
  return pl;
}
/** Seat i holds one plain rock (first in hand). */
function give(st, i) {
  const pl = st.players[i];
  for (const r of st.rocks) if (r.mode === 'held' && r.holder === i) { r.mode = 'ground'; r.holder = -1; }
  pl.hand.length = 0; pl.carried = 0;
  const r = st.rocks.find((k) => k.mode === 'ground');
  r.mode = 'held'; r.holder = i; pl.hand.push(r.id); pl.carried = 1;
  return r;
}
/** A rock thrown by `owner` that has already swept `sweep` radians, put on seat's body: it hits on the next step. */
function hitWith(st, seat, owner, sweep, flightS = 2) {
  const W = worldOf(st), pl = st.players[seat];
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  // A rock of the supply (so the hand-over checkpoint still fits the rules), put in flight there.
  const rock = st.rocks.find((r) => r.mode === 'ground');
  rock.mode = 'flying'; rock.p = pl.u.map((x) => x * c); rock.v = [0, 0, 0]; rock.owner = owner; rock.meteor = false; rock.holder = -1;
  rock.releaseT = st.t - flightS;
  rock.sweep = sweep;
  pl.invuln = 0;
  return step(st, null);
}
/** Steps until pred or max steps; the events seen. */
function run(st, pred, max) {
  const evs = [];
  for (let n = 0; n < max && !pred(evs); n++) for (const e of step(st, null)) evs.push(e);
  return evs;
}

test('ring shot: a ring-speed throw the long way round hits a player 3 units ahead; marked, counted, 2 points in Respawn', () => {
  const st = createMatch({ seed: 5, seats: humans(2), rules: flat({ mode: 'respawn' }) });
  const W = worldOf(st);
  stand(st, 0, [0, 0, 1]);
  stand(st, 1, slide([0, 0, 1], [1, 0, 0], 3 / W.radius)[0]);
  give(st, 0);
  step(st, [{ seat: 0, type: 'throw', dir: [-1, 0, 0], power: W.ring, seq: 1 }]);
  const evs = run(st, (l) => l.some((e) => e.type === 'hit'), ticksFor(14));
  const hit = evs.find((e) => e.type === 'hit');
  assert.ok(hit, 'it came round and hit');
  assert.equal(hit.seat, 1); assert.equal(hit.by, 0);
  assert.equal(hit.ring, true, 'a ring shot');
  assert.equal(st.players[0].score, POINTS.ring, '2 points');
  assert.equal(st.players[0].rings, 1);
  assert.equal(st.players[0].hits, 1);
  const flightS = st.players[0].flightBest * C.DT;
  // The way round, less the 3 units, at about ring speed.
  const expect = (2 * Math.PI * W.r0 - 3) / W.ring;
  console.log(`  ring shot on flat: flew ${flightS.toFixed(2)} s (about ${expect.toFixed(2)} s expected), a ring shot from ${(C.RING_SHOT_MIN * 180 / Math.PI).toFixed(0)} to ${(C.RING_SHOT_MAX * 180 / Math.PI).toFixed(0)} degrees`);
  assert.ok(Math.abs(flightS - expect) < 0.6, `flight ${flightS}`);
});

test('ring shot: a short direct hit is not one (1 point); the same rock thrown toward him is not one', () => {
  const st = createMatch({ seed: 5, seats: humans(2), rules: flat({ mode: 'respawn' }) });
  const W = worldOf(st);
  stand(st, 0, [0, 0, 1]);
  stand(st, 1, slide([0, 0, 1], [1, 0, 0], 3 / W.radius)[0]);
  give(st, 0);
  // Toward him at ring speed: it meets him after 3 units.
  step(st, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: W.ring, seq: 1 }]);
  const evs = run(st, (l) => l.some((e) => e.type === 'hit'), ticksFor(4));
  const hit = evs.find((e) => e.type === 'hit');
  assert.ok(hit && hit.seat === 1 && !hit.ring);
  assert.equal(st.players[0].score, POINTS.other);
  assert.equal(st.players[0].rings, 0);
  assert.ok(st.players[0].flightBest > 0 && st.players[0].flightBest * C.DT < 1);
});

test('ring shot: the sweep is the angle turned about the centre, summed along the flight (a circular orbit)', () => {
  const st = createMatch({ seed: 7, seats: [], rules: flat({ roundTime: 1e9 }) });
  const W = worldOf(st);
  const r = W.r0 + 0.5, v = Math.sqrt(W.mu / r);
  const rock = spawnFlyingRock(st, [r, 0, 0], [0, v, 0], 0);
  const n = ticksFor(5);
  for (let i = 0; i < n; i++) step(st, null);
  const expect = v * n * C.DT / r;
  // (The integrator's orbit is not exactly circular: within 1 part in 10,000.)
  assert.ok(Math.abs(rock.sweep - expect) < 1e-4 * expect, `${rock.sweep} vs ${expect}`);
  assert.ok(rock.sweep > Math.PI / 2);
});

test('ring shot: on yourself or a team-mate it costs what any hit does; in Last One Standing it takes one life; just under the sweep it is not one', () => {
  // Respawn, two teams: seats 0 and 2 on team A, 1 and 3 on team B.
  const st = createMatch({ seed: 3, seats: [{ kind: 'human', team: 0 }, { kind: 'human', team: 1 }, { kind: 'human', team: 0 }, { kind: 'human', team: 1 }], rules: flat({ mode: 'respawn', teams: true }) });
  stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]); stand(st, 2, [1, 0, 0]); stand(st, 3, [-1, 0, 0]);
  let evs = hitWith(st, 0, 0, 6);
  assert.equal(st.players[0].score, POINTS.self, 'on yourself: -1');
  assert.ok(!evs.find((e) => e.type === 'hit').ring);
  evs = hitWith(st, 2, 0, 6);
  assert.equal(st.players[0].score, POINTS.self + POINTS.mate, 'on a team-mate: -1');
  assert.ok(!evs.find((e) => e.type === 'hit').ring);
  assert.equal(st.players[0].rings, 0);
  evs = hitWith(st, 1, 0, C.RING_SHOT_MIN - 0.01);
  assert.ok(!evs.find((e) => e.type === 'hit').ring, 'just under three quarters round');
  assert.equal(st.players[0].score, -2 + POINTS.other);
  evs = hitWith(st, 3, 0, C.RING_SHOT_MIN + 0.01);
  assert.ok(evs.find((e) => e.type === 'hit').ring);
  assert.equal(st.players[0].score, -1 + POINTS.ring);
  assert.equal(st.players[0].rings, 1);
  // A meteor or a rock nobody threw is never one.
  assert.equal(hitPoints(-1, 1, false, () => -1, true), POINTS.none);
  assert.ok(!onOpponent(-1, 1, () => -1) && !onOpponent(2, 2, () => -1) && onOpponent(2, 1, () => -1));
  // Last One Standing: one life, like any hit.
  const lms = createMatch({ seed: 3, seats: humans(2), rules: flat() });
  stand(lms, 0, [0, 0, 1]); stand(lms, 1, [0, 0, -1]);
  const lives = lms.players[1].lives;
  evs = hitWith(lms, 1, 0, 6);
  assert.ok(evs.find((e) => e.type === 'hit').ring);
  assert.equal(lms.players[1].lives, lives - 1);
  assert.equal(lms.players[0].rings, 1);
});

test('ring shot: only from 270 to 450 degrees (the first pass round): just under, inside and just over give the right mark, points and count', () => {
  assert.ok(Math.abs(C.RING_SHOT_MIN - 1.5 * Math.PI) < 1e-12 && Math.abs(C.RING_SHOT_MAX - 2.5 * Math.PI) < 1e-12);
  const cases = [
    ['just under 270', C.RING_SHOT_MIN - 0.005, false],
    ['at 270', C.RING_SHOT_MIN, true],
    ['inside (360)', 2 * Math.PI, true],
    ['at 450', C.RING_SHOT_MAX, true],
    ['just over 450', C.RING_SHOT_MAX + 0.005, false],
    ['two laps', 4 * Math.PI, false],
  ];
  for (const [name, sweep, ring] of cases) {
    const st = createMatch({ seed: 8, seats: humans(2), rules: flat({ mode: 'respawn' }) });
    stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]);
    const hit = hitWith(st, 1, 0, sweep).find((e) => e.type === 'hit');
    assert.equal(!!hit.ring, ring, `${name}: the mark`);
    assert.equal(st.players[0].score, ring ? POINTS.ring : POINTS.other, `${name}: the points`);
    assert.equal(st.players[0].rings, ring ? 1 : 0, `${name}: the count`);
    assert.equal(st.players[0].hits, 1);
    assert.ok(st.players[0].flightBest > 0, `${name}: the longest shot counts any hit on an opponent`);
    // Last One Standing: the same mark and count, one life either way.
    const lms = createMatch({ seed: 8, seats: humans(2), rules: flat() });
    stand(lms, 0, [0, 0, 1]); stand(lms, 1, [0, 0, -1]);
    const lives = lms.players[1].lives;
    const h2 = hitWith(lms, 1, 0, sweep).find((e) => e.type === 'hit');
    assert.equal(!!h2.ring, ring);
    assert.equal(lms.players[0].rings, ring ? 1 : 0);
    assert.equal(lms.players[1].lives, lives - 1);
  }
});

test('ring shot: a splitter\'s parts carry on their splitter\'s sweep', () => {
  const st = createMatch({ seed: 2, seats: humans(2), rules: flat() });
  stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]);
  const rk = give(st, 0);
  rk.kind = KIND.SPLITTER;
  rk.frag0 = st.frags.length;
  for (let j = 0; j < 3; j++) st.frags.push({ id: st.frags.length, parent: rk.id, mode: 'none', p: [0, 0, 0], v: [0, 0, 0], owner: -1, seq: 0, releaseT: 0, meteor: false, kind: KIND.SPLITTER, frag: true, sweep: 0 });
  const W = worldOf(st);
  step(st, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: W.ring, seq: 1 }]);
  let before = 0;
  const evs = run(st, (l) => { if (!l.length) before = rk.sweep; return l.some((e) => e.type === 'split'); }, ticksFor(2));
  assert.ok(evs.some((e) => e.type === 'split'));
  const parts = st.frags.filter((f) => f.parent === rk.id && f.mode === 'flying');
  assert.equal(parts.length, 3);
  // About 1.2 s at ring speed round a radius of r0: the angle so far (each part one step of its own on top at most).
  const expect = W.ring * 1.2 / W.r0;
  for (const f of parts) assert.ok(Math.abs(f.sweep - expect) < 0.03, `${f.sweep} vs ${expect}`);
  assert.ok(before > 0 && rk.sweep === 0, 'the splitter itself waits with none');
});

test('ring shot: the score target and sudden death work with 2-point hits', () => {
  const st = createMatch({ seed: 4, seats: humans(3), rules: flat({ mode: 'respawn', scoreTarget: 10 }) });
  stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]); stand(st, 2, [1, 0, 0]);
  st.players[0].score = 9;
  hitWith(st, 1, 0, 6);
  assert.equal(st.players[0].score, 11);
  assert.equal(st.phase, 'matchEnd');
  assert.equal(st.endReason, 'target');
  assert.deepEqual(st.matchWinners, [0]);
  // Sudden death: tied at the clock, then a ring shot ends it.
  const sd = createMatch({ seed: 4, seats: humans(2), rules: flat({ mode: 'respawn', scoreTarget: 0, matchTime: 2 }) });
  stand(sd, 0, [0, 0, 1]); stand(sd, 1, [0, 0, -1]);
  run(sd, () => sd.sudden, ticksFor(3));
  assert.ok(sd.sudden && sd.phase === 'play');
  hitWith(sd, 0, 1, 6);
  assert.equal(sd.players[1].score, 2);
  assert.equal(sd.phase, 'matchEnd');
  assert.equal(sd.endReason, 'sudden');
  assert.deepEqual(sd.matchWinners, [1]);
});

test('awards: throws, hits, ring shots, catches, longest flight and time in play are counted; they travel in the snapshot only once the match has ended', () => {
  const st = createMatch({ seed: 6, seats: humans(2), rules: flat({ roundWins: 1 }) });
  stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]);
  give(st, 0);
  step(st, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: 3, seq: 1 }]);
  assert.equal(st.players[0].throws, 1);
  // A catch: seat 1 opens a window and a rock of seat 0's arrives in it.
  step(st, [{ seat: 1, type: 'catch', at: st.tick }]);
  hitWith(st, 1, 0, 0);
  assert.equal(st.players[1].catches, 1, 'caught');
  assert.equal(st.players[1].lives, st.rules.lives);
  // Hits: 2.5 s and 4 s flights; the longest counts.
  run(st, () => false, ticksFor(1.5));
  hitWith(st, 1, 0, 0, 2.5);
  run(st, () => false, ticksFor(1.6));
  hitWith(st, 1, 0, 0, 4);
  assert.equal(st.players[0].hits, 2);
  assert.ok(Math.abs(st.players[0].flightBest * C.DT - 4) < 0.02);
  assert.ok(st.players[0].aliveTicks > ticksFor(3) && st.players[0].aliveTicks <= st.tick);
  const s1 = snapshot(st);
  assert.equal(s1.length, S_FIELDS.LENGTH);
  assert.equal(s1[S_FIELDS.STATS], 0, 'nothing during play');
  // The last life: the match ends (one round to win).
  run(st, () => false, ticksFor(1.6));
  hitWith(st, 1, 0, 6, 3);
  assert.equal(st.phase, 'matchEnd');
  const alive1 = st.players[1].aliveTicks;
  run(st, () => false, 120);
  assert.equal(st.players[1].aliveTicks, alive1, 'time in play stops with play');
  const s2 = snapshot(st);
  const stats = s2[S_FIELDS.STATS];
  assert.ok(Array.isArray(stats) && stats.length === 2);
  assert.deepEqual(stats[0].slice(0, 4), [1, 3, 1, 0]);
  assert.equal(stats[1][ST_FIELDS.CATCHES], 1);
  assert.ok(Math.abs(stats[0][ST_FIELDS.BEST] - 4) < 0.02);
  assert.equal(stats[0][ST_FIELDS.ALIVE], Math.round(st.players[0].aliveTicks * C.DT));
  const json = JSON.parse(JSON.stringify(s2));
  assert.ok(decodeSnapshot(json), 'the checks take it');
  const v = applySnapshot(createView(), json, worldOf(st));
  assert.deepEqual(v.stats, stats);
  // Malformed counters are refused.
  for (const bad of [[1, 2], stats.slice(0, 1), [[1, 2, 3, 4, 5], stats[1]], [[-1, 0, 0, 0, 0, 0], stats[1]], [[0, 0, 0, 0, 'x', 0], stats[1]], [[0, 0, 0, 0, 1, 1.5], stats[1]], 'x', 1]) {
    const b = JSON.parse(JSON.stringify(s2)); b[S_FIELDS.STATS] = bad;
    assert.equal(decodeSnapshot(b), null, JSON.stringify(bad));
  }
});

test('awards: the counters survive the hand-over checkpoint; the hit event\'s ring mark passes the message checks', () => {
  const st = createMatch({ seed: 9, seats: humans(3), rules: flat({ mode: 'respawn' }) });
  stand(st, 0, [0, 0, 1]); stand(st, 1, [0, 0, -1]); stand(st, 2, [1, 0, 0]);
  hitWith(st, 1, 0, 6, 3);
  run(st, () => false, 30);
  const back = unpackState(JSON.parse(JSON.stringify(packState(st))));
  for (const k of ['throws', 'hits', 'rings', 'catches', 'flightBest', 'aliveTicks', 'score']) {
    assert.deepEqual(back.players.map((p) => p[k]), st.players.map((p) => p[k]), k);
  }
  assert.deepEqual(back.rocks.map((r) => r.sweep), st.rocks.map((r) => r.sweep));
  const m = checkFromHost({ t: 'ev', k: 5, e: [{ type: 'hit', tick: 5, seat: 1, by: 0, ring: true, meteor: false, lives: 2 }, { type: 'hit', tick: 5, seat: 1, by: 0, ring: 'yes' }] });
  assert.equal(m.e[0].ring, true);
  assert.equal(m.e[1].ring, false, 'anything but true is false');
});

// ---- The interface's pure parts: the awards, the coach's steps, the ring shot's sound ----------------
import { pickAwards } from '../src/ui/awards.js';
import { createCoachLogic, COACH, coachDone, setCoachDone } from '../src/ui/coach.js';
import { createHooks } from '../src/audio/hooks.js';

test('awards: ring shots, best aim (5 throws at least), most catches, longest shot; at most three; ties to the lower seat', () => {
  // [throws, hits, rings, catches, best s, alive s]
  const s = [[10, 4, 0, 0, 3.2, 100], [4, 4, 2, 1, 9.5, 90], [8, 6, 2, 3, 2.0, 80], [12, 6, 0, 3, 1.0, 70]];
  const a = pickAwards(s);
  assert.deepEqual(a.map((x) => [x.kind, x.seat, x.text]), [['ring', 1, '2'], ['aim', 2, '75%'], ['catch', 2, '3']], 'three at most, in order');
  // No ring shots: the longest shot gets in.
  const b = pickAwards(s.map((e) => [e[0], e[1], 0, e[3], e[4], e[5]]));
  assert.deepEqual(b.map((x) => [x.kind, x.seat, x.text]), [['aim', 2, '75%'], ['catch', 2, '3'], ['long', 1, '9.5s']]);
  // Equal aim: the one with more hits; nobody with 5 throws: no aim award.
  assert.equal(pickAwards([[5, 2, 0, 0, 0, 1], [10, 4, 0, 0, 0, 1]])[0].seat, 1);
  assert.deepEqual(pickAwards([[4, 4, 0, 0, 0, 1], [3, 1, 0, 0, 0, 1]]), []);
  assert.deepEqual(pickAwards(null), []);
  assert.deepEqual(pickAwards([[0, 0, 0, 2, 0, 0], [0, 0, 0, 2, 0, 0]]).map((x) => x.seat), [0], 'a tie goes to the lower seat');
});

test('coach: throw, then walk, then (after three throws) the orbit until a throw near ring speed or 30 s; never while it may not show; the x ends it for good', () => {
  let done = 0;
  const c = createCoachLogic({ onDone: () => done++ });
  assert.equal(c.update(0.1, false), '', 'not during the countdown');
  assert.equal(c.update(0.1, true), 'throw');
  c.thrown(4, 7.3);
  assert.equal(c.update(0.1, true), 'walk');
  c.walked();
  assert.equal(c.update(0.1, true), '', 'waiting for three throws');
  c.thrown(3, 7.3); c.thrown(9, 7.3);
  assert.equal(c.update(0.1, true), 'orbit');
  c.thrown(7.3 * 1.15, 7.3);
  assert.equal(c.update(0.1, true), 'orbit', '15% off is not near enough');
  c.thrown(7.3 * 0.92, 7.3);
  assert.equal(c.update(0.1, true), '');
  assert.ok(c.done && done === 1);
  // 30 s of the orbit step (time it may not show does not count).
  const d = createCoachLogic();
  d.walked(); d.thrown(1, 7); d.thrown(1, 7); d.thrown(1, 7);
  assert.equal(d.update(0.1, true), 'orbit', 'walked before throwing: straight on');
  for (let i = 0; i < 400; i++) d.update(0.1, false);
  assert.ok(!d.done);
  for (let i = 0; i < COACH.ORBIT_FOR * 10 + 2 && !d.done; i++) d.update(0.1, true);
  assert.ok(d.done);
  const e = createCoachLogic({ onDone: () => done++ });
  e.dismiss();
  assert.equal(e.update(0.1, true), '');
  assert.equal(done, 2);
  // Remembered in the browser (storage that throws is survived).
  const m = new Map(), store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  assert.equal(coachDone(store), false);
  setCoachDone(store, true);
  assert.equal(coachDone(store), true);
  assert.equal(m.get(COACH.KEY), '1');
  setCoachDone(store, false);
  assert.equal(coachDone(store), false);
  const bad = { getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); } };
  assert.doesNotThrow(() => setCoachDone(bad, true));
  assert.equal(coachDone(bad), false);
});

test('sound: a ring shot plays its own rising reward over the hit, full for the thrower, quieter for others, under its rate cap', () => {
  let t = 0;
  const played = [];
  const audio = { on: () => true, play: (name, o) => played.push([name, o.gain]), loop: () => {} };
  const hooks = createHooks(audio, { now: () => t });
  const view = { ready: true, rules: { world: 'standard' }, players: [{ u: [0, 0, 1], facing: [1, 0, 0] }, { u: [0, 1, 0], facing: [1, 0, 0] }], rocks: [], time: 0 };
  const ctx = { mySeat: 0, listenerSeat: 0, right: [1, 0, 0], aimActive: false, aimSpeed: 0, paused: false };
  hooks.events([{ type: 'hit', tick: 1, seat: 1, by: 0, ring: true, at: [0, 10.7, 0] }], view, ctx);
  const mine = played.find((p) => p[0] === 'ringShot');
  assert.ok(mine && mine[1] > 0.8, 'the thrower hears it');
  played.length = 0;
  t += 100;
  hooks.events([{ type: 'hit', tick: 2, seat: 0, by: 1, ring: true, at: [0, 0, 10.7] }], view, ctx);
  assert.ok(!played.some((p) => p[0] === 'ringShot'), 'within its gap: capped');
  t += 1000;
  hooks.events([{ type: 'hit', tick: 3, seat: 0, by: 1, ring: true, at: [0, 0, 10.7] }], view, ctx);
  const other = played.find((p) => p[0] === 'ringShot');
  assert.ok(other && other[1] <= 0.5, 'someone else\'s is quieter');
  hooks.events([{ type: 'hit', tick: 4, seat: 1, by: 0, at: [0, 10.7, 0] }], view, ctx);
  assert.equal(played.filter((p) => p[0] === 'ringShot').length, 1, 'a plain hit plays none');
});
