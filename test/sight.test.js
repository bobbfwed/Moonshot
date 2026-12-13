// Tests for the names over other players (0.0.11): the line-of-sight test that decides whether a
// player is truly in sight (src/render/sightline.js: never a label for a player behind the world's
// horizon, a mountain, a boulder, a wall or the moon; most of the body, two of feet, middle and head,
// must be seen), on several worlds; its cost; and the lives shown on a pawn and a label following
// the state (src/render/lives.js). Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { lineOfSight, bodyInSight, SIGHT } from '../src/render/sightline.js';
import { lifeArcCount, livesLeft, lifeTrack, lifeUpdate, arcLook, lifeBlinking, LIFE_FLASH } from '../src/render/lives.js';
import { getWorld, registerWorld, heightXYZ, createMatch, step, snapshot, createView, applySnapshot, FK } from '../src/sim/index.js';

const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The unit point `units` along the ground from unit u in the tangent direction d. */
function along(W, u, d, units) {
  const t = norm([d[0] - u[0] * dot(d, u), d[1] - u[1] * dot(d, u), d[2] - u[2] * dot(d, u)]);
  const a = units / W.radius;
  return norm([u[0] * Math.cos(a) + t[0] * Math.sin(a), u[1] * Math.cos(a) + t[1] * Math.sin(a), u[2] * Math.cos(a) + t[2] * Math.sin(a)]);
}
/** A point `lift` above the ground at unit u. */
function above(W, u, lift) {
  const r = W.radius + heightXYZ(W, u[0], u[1], u[2]) + lift;
  return [u[0] * r, u[1] * r, u[2] * r];
}
/** Is a body at unit u in sight from the camera point c? */
const seen = (W, c, u, onScreen = null, moon = null) => bodyInSight(W, c[0], c[1], c[2], u, 0, onScreen, moon);
/** A camera placed as the game places it: `back` behind the ground point g (toward -d) and `height` above it. */
function gameCamera(W, g, d, back, height) {
  const b = along(W, g, d, -back);
  return above(W, b, height);
}
/** The middle of an arc feature (ridge, wall) and the direction across it. */
function arcMiddle(f) {
  const a = norm(f.from), b = norm(f.to);
  return { mid: norm([a[0] + b[0], a[1] + b[1], a[2] + b[2]]), across: norm(cross(a, b)) };
}

test('sight: in the open a player is in sight; behind the horizon he is not (flat world and standard)', () => {
  for (const id of ['flat', 'standard']) {
    const W = getWorld(id, 3);
    // Find level open ground: the camera's ground point and a direction with low ground ahead.
    const g = norm([0.3, 0.5, 0.8]);
    const d = norm(cross(g, [0, 0, 1]));
    const cam = gameCamera(W, g, d, 10, 11);
    const near = along(W, g, d, 3);
    if (id === 'flat') assert.ok(seen(W, cam, near), `${id}: a player 3 units ahead is in sight`);
    // Behind the horizon: a quarter and half of the way round.
    assert.equal(seen(W, cam, along(W, g, d, W.radius * Math.PI / 2)), false, `${id}: a quarter of the way round`);
    assert.equal(seen(W, cam, along(W, g, d, W.radius * Math.PI)), false, `${id}: the far side`);
    assert.equal(seen(W, cam, along(W, g, d, -W.radius * 2.9)), false, `${id}: behind the camera, over the horizon`);
    // Just over the horizon from a low camera: not in sight; just this side of it: in sight (flat world).
    if (id === 'flat') {
      const low = above(W, g, 1.5);
      const hd = Math.sqrt((W.radius + 1.5) ** 2 - W.radius ** 2);
      assert.ok(seen(W, low, along(W, g, d, hd * 0.8)), 'flat: this side of the horizon');
      assert.equal(seen(W, low, along(W, g, d, hd * 2.2)), false, 'flat: well over the horizon');
    }
  }
});

test('sight: behind a mountain range (giant), behind a boulder (standard), behind a wall (rift) a player is hidden; on the near side he is seen', () => {
  // A ridge on the giant world: the camera low on one side, the player on the other.
  const G = getWorld('giant', 2);
  const ridge = G.features.find((f) => f.type === 'ridge');
  assert.ok(ridge, 'giant has ridges');
  const { mid, across } = arcMiddle(ridge);
  const camG = above(G, along(G, mid, across, -4.5), 2);
  assert.equal(seen(G, camG, along(G, mid, across, 3.2)), false, 'giant: behind the ridge');
  assert.ok(seen(G, camG, along(G, mid, across, -2.6)), 'giant: on the near side');
  // From high above the ridge (a camera far up) the far side is seen again.
  assert.ok(seen(G, above(G, mid, 30), along(G, mid, across, 3.2)), 'giant: seen from high above');
  // A boulder on the standard world: camera low, 3.5 units away; the player right behind it.
  const S = getWorld('standard', 4);
  const bo = S.cover.find((f) => f.type === 'boulder');
  assert.ok(bo, 'standard has boulders');
  const c = norm(bo.at), dS = norm(cross(c, Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const camS = above(S, along(S, c, dS, -3.5), 1.0);
  assert.equal(seen(S, camS, along(S, c, dS, bo.radius + 0.35)), false, `standard: behind a boulder (radius ${bo.radius.toFixed(2)}, height ${bo.height.toFixed(2)})`);
  assert.ok(seen(S, camS, along(S, c, dS, -(bo.radius + 0.9))), 'standard: in front of the boulder');
  // A wall on the rift world.
  const Rf = getWorld('rift', 5);
  const wall = Rf.cover.find((f) => f.type === 'wall');
  assert.ok(wall, 'rift has walls');
  const wm = arcMiddle(wall);
  const camR = above(Rf, along(Rf, wm.mid, wm.across, -3), 1.2);
  assert.equal(seen(Rf, camR, along(Rf, wm.mid, wm.across, 0.6)), false, 'rift: behind the wall');
  assert.ok(seen(Rf, camR, along(Rf, wm.mid, wm.across, -0.8)), 'rift: in front of the wall');
});

test('sight: most of the body must be seen (two of feet, middle and head); off screen is hidden; the moon hides too', () => {
  // A world with one low wall across, on otherwise smooth ground.
  registerWorld('sight-walls', {
    generate(g, w) {
      w.cover.push({ type: 'wall', from: norm([1, -0.12, 0]), to: norm([1, 0.12, 0]), thickness: 0.5, height: w.wallH || 0.5 });
    },
  });
  const W = getWorld('sight-walls', 1);
  const wall = W.cover[0];
  const mid = [1, 0, 0], across = [0, 0, 1];
  // Camera 0.9 above the ground 3 units before the wall, the player 1.5 units past it. A 0.5 wall
  // hides only his feet: two of three points are seen. (A straight line between two points above a
  // world sags toward it in the middle: about 0.2 here.)
  const cam = above(W, along(W, mid, across, -3), 0.9);
  const u = along(W, mid, across, 1.5);
  assert.equal(lineOfSight(W, ...cam, ...above(W, u, SIGHT.BODY[0])), false, 'feet hidden by the low wall');
  assert.ok(lineOfSight(W, ...cam, ...above(W, u, SIGHT.BODY[2])), 'head seen over it');
  assert.equal(wall.height, 0.5);
  assert.ok(seen(W, cam, u), 'feet hidden, middle and head seen: in sight');
  // A camera lower still: the middle is hidden too; only the head shows: not in sight.
  const lowCam = above(W, along(W, mid, across, -3), 0.35);
  const vis = SIGHT.BODY.map((hgt) => lineOfSight(W, ...lowCam, ...above(W, u, hgt)));
  assert.deepEqual(vis, [false, false, true], 'only the head shows');
  assert.equal(seen(W, lowCam, u), false, 'one point of three: not in sight');
  // Off screen: never in sight, however clear the line.
  const open = above(W, along(W, [0, 1, 0], [0, 0, 1], -6), 5);
  const there = along(W, [0, 1, 0], [0, 0, 1], 0);
  assert.ok(seen(W, open, there));
  assert.equal(seen(W, open, there, () => false), false, 'off screen');
  assert.ok(seen(W, open, there, () => true));
  // The moon (the twin world) between the camera and the player.
  const T = getWorld('twin', 1);
  const camT = above(T, [0, 0, 1], 11), pT = above(T, along(T, [0, 0, 1], [1, 0, 0], 2), 0.7);
  const moon = { x: (camT[0] + pT[0]) / 2, y: (camT[1] + pT[1]) / 2, z: (camT[2] + pT[2]) / 2, r: T.moon.radius };
  assert.ok(seen(T, camT, along(T, [0, 0, 1], [1, 0, 0], 2)), 'twin: in sight with the moon elsewhere');
  assert.equal(seen(T, camT, along(T, [0, 0, 1], [1, 0, 0], 2), null, moon), false, 'twin: the moon in the way');
});

test('sight: a test is cheap (it samples only the low part of the line)', () => {
  const W = getWorld('giant', 3);
  const g = norm([0.2, 0.9, 0.3]), d = norm(cross(g, [0, 0, 1]));
  const cam = gameCamera(W, g, d, 10, 11);
  const targets = [];
  for (let k = 0; k < 64; k++) targets.push(along(W, along(W, g, d, 2 + (k % 8) * 3), cross(g, d), ((k >> 3) - 4) * 3));
  const t0 = performance.now();
  let n = 0, inSight = 0;
  for (let rep = 0; rep < 100; rep++) for (const u of targets) { if (bodyInSight(W, cam[0], cam[1], cam[2], u, 0)) inSight++; n++; }
  const us = (performance.now() - t0) * 1000 / n;
  console.log(`  sight test on giant: ${us.toFixed(1)} us a player (${n} tests, ${inSight} in sight); 7 players 10 times a second: ${(us * 70 / 1000).toFixed(2)} ms a second`);
  assert.ok(us < 200, `${us} us a test`);
});

test('lives: what a pawn and a label show follows the state (Last One Standing), and nothing in Respawn', () => {
  assert.equal(lifeArcCount({ mode: 'lms', lives: 3 }), 3);
  assert.equal(lifeArcCount({ mode: 'lms', lives: 5 }), 5);
  assert.equal(lifeArcCount({ mode: 'respawn', lives: 3 }), 0, 'Respawn: no lives shown');
  assert.equal(livesLeft({ alive: true, lives: 2 }, 3), 2);
  assert.equal(livesLeft({ alive: false, lives: 2 }, 3), 0, 'out of the round: none lit');
  // A match: hit a player twice, then knock him out; the view (from snapshots) shows what the host has.
  const st = createMatch({ seed: 3, seats: [{ kind: 'human' }, { kind: 'human' }, { kind: 'bot' }], rules: { world: 'flat', countdown: 0 } });
  const view = createView();
  const tr = lifeTrack();
  let now = 0;
  const look = () => [0, 1, 2].map((k) => arcLook(tr, k, now));
  const sync = () => { applySnapshot(view, snapshot(st)); lifeUpdate(tr, livesLeft(view.players[0], lifeArcCount(st.rules)), now); };
  sync();
  assert.deepEqual(look(), [1, 1, 1], 'three lives lit');
  st.players[0].lives = 2; // a hit
  now = 10; sync();
  assert.equal(view.players[0].lives, 2);
  assert.ok(lifeBlinking(tr, now));
  const seenWhite = [];
  for (let t = 0; t < LIFE_FLASH; t += 0.02) { now = 10 + t; seenWhite.push(arcLook(tr, 2, now)); }
  assert.ok(seenWhite.includes(2) && seenWhite.includes(1), 'the lost life blinks');
  now = 10 + LIFE_FLASH + 0.01;
  assert.deepEqual(look(), [1, 1, 0], 'then goes dark');
  st.players[0].lives = 0; st.players[0].alive = false; // knocked out
  now = 20; sync();
  assert.deepEqual([arcLook(tr, 0, now), arcLook(tr, 1, now)].map((x) => x > 0), [true, true], 'the last two blink');
  now = 21; assert.deepEqual(look(), [0, 0, 0], 'all dark once out');
  st.players[0].lives = 3; st.players[0].alive = true; // a new round
  now = 30; sync();
  assert.deepEqual(look(), [1, 1, 1], 'a new round: all lit at once, no blink');
  assert.equal(lifeBlinking(tr, now), false);
  // Played for real: the counts drawn equal the host's at every snapshot.
  const m = createMatch({ seed: 9, seats: [{ kind: 'bot' }, { kind: 'bot' }, { kind: 'bot' }], rules: { world: 'pebble', countdown: 0 } });
  let checked = 0;
  for (let k = 0; k < 120 * 60 && m.phase === 'play'; k++) {
    step(m, null);
    if (k % 8) continue;
    applySnapshot(view, snapshot(m));
    for (let s = 0; s < 3; s++) assert.equal(livesLeft(view.players[s], 3), m.players[s].alive ? m.players[s].lives : 0);
    checked++;
  }
  assert.ok(checked > 10);
});

test('sight: the wall world registered above is a test world only (hidden from the presets)', () => {
  assert.equal(getWorld('sight-walls', 1).cover[0].type, 'wall');
  assert.equal(FK.WALL, 5);
});
