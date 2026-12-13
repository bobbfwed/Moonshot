// Tests for the game modes and teams in the simulation (0.0.06): Respawn's scoring (a hit, a hit
// on yourself, a meteor), the return after 3 s on free ground far from everyone, the moment of
// invulnerability, rocks dropped where the player was hit, the end by score target, by the clock,
// and sudden death after a tie, with 6 rocks per seat throughout; teams in Last One Standing (a
// round ends when one team has nobody left) and in Respawn (team totals, -1 for a team-mate);
// computer players never aiming at a team-mate; 8-seat matches of each mode on giant run to the
// end; and the size of a snapshot with 8 players and 48 rocks. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, createMatch, step, snapshot, spawnFlyingRock, countRocks, hasNaN, ticksFor, getWorld, surfaceDist, blockedAt, zoneAt,
  onMainRegion, ZONE, chooseTarget, applySnapshot, createView, P_FIELDS, S_FIELDS,
} from '../src/sim/index.js';
import { decodeSnapshot } from '../src/net/protocol.js';

const seatsOf = (...kinds) => kinds.map((kind) => ({ kind }));
const respawnRules = (more = {}) => ({ countdown: 0, mode: 'respawn', world: 'standard', worldSeed: 3, ...more });

/** Steps until pred(state) or max steps; returns the events seen. */
function run(st, pred, max) {
  const evs = [];
  for (let n = 0; n < max && !pred(st); n++) for (const e of step(st, null)) evs.push(e);
  return evs;
}

/** A rock thrown by `owner` (-1: nobody; 'meteor') put right onto seat's body: it hits on the next step. */
function hitWith(st, seat, owner, meteor = false) {
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  const pl = st.players[seat];
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  const rock = spawnFlyingRock(st, [pl.u[0] * c, pl.u[1] * c, pl.u[2] * c], [0, 0, 0], owner);
  rock.releaseT = -10; // long enough ago that the thrower himself can be hit
  rock.meteor = meteor;
  pl.invuln = 0;
  return step(st, null);
}

/** Rocks in the supply only (tests may add extra flying rocks with spawnFlyingRock). */
const supply = (st, n) => st.rocks.slice(0, n);

test('Respawn: +1 for a hit, -1 for hitting yourself, nothing for a meteor or a rock nobody threw', () => {
  const st = createMatch({ seed: 4, seats: seatsOf('human', 'human', 'human'), rules: respawnRules() });
  hitWith(st, 1, 0);
  assert.deepEqual(st.players.map((p) => p.score), [1, 0, 0]);
  hitWith(st, 2, 2);
  assert.deepEqual(st.players.map((p) => p.score), [1, 0, -1], 'a self-hit');
  hitWith(st, 0, -1, true);
  hitWith(st, 0, -1);
  assert.deepEqual(st.players.map((p) => p.score), [1, 0, -1], 'a meteor and an owner-less rock score nothing');
  assert.equal(st.players[0].alive, false, 'a meteor still takes you out for a moment');
  assert.equal(st.players[0].lives, st.rules.lives, 'no lives are lost in Respawn');
});

test('Respawn: gone for 3 s, back on free ground far from everyone, 2 s unhittable, rocks dropped where hit', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const st = createMatch({ seed, seats: seatsOf('human', 'human', 'human', 'human'), rules: respawnRules({ startCarried: 2, worldSeed: seed }) });
    const W = getWorld(st.rules.world, st.rules.worldSeed);
    run(st, () => false, 30);
    const pl = st.players[1];
    const where = pl.u.slice();
    assert.equal(pl.carried, 2);
    const ev = hitWith(st, 1, 0);
    assert.ok(ev.some((e) => e.type === 'eliminated' && e.seat === 1 && e.back === C.RESPAWN_DELAY));
    assert.equal(pl.alive, false);
    assert.equal(pl.carried, 0);
    // His two rocks lie where he was hit (within a step or so of it), and the one that hit him too.
    const near = supply(st, 24).filter((r) => r.mode === 'ground' && surfaceDist(where, r.p.map((x) => x / Math.hypot(...r.p)), W.radius) < 1.3);
    assert.ok(near.length >= 2, `rocks dropped where he was hit (${near.length})`);
    // Commands while gone do nothing.
    const back = [];
    let ticks = 0;
    while (pl.alive === false && ticks < ticksFor(5)) {
      for (const e of step(st, [{ seat: 1, type: 'walk', target: [0, 0, 1] }])) back.push(e);
      ticks++;
    }
    assert.ok(Math.abs(ticks * C.DT - C.RESPAWN_DELAY) < 0.02, `back after ${(ticks * C.DT).toFixed(2)} s`);
    assert.ok(back.some((e) => e.type === 'respawn' && e.seat === 1));
    // Free ground, far from everyone else.
    assert.ok(!blockedAt(W, pl.u, 0) && onMainRegion(W, pl.u) && zoneAt(W, pl.u) === ZONE.NONE, 'free ground');
    for (const o of st.players) if (o !== pl) assert.ok(surfaceDist(o.u, pl.u, W.radius) >= C.RESPAWN_FAR, `at least ${C.RESPAWN_FAR} from seat ${o.seat + 1}`);
    assert.ok(Math.abs(pl.invuln - C.RESPAWN_INVULN) < 0.02);
    // Unhittable for 2 s: a rock on him does nothing.
    const scoreBefore = st.players[0].score;
    const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
    const rk = spawnFlyingRock(st, [pl.u[0] * c, pl.u[1] * c, pl.u[2] * c], [0, 0, 0], 0);
    rk.releaseT = -10;
    step(st, null);
    assert.equal(pl.alive, true, 'not hit while unhittable');
    assert.equal(st.players[0].score, scoreBefore);
  }
});

test('Respawn: the score target ends the match; so does the clock; a tie at the clock goes to sudden death', () => {
  // Target.
  const a = createMatch({ seed: 7, seats: seatsOf('human', 'human'), rules: respawnRules({ scoreTarget: 10 }) });
  for (let k = 0; k < 9; k++) { hitWith(a, 1, 0); run(a, (s) => s.players[1].alive, ticksFor(4)); }
  assert.equal(a.phase, 'play');
  hitWith(a, 1, 0);
  assert.equal(a.phase, 'matchEnd');
  assert.equal(a.endReason, 'target');
  assert.deepEqual(a.matchWinners, [0]);
  assert.deepEqual(a.players.map((p) => p.place), [1, 2]);
  // The clock, with a leader.
  const b = createMatch({ seed: 8, seats: seatsOf('human', 'human', 'human'), rules: respawnRules({ matchTime: 20, scoreTarget: 0 }) });
  hitWith(b, 0, 2);
  run(b, (s) => s.phase !== 'play', ticksFor(30));
  assert.equal(b.phase, 'matchEnd');
  assert.equal(b.endReason, 'time');
  assert.ok(Math.abs(b.tick * C.DT - 20) < 0.05, `ended at ${(b.tick * C.DT).toFixed(2)} s`);
  assert.deepEqual(b.matchWinners, [2]);
  // A tie at the clock: sudden death, no time limit; the next point wins.
  const c = createMatch({ seed: 9, seats: seatsOf('human', 'human', 'human'), rules: respawnRules({ matchTime: 10, scoreTarget: 0 }) });
  hitWith(c, 1, 0); hitWith(c, 0, 1);
  const evs = run(c, (s) => s.sudden, ticksFor(15));
  assert.equal(c.phase, 'play');
  assert.equal(c.sudden, true);
  assert.equal(c.phaseEndTick, -1, 'no time limit');
  assert.ok(evs.some((e) => e.type === 'sudden'));
  run(c, () => false, ticksFor(30));
  assert.equal(c.phase, 'play', 'still tied: still playing');
  run(c, (s) => s.players.every((p) => p.alive), ticksFor(5));
  hitWith(c, 2, 1);
  assert.equal(c.phase, 'matchEnd');
  assert.equal(c.endReason, 'sudden');
  assert.deepEqual(c.matchWinners, [1]);
  // The snapshot says sudden death to the clients.
  const d = createMatch({ seed: 9, seats: seatsOf('human', 'human'), rules: respawnRules({ matchTime: 2, scoreTarget: 0 }) });
  run(d, (s) => s.sudden, ticksFor(3));
  const view = applySnapshot(createView(), JSON.parse(JSON.stringify(snapshot(d))));
  assert.equal(view.sudden, true);
});

test('Respawn: computer players play a whole match with 6 rocks per seat throughout, and no rounds', () => {
  const st = createMatch({ seed: 11, seats: Array.from({ length: 4 }, () => ({ kind: 'bot' })), rules: { mode: 'respawn', matchTime: 120, scoreTarget: 0, world: 'standard' } });
  const total = 24;
  let ok = true, maxRound = 0, respawns = 0;
  while (st.phase !== 'matchEnd' && st.tick < ticksFor(400)) {
    for (const e of step(st, null)) if (e.type === 'respawn') respawns++;
    maxRound = Math.max(maxRound, st.round);
    const c = countRocks(st);
    const carried = st.players.reduce((a, p) => a + p.carried, 0);
    if (c.total !== total || c.ground + c.held + c.flying + c.incoming !== total || c.held !== carried) ok = false;
    if (hasNaN(st)) { ok = false; break; }
  }
  assert.ok(ok, 'rocks conserved, no NaN');
  assert.equal(st.phase, 'matchEnd');
  assert.equal(maxRound, 1, 'one period, no rounds');
  assert.ok(respawns > 3, `players came back (${respawns})`);
  assert.ok(st.matchWinners.length >= 1);
});

test('teams, Last One Standing: the round ends when one team has nobody left; every member of the winning team gets it', () => {
  const st = createMatch({ seed: 12, seats: [{ kind: 'human', team: 0 }, { kind: 'human', team: 1 }, { kind: 'human', team: 0 }, { kind: 'human', team: 1 }],
    rules: { countdown: 0, lives: 1, teams: true, world: 'standard' } });
  assert.deepEqual(st.players.map((p) => p.team), [0, 1, 0, 1]);
  hitWith(st, 1, 0);
  assert.equal(st.phase, 'play', 'team B still has seat 4');
  hitWith(st, 0, 3);
  assert.equal(st.phase, 'play', 'and team A seat 3');
  hitWith(st, 3, 2);
  assert.equal(st.phase, 'roundEnd');
  assert.equal(st.endReason, 'last');
  assert.deepEqual(st.winners, [0, 2], 'team A, including the member who was out');
  assert.deepEqual(st.players.map((p) => p.wins), [1, 0, 1, 0]);
  // A team-mate's rock still hurts.
  run(st, (s) => s.phase === 'play', ticksFor(10));
  hitWith(st, 2, 0);
  assert.equal(st.players[2].alive, false, 'hit by his own team-mate');
  // The match: first team to 3 round wins.
  const m = createMatch({ seed: 13, seats: [{ kind: 'human', team: 0 }, { kind: 'human', team: 1 }, { kind: 'human', team: 1 }],
    rules: { countdown: 0, roundEndPause: 0.1, lives: 1, teams: true, world: 'standard' } });
  for (let r = 0; r < 3; r++) { run(m, (s) => s.phase === 'play', ticksFor(5)); hitWith(m, 0, 1); }
  assert.equal(m.phase, 'matchEnd');
  assert.deepEqual(m.matchWinners, [1, 2]);
});

test('teams, Respawn: team totals decide; a hit on a team-mate scores -1 for the team', () => {
  const st = createMatch({ seed: 14, seats: [{ kind: 'human', team: 0 }, { kind: 'human', team: 0 }, { kind: 'human', team: 1 }, { kind: 'human', team: 1 }],
    rules: respawnRules({ teams: true, scoreTarget: 3 }) });
  const total = (t) => st.players.filter((p) => p.team === t).reduce((a, p) => a + p.score, 0);
  hitWith(st, 2, 0); // A hits B: +1
  hitWith(st, 3, 1); // A hits B: +1
  hitWith(st, 1, 0); // A hits a team-mate: -1
  assert.deepEqual([total(0), total(1)], [1, 0]);
  assert.equal(st.players[0].score, 0, '+1 then -1');
  run(st, (s) => s.players.every((p) => p.alive), ticksFor(5));
  hitWith(st, 2, 1); hitWith(st, 3, 0);
  assert.equal(total(0), 3);
  assert.equal(st.phase, 'matchEnd');
  assert.equal(st.endReason, 'target');
  assert.deepEqual(st.matchWinners, [0, 1], 'the whole team wins');
});

test('computer players never choose a team-mate as target (500 decisions), and plan no throw through one', () => {
  let decisions = 0, mates = 0;
  for (let seed = 1; decisions < 500 && seed < 200; seed++) {
    const st = createMatch({ seed, seats: Array.from({ length: 6 }, (_, i) => ({ kind: 'bot', team: i % 3 === 0 ? 1 : 0 })), rules: { countdown: 0, teams: true, world: 'giant' } });
    const W = getWorld(st.rules.world, st.rules.worldSeed);
    for (let k = 0; k < 200 && decisions < 500; k++) {
      for (let s = 0; s < 30; s++) step(st, null);
      for (const pl of st.players) {
        if (!pl.alive || !pl.bot) continue;
        const tg = chooseTarget(W, pl.bot, st, pl);
        if (!tg) continue;
        decisions++;
        if (tg.team === pl.team) mates++;
        if (pl.bot.plan && st.players[pl.bot.plan.target].team === pl.team) mates++;
      }
    }
  }
  assert.ok(decisions >= 500, `${decisions} decisions`);
  assert.equal(mates, 0);
});

test('8 seats on giant: a match of each mode runs to its end with no NaN', () => {
  for (const [mode, teams] of [['lms', false], ['respawn', true]]) {
    const st = createMatch({ seed: 21, seats: Array.from({ length: 8 }, () => ({ kind: 'bot' })),
      rules: { mode, teams, world: 'giant', worldSeed: 2, matchTime: 180, scoreTarget: 0, roundWins: 1 } });
    let nan = false;
    while (st.phase !== 'matchEnd' && st.tick < ticksFor(1800)) {
      step(st, null);
      if (st.tick % 60 === 0 && hasNaN(st)) { nan = true; break; }
    }
    assert.ok(!nan, `${mode}: no NaN`);
    assert.equal(st.phase, 'matchEnd', `${mode}: ended (after ${(st.tick * C.DT).toFixed(0)} s)`);
    console.log(`  8 seats on giant, ${mode}${teams ? ' in teams' : ''}: ended after ${(st.tick * C.DT).toFixed(0)} s (${st.endReason})`);
  }
});

test('a snapshot of 8 players and 48 rocks is under 4 KB as JSON, even at its largest', () => {
  const st = createMatch({ seed: 1, seats: Array.from({ length: 8 }, () => ({ kind: 'bot' })), rules: { teams: true, mode: 'respawn' } });
  for (const pl of st.players) {
    pl.u = [-0.123456, -0.654321, -0.746789]; pl.facing = [-0.98765, -0.12345, -0.0987];
    pl.target = [-0.57735, -0.57735, -0.57735]; pl.aiming = true; pl.aimPower = 11.99;
    pl.lives = 9; pl.hits = 123456; pl.wins = 99; pl.invuln = 1.49; pl.score = -123; pl.respawnT = 2.99;
    pl.pendingThrow = { dir: [1, 0, 0], power: 5, seq: 1, until: 1 };
  }
  for (const rk of st.rocks) {
    rk.mode = 'flying'; rk.p = [-59.12345, -59.12345, -59.12345]; rk.v = [-15.98765, -15.98765, -15.98765];
    rk.owner = 7; rk.seq = 2147483647;
  }
  st.winners = [0, 1, 2, 3, 4, 5, 6, 7]; st.matchWinners = [0, 2, 4, 6]; st.sudden = true; st.endReason = 'sudden';
  const snap = snapshot(st);
  const text = JSON.stringify(snap);
  assert.ok(decodeSnapshot(JSON.parse(text)), 'the protocol accepts it');
  const typical = createMatch({ seed: 2, seats: Array.from({ length: 8 }, () => ({ kind: 'bot' })), rules: { world: 'giant', countdown: 0 } });
  for (let i = 0; i < ticksFor(20); i++) step(typical, null);
  console.log(`  snapshot, 8 players and 48 rocks: largest ${text.length} bytes; typical ${JSON.stringify(snapshot(typical)).length} bytes`);
  assert.ok(text.length < 4096, `${text.length} bytes`);
  // The teams and scores come through.
  const v = applySnapshot(createView(), JSON.parse(text));
  assert.deepEqual(v.players.map((p) => p.team), st.players.map((p) => p.team));
  assert.ok(v.players.every((p) => p.score === -123 && p.queued && Math.abs(p.respawnT - 2.99) < 0.005));
  assert.equal(snap[S_FIELDS.PLAYERS][0][P_FIELDS.SCORE], -123);
});
