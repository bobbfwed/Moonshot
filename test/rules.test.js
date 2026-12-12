// Tests for the match rules: seat counts and spawn spacing, the round and match flow, players
// out until the next round, swapping a seat between a person and a bot, and determinism.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { C, createMatch, step, setSeatKind, spawnFlyingRock, countRocks, hasNaN, hashState, dot, ticksFor, R0 } from '../src/sim/index.js';

const seatsOf = (...kinds) => kinds.map((kind) => ({ kind }));
const bots = (n) => seatsOf(...Array(n).fill('bot'));

/** Steps until `pred(state)` is true or `max` steps pass; returns the steps taken. */
function stepUntil(st, pred, max, cmds = null) {
  let n = 0;
  while (!pred(st) && n < max) { step(st, cmds); n++; }
  return n;
}

/** Drops a rock right onto a player's body: a guaranteed hit on the next step. */
function hitNow(st, seat) {
  const u = st.players[seat].u;
  const c = C.R + C.BODY_CENTRE_HEIGHT;
  spawnFlyingRock(st, [u[0] * c, u[1] * c, u[2] * c], [0, 0, 0], -1);
  st.players[seat].invuln = 0;
  step(st, null);
}

for (const n of [2, 3, 4]) {
  test(`${n} seats: 6 rocks per seat, conserved; an all-bot match runs to a match winner with no NaN`, () => {
    const st = createMatch({ seed: 40 + n, seats: bots(n) });
    assert.equal(st.players.length, n);
    assert.equal(st.rocks.length, 6 * n);
    const total = st.rocks.length;
    let steps = 0, conserved = true, nan = false, rounds = new Set();
    const max = ticksFor(60 * 60); // an hour of play at most
    while (st.phase !== 'matchEnd' && steps < max) {
      step(st, null);
      steps++;
      rounds.add(st.round);
      const c = countRocks(st);
      const carried = st.players.reduce((a, p) => a + p.carried, 0);
      if (c.ground + c.held + c.flying + c.incoming !== total || c.held !== carried) conserved = false;
      if (hasNaN(st)) { nan = true; break; }
    }
    assert.ok(conserved, 'rocks conserved');
    assert.ok(!nan, 'no NaN');
    assert.equal(st.phase, 'matchEnd', `match ended (after ${(steps * C.DT).toFixed(0)} s, ${rounds.size} rounds)`);
    assert.equal(st.matchWinners.length, 1);
    const w = st.players[st.matchWinners[0]].wins;
    assert.ok(w >= 3, 'winner has 3 round wins');
    assert.ok(st.players.every((p) => p.seat === st.matchWinners[0] || p.wins < w), 'winner is alone at the top');
  });
}

test('spawns: 2 opposite, 3 at 120 degrees on a great circle, 4 on a tetrahedron', () => {
  const angles = (st) => {
    const out = [];
    for (let i = 0; i < st.players.length; i++) {
      for (let j = i + 1; j < st.players.length; j++) out.push(Math.acos(Math.max(-1, Math.min(1, dot(st.players[i].u, st.players[j].u)))) * 180 / Math.PI);
    }
    return out;
  };
  for (const seed of [1, 2, 3]) {
    assert.ok(angles(createMatch({ seed, seats: bots(2) })).every((a) => Math.abs(a - 180) < 0.01));
    assert.ok(angles(createMatch({ seed, seats: bots(3) })).every((a) => Math.abs(a - 120) < 0.01));
    assert.ok(angles(createMatch({ seed, seats: bots(4) })).every((a) => Math.abs(a - 109.47) < 0.01));
  }
});

test('phases come in order with the right durations', () => {
  const st = createMatch({ seed: 5, seats: seatsOf('human', 'human'), rules: { roundTime: 10 } });
  const seen = [];
  let tick = 0;
  const max = ticksFor(60);
  while (seen.length < 6 && tick < max) {
    for (const ev of step(st, null)) if (ev.type === 'phase') seen.push([ev.phase, ev.tick, ev.round]);
    tick++;
  }
  // Round 1's countdown starts at tick 0 (createMatch), so the first event is play.
  assert.equal(st.rules.countdown, 3);
  assert.deepEqual(seen.map((s) => s[0]), ['play', 'roundEnd', 'countdown', 'play', 'roundEnd', 'countdown']);
  assert.equal(seen[0][1], ticksFor(3), 'countdown 3 s');
  assert.equal(seen[1][1] - seen[0][1], ticksFor(10), 'round time 10 s');
  assert.equal(seen[2][1] - seen[1][1], ticksFor(4), 'round end pause 4 s');
  assert.equal(seen[3][1] - seen[2][1], ticksFor(3), 'countdown 3 s');
  assert.equal(seen[3][2], 2, 'second round');
  // Two people who never move tie on lives: both win the round.
  assert.deepEqual(st.players.map((p) => p.wins), [2, 2]);
});

test('first to 3 round wins ends the match; a tie at the top with 3 plays another round', () => {
  const rules = { roundTime: 1, countdown: 0.5, roundEndPause: 0.5 };
  const st = createMatch({ seed: 9, seats: seatsOf('human', 'human', 'human'), rules });
  /** Plays one round where `losers` lose a life (so the others win on time). */
  const round = (losers) => {
    stepUntil(st, (s) => s.phase === 'play', ticksFor(5));
    for (const s of losers) hitNow(st, s);
    const r = st.round;
    stepUntil(st, (s) => s.phase !== 'play', ticksFor(5));
    assert.equal(st.endReason, 'time');
    return r;
  };
  round([1, 2]); round([1, 2]);
  assert.deepEqual(st.players.map((p) => p.wins), [2, 0, 0]);
  round([2]); // 0 and 1 tie: both win
  assert.deepEqual(st.players.map((p) => p.wins), [3, 1, 0]);
  assert.equal(st.phase, 'matchEnd');
  assert.deepEqual(st.matchWinners, [0]);

  // Tied at the top with enough wins: another round.
  const s2 = createMatch({ seed: 9, seats: seatsOf('human', 'human'), rules });
  for (let k = 0; k < 3; k++) {
    stepUntil(s2, (s) => s.phase === 'play', ticksFor(5));
    stepUntil(s2, (s) => s.phase !== 'play', ticksFor(5));
  }
  assert.deepEqual(s2.players.map((p) => p.wins), [3, 3]);
  assert.equal(s2.phase, 'roundEnd', 'tied at 3: no match winner yet');
  stepUntil(s2, (s) => s.phase === 'play', ticksFor(5));
  hitNow(s2, 1);
  stepUntil(s2, (s) => s.phase !== 'play', ticksFor(5));
  assert.equal(s2.phase, 'matchEnd');
  assert.deepEqual(s2.matchWinners, [0]);
});

test('an eliminated player is out until the next round', () => {
  const st = createMatch({ seed: 11, seats: seatsOf('human', 'human', 'human'), rules: { roundTime: 8, countdown: 0, lives: 1 } });
  hitNow(st, 2);
  const pl = st.players[2];
  assert.equal(pl.alive, false);
  assert.equal(pl.carried, 0, 'dropped its rocks');
  const u0 = pl.u.slice();
  const target = [-u0[0], -u0[1], -u0[2] + 0.1];
  for (let i = 0; i < 120; i++) step(st, [{ seat: 2, type: 'walk', target }]);
  assert.deepEqual(pl.u, u0, 'commands from an eliminated player do nothing');
  assert.equal(st.phase, 'play', 'two left: the round goes on');
  stepUntil(st, (s) => s.round === 2, ticksFor(20));
  assert.equal(st.players[2].alive, true, 'back for the next round');
  assert.equal(st.players[2].lives, 1);
});

test('setSeatKind mid-round: a bot takes over at once and plays; a person takes it back', () => {
  const st = createMatch({ seed: 21, seats: seatsOf('human', 'human'), rules: { countdown: 0 } });
  for (let i = 0; i < 120; i++) step(st, null);
  const u0 = st.players[1].u.slice();
  assert.ok(setSeatKind(st, 1, 'bot'));
  assert.equal(st.players[1].kind, 'bot');
  let moved = false, acted = false;
  for (let i = 0; i < ticksFor(6) && !acted; i++) {
    const ev = step(st, null);
    if (dot(st.players[1].u, u0) < 0.9999) moved = true;
    if (ev.some((e) => e.type === 'thrown' && e.seat === 1)) acted = true;
    if (st.players[1].aiming) acted = true;
  }
  assert.ok(moved || acted, 'the bot plays');
  // Commands for a bot seat are ignored.
  const odd = [0.6, 0.0, 0.8];
  step(st, [{ seat: 1, type: 'walk', target: odd }]);
  const tg = st.players[1].target;
  assert.ok(!tg || Math.abs(dot(tg, odd) - 1) > 1e-9, 'a walk command for a bot seat is ignored');
  assert.ok(setSeatKind(st, 1, 'human'));
  assert.equal(st.players[1].bot, null);
  assert.equal(st.players[1].target, null, 'a person takes over standing still');
  assert.equal(setSeatKind(st, 7, 'bot'), false, 'bad seat');
  assert.equal(setSeatKind(st, 0, 'robot'), false, 'bad kind');
});

test('throws: seq is copied onto the rock; a throw during the cooldown waits for it', () => {
  const st = createMatch({ seed: 4, seats: seatsOf('human', 'human'), rules: { countdown: 0, startCarried: 2 } });
  const pl = st.players[0];
  const dir = [pl.facing[0], pl.facing[1], pl.facing[2]];
  let ev = step(st, [{ seat: 0, type: 'throw', dir, power: 7, seq: 5 }, { seat: 0, type: 'throw', dir, power: 7, seq: 6 }]);
  const first = ev.filter((e) => e.type === 'thrown');
  assert.equal(first.length, 1);
  assert.equal(first[0].seq, 5);
  assert.equal(st.rocks[first[0].rock].seq, 5);
  let second = null;
  for (let i = 0; i < 60 && !second; i++) {
    ev = step(st, null);
    second = ev.find((e) => e.type === 'thrown');
  }
  assert.ok(second, 'the queued throw went');
  assert.equal(second.seq, 6);
  assert.ok(Math.abs((second.tick - first[0].tick) * C.DT - C.THROW_COOLDOWN) < 0.02, 'right after the cooldown');
  assert.equal(pl.carried, 0);
  assert.ok(Math.abs(Math.hypot(...st.rocks[second.rock].p) - R0) < 0.5);
});

test('determinism: same seed and command log give identical hashes every 100 steps', () => {
  // A scripted log for two people beside two bots: walks, aims, throws.
  const log = [];
  let x = 77;
  const rnd = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 4294967296; };
  for (let tick = 0; tick < ticksFor(40); tick++) {
    if (rnd() < 0.02) {
      const seat = rnd() < 0.5 ? 0 : 1;
      const r = rnd();
      const v = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
      const l = Math.hypot(...v);
      const unit = v.map((c) => c / l);
      if (r < 0.5) log.push([tick, { seat, type: 'walk', target: unit }]);
      else if (r < 0.6) log.push([tick, { seat, type: 'aim', dir: unit }]);
      else if (r < 0.7) log.push([tick, { seat, type: 'stop' }]);
      else log.push([tick, { seat, type: 'throw', dir: unit, power: 3 + rnd() * 6, seq: tick }]);
    }
  }
  const run = () => {
    const st = createMatch({ seed: 99, seats: seatsOf('human', 'human', 'bot', 'bot') });
    const hashes = [];
    let k = 0;
    for (let tick = 0; tick < ticksFor(40); tick++) {
      const cmds = [];
      while (k < log.length && log[k][0] === tick) cmds.push(JSON.parse(JSON.stringify(log[k++][1])));
      step(st, cmds);
      if (st.tick % 100 === 0) hashes.push(hashState(st));
    }
    return hashes;
  };
  const a = run(), b = run();
  assert.equal(a.length, 48);
  assert.deepEqual(a, b);
  assert.ok(new Set(a).size > 40, 'the state changes over time');
});
