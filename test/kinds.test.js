// Tests for the rock kinds of 0.0.07 (src/sim/rocks.js): the share and placement over seeds 1-50 on
// every world; a heavy rock's speed and knock-back; the splitter's split, its fan, one life at most
// per split, its parts vanishing and its return as a meteor; the mine arming, not being picked up,
// going off for everyone in reach (its thrower too), scoring in Respawn, timing out and returning;
// 6 rocks per seat through 300 s of all-computer play on every world; "special rocks off"; swapping
// the rocks in hand; the aim preview for a splitter and a mine against what the sim does; and the
// snapshot at its worst with parts and mines. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, createMatch, step, getWorld, height, KIND, ROCK_KINDS, assignKinds, kindOf, throwSpeed, countRocks, hasNaN, ticksFor,
  norm, tangentOf, slide, WORLD_IDS, snapshot, predictPath, spawnFlyingRock, surfaceDist, applySnapshot, createView, launchState,
} from '../src/sim/index.js';
import { decodeSnapshot } from '../src/net/protocol.js';

const humans = (n) => Array.from({ length: n }, () => ({ kind: 'human' }));
const worldOf = (st) => getWorld(st.rules.world, st.rules.worldSeed);
function stand(st, i, u, f = [1, 0, 0]) {
  const W = worldOf(st), pl = st.players[i];
  pl.u = norm(u); pl.gh = height(W, pl.u); pl.vel = [0, 0, 0]; pl.air = false; pl.target = null; pl.facing = tangentOf(pl.u, f); pl.invuln = 0;
  return pl;
}
function give(st, i, kind) {
  const pl = st.players[i];
  const r = st.rocks.find((k) => k.mode === 'ground' && k.kind === kind) || st.rocks.find((k) => k.mode === 'ground');
  // First in hand (so it is the one thrown); a third rock goes back to the ground.
  r.kind = kind; r.mode = 'held'; r.holder = i; pl.hand.unshift(r.id); pl.carried++;
  while (pl.hand.length > C.MAX_CARRY) { const o = st.rocks[pl.hand.pop()]; o.mode = 'ground'; o.holder = -1; pl.carried--; }
  return r;
}
function run(st, steps, cmds = null) {
  const evs = [];
  for (let i = 0; i < steps; i++) for (const e of step(st, i === 0 ? cmds : null)) evs.push(e);
  return evs;
}

test('kinds: about three in four plain, at least one special in eight, none beside a spawn at the start (seeds 1-50, every world)', () => {
  let plain = 0, all = 0, worstNear = 0;
  for (const world of WORLD_IDS) {
    for (let seed = 1; seed <= 50; seed++) {
      const n = getWorld(world, 1).players[1];
      const st = createMatch({ seed, seats: Array.from({ length: n }, () => ({ kind: 'bot' })), rules: { world, worldSeed: seed } });
      const W = worldOf(st);
      const specials = st.rocks.filter((r) => r.kind !== KIND.PLAIN).length;
      plain += st.rocks.length - specials; all += st.rocks.length;
      assert.ok(specials >= Math.ceil(st.rocks.length / 8), `${world}/${seed}: ${specials} specials of ${st.rocks.length}`);
      for (const pl of st.players) {
        let near = 0;
        for (const r of st.rocks) {
          if (r.kind === KIND.PLAIN) continue;
          if (r.mode === 'held' && r.holder === pl.seat) near++;
          else if (r.mode === 'ground' && surfaceDist(norm(r.p), pl.u, W.radius) < C.SPECIAL_SPAWN_CLEAR) near++;
        }
        worstNear = Math.max(worstNear, near);
        assert.ok(near <= 1, `${world}/${seed}: ${near} specials within reach of seat ${pl.seat}`);
      }
    }
  }
  console.log(`  kinds over seeds 1-50 on every world: ${(100 * plain / all).toFixed(1)}% plain; at most ${worstNear} special within reach of a spawn`);
  assert.ok(plain / all > 0.7 && plain / all < 0.8);
  const k = assignKinds({ worldSeed: 9, specialRocks: true }, 48);
  for (const kd of ROCK_KINDS.slice(1)) assert.equal(k.filter((x) => x === kd.id).length, Math.round(kd.share * 48), kd.name);
});

test('kinds: "special rocks" off gives only plain rocks', () => {
  const st = createMatch({ seed: 1, seats: humans(4), rules: { specialRocks: false } });
  assert.ok(st.rocks.every((r) => r.kind === KIND.PLAIN) && st.frags.length === 0);
});

test('heavy: 80% of the speed for the same drag, never past ring speed by more than 3%; a hit knocks back, and he cannot act until landing plus 0.3 s', () => {
  const W = getWorld('standard', 1);
  assert.ok(Math.abs(throwSpeed(W, KIND.HEAVY, 6) - 4.8) < 1e-9);
  assert.ok(Math.abs(throwSpeed(W, KIND.HEAVY, W.maxThrow) - 1.03 * W.ring) < 1e-9);
  assert.ok(throwSpeed(W, KIND.HEAVY, W.maxThrow) < W.lost, 'cannot escape');
  const st = createMatch({ seed: 2, seats: humans(2), rules: { countdown: 0, world: 'flat', specialRocks: false } });
  const pl = stand(st, 0, [0, 0, 1]);
  stand(st, 1, [0, 0, -1]);
  const Wf = worldOf(st);
  const c = Wf.radius + C.BODY_CENTRE_HEIGHT;
  const rk = spawnFlyingRock(st, [0, -0.3, c], [0, 4, 0], 1, KIND.HEAVY);
  rk.releaseT = -10;
  const lives = pl.lives;
  const evs = run(st, 2);
  assert.ok(evs.some((e) => e.type === 'hit' && e.kind === KIND.HEAVY) && evs.some((e) => e.type === 'knock'));
  assert.equal(pl.lives, lives - 1);
  assert.ok(pl.air && pl.knocked);
  let landedAt = -1;
  for (let i = 0; i < ticksFor(3) && landedAt < 0; i++) for (const e of step(st, null)) if (e.type === 'jumpLand') landedAt = st.t;
  assert.ok(landedAt > 0);
  // Cannot walk until landing + 0.3 s; can after.
  step(st, [{ seat: 0, type: 'walk', target: [0, 1, 0] }]);
  assert.equal(pl.target, null, 'no walking just after landing');
  while (st.t < landedAt + C.KNOCK_STUN + 0.02) step(st, null);
  step(st, [{ seat: 0, type: 'walk', target: [0, 1, 0] }]);
  assert.ok(pl.target, 'walking again after the pause');
});

test('splitter: at 1.2 s three parts fanning 8 degrees each side at the same speed; one life at most from one split; the parts vanish and the splitter returns as a meteor', () => {
  const st = createMatch({ seed: 2, seats: humans(2), rules: { countdown: 0, world: 'flat', specialRocks: false } });
  const W = worldOf(st);
  const pl = stand(st, 0, [0, 0, 1]);
  const target = stand(st, 1, slide([0, 0, 1], [1, 0, 0], 11 / W.radius)[0]);
  const rk = give(st, 0, KIND.SPLITTER);
  if (rk.frag0 < 0) { rk.frag0 = st.frags.length; for (let j = 0; j < 3; j++) st.frags.push({ id: st.frags.length, parent: rk.id, mode: 'none', p: [0, 0, 0], v: [0, 0, 0], owner: -1, seq: 0, releaseT: 0, meteor: false, kind: KIND.SPLITTER, frag: true }); }
  const evs = run(st, ticksFor(1.2) + 1, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: 7, seq: 1 }]);
  assert.ok(evs.some((e) => e.type === 'split' && e.rock === rk.id), 'split');
  const parts = st.frags.filter((f) => f.parent === rk.id && f.mode === 'flying');
  assert.equal(parts.length, 3);
  const sp = parts.map((f) => Math.hypot(...f.v));
  assert.ok(Math.max(...sp) - Math.min(...sp) < 1e-9, 'speed kept');
  const angle = (a, b) => Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)))) * 180 / Math.PI;
  const a1 = angle(parts[0].v, parts[1].v), a2 = angle(parts[1].v, parts[2].v);
  console.log(`  splitter: parts at ${a1.toFixed(2)} and ${a2.toFixed(2)} degrees, speed ${sp[0].toFixed(3)}`);
  assert.ok(Math.abs(a1 - 8) < 0.2 && Math.abs(a2 - 8) < 0.2);
  // All three parts put on the second player's body together: one life only.
  const c = W.radius + target.gh + C.BODY_CENTRE_HEIGHT;
  for (const f of parts) { f.p = target.u.map((x) => x * c); f.v = [0, 0, 0]; f.releaseT = -10; }
  const lives = target.lives;
  const e2 = run(st, 2);
  assert.equal(e2.filter((e) => e.type === 'hit' && e.seat === 1).length, 1);
  const warnTick = { at: -1 };
  const watch = (evs) => { for (const e of evs) if (e.type === 'meteorWarn' && e.rock === rk.id) { warnTick.at = e.tick; assert.equal(e.delay, C.METEOR_DELAY); } };
  assert.equal(target.lives, lives - 1);
  // The other two pass through him (he cannot be hit just now) and fall: gone when they land.
  watch(run(st, ticksFor(1)));
  assert.ok(warnTick.at > 0, 'the last part gone: back as a meteor 5 s later');
  assert.equal(target.lives, lives - 1, 'still one life from the split');
  assert.ok(st.frags.every((f) => f.mode === 'none'), 'parts gone');
  assert.equal(rk.mode, 'incoming');
  assert.ok(rk.timer > 0 && rk.timer <= C.METEOR_DELAY, 'coming back as a meteor');
});

test('mine: arms 1.5 s after landing, cannot be picked up, goes off within 1.6 for everyone, its thrower too; Respawn scores it; it times out after 30 s and returns', () => {
  const st = createMatch({ seed: 2, seats: humans(3), rules: { countdown: 0, world: 'flat', mode: 'respawn', specialRocks: false } });
  const W = worldOf(st);
  const thrower = stand(st, 0, [0, 0, 1]);
  stand(st, 1, [0, 1, 0]); stand(st, 2, [0, -1, 0]);
  const rk = give(st, 0, KIND.MINE);
  run(st, ticksFor(3), [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: 4, seq: 1 }]);
  assert.equal(rk.mode, 'mine');
  // Before it arms, nothing; walking onto it does not pick it up.
  const at = norm(rk.p);
  rk.timer = 0; rk.armed = false;
  stand(st, 1, slide(at, tangentOf(at, [0, 0, 1]), 3 / W.radius)[0]);
  stand(st, 2, slide(at, tangentOf(at, [0, 1, 0]), 3 / W.radius)[0]);
  stand(st, 0, at);
  let evs = run(st, ticksFor(1.4));
  assert.ok(!evs.some((e) => e.type === 'pickup' && e.rock === rk.id) && rk.mode === 'mine' && !rk.armed, 'not picked up, not armed');
  // It arms at 1.5 s with its thrower on it: he is hit (-1 in Respawn), and so is anyone within 1.6.
  stand(st, 1, slide(at, tangentOf(at, [0, 0, 1]), 1.4 / W.radius)[0]);
  evs = run(st, ticksFor(0.2));
  assert.ok(evs.some((e) => e.type === 'mineArm') && evs.some((e) => e.type === 'blast'));
  const hits = evs.filter((e) => e.type === 'hit' && e.cause === 'mine').map((e) => e.seat).sort();
  assert.deepEqual(hits, [0, 1], 'the thrower and the one within 1.6; not the one 3 away');
  assert.equal(st.players[0].score, 0, 'thrower: +1 for the other, -1 for himself');
  assert.equal(rk.mode, 'incoming');
  // Timing out: an armed mine with nobody near is gone 30 s after arming, and returns.
  const st2 = createMatch({ seed: 3, seats: humans(2), rules: { countdown: 0, world: 'flat', specialRocks: false } });
  const m = st2.rocks.find((r) => r.mode === 'ground');
  m.kind = KIND.MINE; m.mode = 'mine'; m.owner = 0; m.timer = 0; m.armed = false;
  const mu = norm(m.p);
  for (const pl of st2.players) stand(st2, pl.seat, slide(mu, tangentOf(mu, [0, 0, 1]), (6 + pl.seat * 3) / worldOf(st2).radius)[0]);
  let gone = -1;
  for (let i = 0; i < ticksFor(33) && gone < 0; i++) { step(st2, null); for (const pl of st2.players) pl.invuln = 9; if (m.mode === 'incoming') gone = st2.t; }
  assert.ok(Math.abs(gone - (1.5 + 30)) < 0.05, `gone at ${gone}`);
});

test('swap: the two rocks in hand change order, and the throw takes the first', () => {
  const st = createMatch({ seed: 2, seats: humans(2), rules: { countdown: 0, world: 'flat', specialRocks: false } });
  stand(st, 0, [0, 0, 1]);
  const pl = st.players[0];
  pl.carried = 0; pl.hand = [];
  for (const r of st.rocks) if (r.mode === 'held' && r.holder === 0) { r.mode = 'ground'; r.holder = -1; }
  const a = give(st, 0, KIND.HEAVY), b = give(st, 0, KIND.MINE);
  assert.deepEqual(pl.hand, [b.id, a.id]);
  step(st, [{ seat: 0, type: 'swap' }]);
  assert.deepEqual(pl.hand, [a.id, b.id]);
  const evs = run(st, 2, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: 5, seq: 2 }]);
  assert.equal(evs.find((e) => e.type === 'thrown').rock, a.id);
});

test('the aim preview for a splitter and a mine matches what the sim then does', () => {
  const st = createMatch({ seed: 2, seats: humans(2), rules: { countdown: 0, world: 'standard', worldSeed: 4, specialRocks: false } });
  const W = worldOf(st);
  const pl = stand(st, 0, st.players[0].u);
  stand(st, 1, st.players[0].u.map((x) => -x));
  // Splitter: the preview's three paths (the middle one is the unsplit path; the side ones from the split state turned 8 degrees).
  const rk = give(st, 0, KIND.SPLITTER);
  if (rk.frag0 < 0) { rk.frag0 = st.frags.length; for (let j = 0; j < 3; j++) st.frags.push({ id: st.frags.length, parent: rk.id, mode: 'none', p: [0, 0, 0], v: [0, 0, 0], owner: -1, seq: 0, releaseT: 0, meteor: false, kind: KIND.SPLITTER, frag: true }); }
  const dir = pl.facing.slice(), power = 6.4;
  const ls = launchState(W, pl.u, dir, throwSpeed(W, KIND.SPLITTER, power));
  let sp = null, sv = null;
  const main = predictPath(W, ls.p, ls.v, { t0: st.t, onStep: (p, t, v) => { if (!sp && t >= 1.2 - 1e-9) { sp = p.slice(); sv = v.slice(); } return false; } });
  const lands = [main.landPoint];
  for (const s of [-1, 1]) {
    const a = s * kindOf(KIND.SPLITTER).split.fan, c = Math.cos(a), sn = Math.sin(a);
    const u = norm(sp), cr = [u[1] * sv[2] - u[2] * sv[1], u[2] * sv[0] - u[0] * sv[2], u[0] * sv[1] - u[1] * sv[0]], d = u[0] * sv[0] + u[1] * sv[1] + u[2] * sv[2];
    const v2 = sv.map((x, k) => x * c + cr[k] * sn + u[k] * d * (1 - c));
    lands.push(predictPath(W, sp, v2, { t0: st.t + 1.2 }).landPoint);
  }
  for (const p of st.players) p.invuln = 99;
  const evs = run(st, ticksFor(8), [{ seat: 0, type: 'throw', dir, power, seq: 3 }]);
  const got = evs.filter((e) => e.type === 'landed' && e.frag).map((e) => e.at);
  assert.equal(got.length, 3, 'three parts landed');
  for (const g of got) {
    // (The event gives the part's centre, the preview the ground below it: compared along the ground.)
    const gu = norm(g);
    const best = Math.min(...lands.filter(Boolean).map((l) => surfaceDist(gu, norm(l), W.radius)));
    assert.ok(best < 0.05, `a part landed ${best} from the preview`);
  }
  // Mine: it lies where the preview lands.
  const mine = give(st, 0, KIND.MINE);
  const l2 = launchState(W, pl.u, dir, throwSpeed(W, KIND.MINE, 4.5));
  const pm = predictPath(W, l2.p, l2.v, { t0: st.t });
  run(st, ticksFor(4), [{ seat: 0, type: 'throw', dir, power: 4.5, seq: 4 }]);
  assert.equal(mine.mode, 'mine');
  assert.ok(Math.hypot(...mine.p.map((x, k) => x - pm.landPoint[k])) < 0.05);
});

test('6 rocks per seat through 300 s of all-computer play on every world with special rocks on (no NaN)', () => {
  const tally = {};
  for (const world of WORLD_IDS) {
    const n = getWorld(world, 1).players[1];
    const st = createMatch({ seed: 11, seats: Array.from({ length: n }, (_, i) => ({ kind: 'bot', level: ['easy', 'normal', 'hard'][i % 3] })), rules: { world, worldSeed: 5, mode: 'respawn', matchTime: 300, scoreTarget: 0, countdown: 0 } });
    for (let i = 0; i < ticksFor(300) && st.phase === 'play'; i++) {
      for (const e of step(st, null)) tally[e.type] = (tally[e.type] || 0) + 1;
      if (i % 600 === 0) {
        const c = countRocks(st);
        assert.equal(c.total, 6 * n);
        assert.equal(c.ground + c.held + c.flying + c.incoming, c.total, `${world}: ${JSON.stringify(c)}`);
        assert.equal(c.held, st.players.reduce((a, p) => a + p.carried, 0));
        assert.ok(!hasNaN(st), world);
      }
    }
  }
  console.log(`  300 s on every world: ${['split', 'blast', 'caught', 'catchMiss', 'jump', 'knock'].map((k) => `${k} ${tally[k] || 0}`).join(', ')}`);
  assert.ok(tally.split > 0 && tally.blast > 0 && tally.jump > 0);
});

test('a snapshot of 8 players, 48 rocks, splitter parts and armed mines at their worst is under 4.5 KB', () => {
  const st = createMatch({ seed: 1, seats: Array.from({ length: 8 }, () => ({ kind: 'bot' })), rules: { teams: true, mode: 'respawn' } });
  for (const pl of st.players) {
    pl.u = [-0.123456, -0.654321, -0.746789]; pl.facing = [-0.98765, -0.12345, -0.0987];
    pl.target = [-0.57735, -0.57735, -0.57735]; pl.aiming = true; pl.aimPower = 11.99;
    pl.lives = 9; pl.hits = 123456; pl.wins = 99; pl.invuln = 1.49; pl.score = -123; pl.respawnT = 2.99;
    pl.pendingThrow = { dir: [1, 0, 0], power: 5, seq: 1, until: 1 };
    pl.air = true; pl.gh = 9.99; pl.fv = [-5.55, -5.55, -5.55]; pl.catchOpen = true; pl.rootUntil = st.t + 0.79; pl.knocked = true; pl.stunUntil = st.t + 0.29;
  }
  for (const rk of st.rocks) {
    if (rk.kind === KIND.MINE) { rk.mode = 'mine'; rk.p = [-59.12345, -59.12345, -59.12345]; rk.timer = 31.49; rk.owner = 7; continue; }
    if (rk.kind === KIND.SPLITTER) { rk.mode = 'split'; rk.owner = 7; rk.seq = 2147483647; continue; }
    rk.mode = 'flying'; rk.p = [-59.12345, -59.12345, -59.12345]; rk.v = [-15.98765, -15.98765, -15.98765];
    rk.owner = 7; rk.seq = 2147483647;
  }
  for (const f of st.frags) { f.mode = 'flying'; f.p = [-59.12345, -59.12345, -59.12345]; f.v = [-15.98765, -15.98765, -15.98765]; }
  st.winners = [0, 1, 2, 3, 4, 5, 6, 7]; st.matchWinners = [0, 2, 4, 6]; st.sudden = true; st.endReason = 'sudden';
  const text = JSON.stringify(snapshot(st));
  console.log(`  snapshot, 8 players (all in the air, catching, rooted), 48 rocks (${st.frags.length} parts in flight, mines laid): ${text.length} bytes`);
  assert.ok(decodeSnapshot(JSON.parse(text)), 'the protocol accepts it');
  assert.ok(text.length < 4608, `${text.length} bytes`);
  const v = applySnapshot(createView(), JSON.parse(text));
  assert.ok(v.players.every((p) => p.air && p.catching && p.rootLeft > 0.7 && p.knocked));
  assert.equal(v.frags.filter((f) => f.mode === 'flying').length, st.frags.length);
  assert.ok(v.rocks.filter((r) => r.mode === 'mine').every((r) => r.armed));
});
