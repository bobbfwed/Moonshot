// Tests for snapshots: they round-trip everything a client draws, stay small, and a client
// carrying rocks forward with advanceRocks() follows the host's rocks closely.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { C, R0, createMatch, step, snapshot, applySnapshot, createView, advanceRocks } from '../src/sim/index.js';
import { decodeSnapshot } from '../src/net/protocol.js';

const bots = (n) => Array.from({ length: n }, () => ({ kind: 'bot' }));

/** A 4-bot match run until at least `want` rocks are in the air. */
function busyMatch(seed = 3, want = 3) {
  const st = createMatch({ seed, seats: bots(4), rules: { countdown: 0, lives: 9 } });
  for (let i = 0; i < 120 * 120; i++) {
    step(st, null);
    if (i > 600 && st.rocks.filter((r) => r.mode === 'flying').length >= want) break;
  }
  return st;
}

const near = (a, b, tol, what) => {
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) <= tol, `${what}: ${a} vs ${b}`);
};

test('applySnapshot(view, snapshot(state)) reproduces every drawn field within the rounding', () => {
  for (const seed of [3, 8, 13]) {
    const st = busyMatch(seed);
    const wire = JSON.parse(JSON.stringify(snapshot(st)));
    assert.ok(decodeSnapshot(wire), 'the protocol accepts it');
    const view = applySnapshot(createView(), wire);
    assert.equal(view.tick, st.tick);
    assert.equal(view.phase, st.phase);
    assert.equal(view.round, st.round);
    assert.equal(view.phaseEndTick, st.phaseEndTick);
    assert.equal(view.playStartTick, st.playStartTick);
    assert.deepEqual(view.winners, st.winners);
    assert.deepEqual(view.matchWinners, st.matchWinners);
    assert.equal(view.endReason, st.endReason);
    assert.equal(view.players.length, st.players.length);
    for (const pl of st.players) {
      const v = view.players[pl.seat];
      for (const k of ['kind', 'alive', 'aiming', 'lives', 'carried', 'wins', 'hits', 'place']) assert.equal(v[k], pl[k], `player ${k}`);
      assert.ok(Math.abs(v.invuln - pl.invuln) <= 0.005);
      near(v.u, pl.u, 5e-5, 'u');
      near(v.facing, pl.facing, 5e-5, 'facing');
      assert.equal(!!v.target, !!pl.target);
      if (pl.target) near(v.target, pl.target, 5e-5, 'target');
      assert.equal(!!v.moveDir, !!(pl.target && !pl.aiming && pl.alive), 'moveDir while walking');
      if (pl.kind === 'bot' && pl.aiming && pl.aimPower > 0) assert.ok(Math.abs(v.aimPower - pl.aimPower) <= 0.005);
    }
    assert.equal(view.rocks.length, st.rocks.length);
    let flying = 0;
    for (const rk of st.rocks) {
      const v = view.rocks[rk.id];
      assert.equal(v.mode, rk.mode, 'rock mode');
      if (rk.mode === 'flying') {
        flying++;
        near(v.p, rk.p, 5e-4, 'p'); near(v.v, rk.v, 5e-4, 'v');
        assert.equal(v.meteor, rk.meteor);
        if (!rk.meteor) { assert.equal(v.owner, rk.owner); assert.equal(v.seq, rk.seq % 65536); }
      } else if (rk.mode === 'ground') near(v.p, rk.p, 5e-4, 'ground p');
      else if (rk.mode === 'held') { assert.equal(v.holder, rk.holder); near(v.p, rk.p, 5e-5 * R0 * 2, 'held p'); }
      else if (rk.mode === 'incoming') { near(v.mp, rk.mp, 5e-5, 'mp'); assert.ok(Math.abs(v.timer - rk.timer) <= 0.005); }
    }
    assert.ok(flying >= 3, 'some rocks were in the air');
  }
});

test('a snapshot of 4 players and 24 rocks is under 2 KB as JSON, even at its largest', () => {
  const st = createMatch({ seed: 1, seats: bots(4) });
  for (const pl of st.players) {
    pl.u = [-0.123456, -0.654321, -0.746789]; pl.facing = [-0.98765, -0.12345, -0.0987];
    pl.target = [-0.57735, -0.57735, -0.57735]; pl.aiming = true; pl.aimPower = 11.99;
    pl.lives = 9; pl.hits = 123456; pl.wins = 99; pl.invuln = 1.49;
  }
  for (const rk of st.rocks) {
    rk.mode = 'flying'; rk.p = [-10.12345, -10.12345, -10.12345]; rk.v = [-11.98765, -11.98765, -11.98765];
    rk.owner = 3; rk.seq = 2147483647;
  }
  const text = JSON.stringify(snapshot(st));
  console.log(`  largest snapshot: ${text.length} bytes; typical: ${JSON.stringify(snapshot(busyMatch())).length} bytes`);
  assert.ok(text.length < 2048, `${text.length} bytes`);
});

test('advanceRocks on a view tracks the host rocks within 0.02 over 2 s with no new snapshot', () => {
  let worst = 0, compared = 0;
  for (const seed of [3, 5, 8, 21]) {
    const st = busyMatch(seed, 4);
    const view = applySnapshot(createView(), JSON.parse(JSON.stringify(snapshot(st))));
    // Host positions per step, so a view at any time can be compared.
    const hist = [st.rocks.map((r) => (r.mode === 'flying' ? r.p.slice() : null))];
    for (let i = 0; i < 260; i++) { step(st, null); hist.push(st.rocks.map((r) => (r.mode === 'flying' ? r.p.slice() : null))); }
    // Frames of uneven length, as in a browser.
    let t = 0, x = 5;
    while (t < 2) {
      x = (x * 1103515245 + 12345) % 2147483648;
      const dt = (12 + (x % 10)) / 1000;
      advanceRocks(view, dt);
      t += dt;
      const f = t / C.DT, k = Math.floor(f), a = f - k;
      for (let id = 0; id < view.rocks.length; id++) {
        const h0 = hist[k][id], h1 = hist[k + 1][id];
        if (!h0 || !h1 || view.rocks[id].mode !== 'flying') continue;
        const p = view.rocks[id].p;
        const d = Math.hypot(p[0] - (h0[0] + (h1[0] - h0[0]) * a), p[1] - (h0[1] + (h1[1] - h0[1]) * a), p[2] - (h0[2] + (h1[2] - h0[2]) * a));
        worst = Math.max(worst, d);
        compared++;
      }
    }
  }
  console.log(`  advanceRocks worst error over 2 s: ${worst.toFixed(5)} units (${compared} comparisons)`);
  assert.ok(compared > 300);
  assert.ok(worst < 0.02, `worst ${worst}`);
});
