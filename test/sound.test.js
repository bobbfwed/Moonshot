// Tests for the sound settings, the screen preferences and the sound hooks. The Web Audio
// synthesis itself cannot run in Node; what is tested is the logic around it: the settings and
// their storage (defaults, saving, bad stored values, storage that throws), and the hooks with a
// stand-in audio module, scripted events and view states (which effect, which group, yours versus
// others', pass-by loudness, the meteor warning, the mute, the rate caps). Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS, SOUND_KEY, readSettings, settingsToSave, setLevel, isOn, loadSettings, saveSettings, clampLevel,
} from '../src/audio/groups.js';
import { createPrefs, readPrefs, PREFS_KEY, PREF_DEFAULTS, shakeOn } from '../src/ui/prefs.js';
import { createHooks, HOOKS, capPerSecond, throwShape } from '../src/audio/hooks.js';
import { SOUNDS, SOUND_NAMES, soundLength } from '../src/audio/synth.js';
import { C, R0, CIRCULAR_SPEED, LOST_SPEED, createView, getWorld } from '../src/sim/index.js';

/** A storage stand-in; `broken` makes every call throw (a blocked localStorage). */
function memStore(init = {}, broken = false) {
  const m = new Map(Object.entries(init));
  return {
    getItem(k) { if (broken) throw new Error('blocked'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { if (broken) throw new Error('blocked'); m.set(k, String(v)); },
    m,
  };
}

// ---- Settings ---------------------------------------------------------------------------------------

test('sound settings: the defaults are the owner\'s numbers', () => {
  assert.deepEqual(readSettings(null), { master: 0.7, game: 1, interface: 0.6, muted: false });
  assert.deepEqual(loadSettings(memStore()), DEFAULTS);
});

test('sound settings: saved and loaded again', () => {
  const store = memStore();
  const s = loadSettings(store);
  assert.ok(setLevel(s, 'master', 0.4));
  assert.ok(setLevel(s, 'interface', 0));
  s.muted = true;
  saveSettings(s, store);
  assert.deepEqual(JSON.parse(store.m.get(SOUND_KEY)), { master: 0.4, game: 1, interface: 0, muted: true });
  assert.deepEqual(loadSettings(store), { master: 0.4, game: 1, interface: 0, muted: true });
  assert.deepEqual(settingsToSave(s), { master: 0.4, game: 1, interface: 0, muted: true });
});

test('sound settings: bad stored values are ignored, key by key', () => {
  const store = memStore({ [SOUND_KEY]: JSON.stringify({ master: 'loud', game: 3, interface: -1, muted: 'yes', extra: 1 }) });
  assert.deepEqual(loadSettings(store), { master: 0.7, game: 1, interface: 0, muted: false });
  assert.deepEqual(loadSettings(memStore({ [SOUND_KEY]: '{not json' })), DEFAULTS);
  assert.deepEqual(loadSettings(memStore({ [SOUND_KEY]: '42' })), DEFAULTS);
  assert.deepEqual(readSettings({ master: '0.25', game: null, muted: true }), { master: 0.25, game: 1, interface: 0.6, muted: true });
  assert.equal(clampLevel(NaN), null);
  assert.equal(clampLevel(Infinity), null);
  const s = readSettings(null);
  assert.equal(setLevel(s, 'master', 'x'), false);
  assert.equal(setLevel(s, 'volume', 0.5), false);
  assert.equal(s.master, 0.7);
});

test('sound settings: storage that throws is survived', () => {
  const store = memStore({}, true);
  const s = loadSettings(store);
  assert.deepEqual(s, DEFAULTS);
  assert.doesNotThrow(() => saveSettings(s, store));
  assert.doesNotThrow(() => saveSettings(s, null));
});

test('sound settings: a group is heard only if not muted and its level and the master are above 0', () => {
  const s = readSettings(null);
  assert.ok(isOn(s, 'game') && isOn(s, 'interface'));
  s.interface = 0;
  assert.ok(isOn(s, 'game') && !isOn(s, 'interface'));
  s.master = 0;
  assert.ok(!isOn(s, 'game'));
  s.master = 1; s.muted = true;
  assert.ok(!isOn(s, 'game'));
});

test('screen preferences: defaults, saving, bad values, storage that throws', () => {
  const store = memStore();
  const p = createPrefs(store);
  assert.deepEqual(p.all(), PREF_DEFAULTS);
  let heard = 0;
  p.on(() => heard++);
  assert.ok(p.set('renderScale', 'half'));
  assert.ok(p.set('wakeLock', false));
  assert.equal(p.set('renderScale', 'huge'), false);
  assert.equal(p.set('wakeLock', 'no'), false);
  assert.equal(p.set('other', true), false);
  assert.equal(p.set('names', 'yes'), false); // 0.0.11: names over other players, on or off
  assert.equal(p.set('highlights', 1), false); // 0.1.00: the highlights at a round's end, on or off
  assert.equal(heard, 2);
  assert.deepEqual(JSON.parse(store.m.get(PREFS_KEY)), { renderScale: 'half', wakeLock: false, controls: 'auto', stickSide: 'right', vibrate: true, shake: 'auto', names: true, highlights: true });
  assert.deepEqual(createPrefs(store).all(), { renderScale: 'half', wakeLock: false, controls: 'auto', stickSide: 'right', vibrate: true, shake: 'auto', names: true, highlights: true });
  assert.deepEqual(readPrefs(memStore({ [PREFS_KEY]: JSON.stringify({ renderScale: 7, wakeLock: 'x' }) })), PREF_DEFAULTS);
  assert.deepEqual(readPrefs(memStore({ [PREFS_KEY]: '{oops' })), PREF_DEFAULTS);
  const broken = createPrefs(memStore({}, true));
  assert.deepEqual(broken.all(), PREF_DEFAULTS);
  assert.doesNotThrow(() => broken.set('wakeLock', false));
  assert.equal(broken.get('wakeLock'), false);
  // 0.0.09: vibration (on by default) and the camera's shake ('auto': off when the system asks for reduced motion).
  assert.ok(p.set('vibrate', false) && p.set('shake', 'off'));
  assert.equal(p.set('vibrate', 'yes'), false);
  assert.equal(p.set('shake', true), false);
  assert.deepEqual([createPrefs(store).get('vibrate'), createPrefs(store).get('shake')], [false, 'off']);
  assert.deepEqual([shakeOn('auto', false), shakeOn('auto', true), shakeOn('on', true), shakeOn('off', false)], [true, false, true, false]);
});

// ---- The recipe table ----------------------------------------------------------------------------------

test('every sound has a group, a gap and short, click-free layers', () => {
  for (const n of SOUND_NAMES) {
    const s = SOUNDS[n];
    assert.ok(s.group === 'game' || s.group === 'interface', n);
    assert.ok(s.gap >= 30, n);
    assert.ok(s.layers.length > 0, n);
    assert.ok(soundLength(n) < 1.6, `${n} is short`);
    for (const l of s.layers) {
      assert.ok(l.gain > 0 && l.gain <= 0.6, `${n}: layer gain`);
      assert.ok(l.dur > 0 && l.f0 > 0 && l.f1 > 0, `${n}: layer numbers`);
    }
  }
});

// ---- The hooks -------------------------------------------------------------------------------------------

/** A stand-in audio module: records every request (a copy of its options) and the meteor voice. */
function fakeAudio() {
  const a = {
    played: [], loops: [], muted: false, levels: { game: 1, interface: 1 },
    on(group) { return !a.muted && a.levels[group] > 0; },
    play(name, o) { a.played.push({ name, group: SOUNDS[name].group, ...o }); return true; },
    loop(name, level, pitch) { a.loops.push({ name, level, pitch }); },
    names() { return a.played.map((p) => p.name); },
    clear() { a.played.length = 0; a.loops.length = 0; },
  };
  return a;
}

/** Hooks on a stand-in clock that only moves when told. */
function rig() {
  const audio = fakeAudio();
  const clock = { t: 1000 };
  const hooks = createHooks(audio, { now: () => clock.t });
  return { audio, clock, hooks };
}

/** A unit vector at angle `a` (radians) around the world from (0, 0, 1), in the x-z plane. */
const around = (a) => [Math.sin(a), 0, Math.cos(a)];

/** A view with players at the given unit vectors, in play. */
function viewWith(us, { phase = 'play', phaseLeft = 100 } = {}) {
  const v = createView();
  Object.assign(v, { ready: true, phase, phaseLeft, time: 10, t: 10, mySeat: 0, rules: { lives: 3, roundWins: 3, roundTime: 180 } });
  v.players = us.map((u, i) => ({ seat: i, u: u.slice(), facing: [0, 1, 0], alive: true, carried: 1, lives: 3, wins: 0 }));
  v.rocks = [];
  return v;
}

/** The context the game hands the hooks each frame. */
const ctxFor = (mySeat = 0, listenerSeat = mySeat) => ({ mySeat, listenerSeat, right: [1, 0, 0], aimActive: false, aimSpeed: 0, paused: false });

test('hooks: each event plays its effect in the right group', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0), around(0.5)]);
  const ctx = ctxFor(0);
  const cases = [
    [{ type: 'pickup', seat: 0 }, 'pickup'],
    [{ type: 'landed', at: [0, 0, C.R] }, 'land'],
    [{ type: 'hit', seat: 0, by: 1, at: [0, 0, C.R] }, 'hurt'],
    [{ type: 'hit', seat: 1, by: -1, at: [5, 0, 8] }, 'hitOther'],
    [{ type: 'eliminated', seat: 1 }, 'outOther'],
    [{ type: 'eliminated', seat: 0 }, 'outMe'],
    [{ type: 'meteorLand', at: [0, 0, C.R] }, 'meteorImpact'],
    [{ type: 'meteorWarn', at: around(Math.PI), delay: 5 }, 'meteorCue'],
  ];
  for (const [ev, name] of cases) {
    audio.clear();
    clock.t += 5000;
    hooks.events([ev], v, ctx);
    assert.deepEqual(audio.names(), [name], ev.type);
    assert.equal(audio.played[0].group, 'game');
  }
  // Someone else's pick-up is not heard.
  audio.clear();
  hooks.events([{ type: 'pickup', seat: 1 }], v, ctx);
  assert.deepEqual(audio.names(), []);
  // Interface sounds are in the interface group.
  for (const n of ['click', 'toggle', 'ready', 'chat', 'error', 'roomStart', 'join', 'leave']) {
    audio.clear();
    clock.t += 5000;
    assert.ok(hooks.ui(n), n);
    assert.equal(audio.played[0].group, 'interface', n);
  }
  audio.clear();
  hooks.noRock();
  assert.deepEqual(audio.names(), ['noRock']);
});

test('hooks: your throw is heard on release, once, and scales with power; others\' are quieter and placed', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0), around(0.6), around(Math.PI * 0.97)]);
  const ctx = ctxFor(0);
  hooks.ownThrow(C.MIN_THROW_SPEED);
  const soft = audio.played[0];
  clock.t += 500;
  hooks.ownThrow(C.MAX_THROW_SPEED);
  const hard = audio.played[1];
  assert.equal(soft.name, 'throw');
  assert.ok(hard.pitch > soft.pitch && hard.len > soft.len, 'harder is higher and longer');
  assert.equal(soft.gain, 1);
  // The host's events for those two throws are not heard again.
  clock.t += 100;
  hooks.events([{ type: 'thrown', seat: 0, speed: 3 }], v, ctx);
  clock.t += 100;
  hooks.events([{ type: 'thrown', seat: 0, speed: 12 }], v, ctx);
  assert.equal(audio.played.length, 2);
  // A throw of yours the hooks did not hear on release (none pending) is still heard.
  clock.t += 3000;
  hooks.events([{ type: 'thrown', seat: 0, speed: 8 }], v, ctx);
  assert.equal(audio.played.at(-1).name, 'throw');
  // Others: quieter than yours, panned to their side, quieter and muffled at the far side of the world.
  audio.clear();
  clock.t += 1000;
  hooks.events([{ type: 'thrown', seat: 1, speed: 8 }], v, ctx);
  clock.t += 1000;
  hooks.events([{ type: 'thrown', seat: 2, speed: 8 }], v, ctx);
  const [near, far] = audio.played;
  assert.equal(near.name, 'throwOther');
  assert.ok(near.gain <= HOOKS.OTHERS && near.gain < 1);
  assert.ok(near.pan > 0.3, `seat 1 is to the right (pan ${near.pan})`);
  assert.equal(near.muffle, 0);
  assert.ok(far.gain < near.gain * 0.5, 'the far side is quieter');
  assert.ok(far.muffle > 0.8, 'and muffled');
  assert.ok(Math.abs(far.pan) < Math.abs(near.pan));
  const sh = throwShape(CIRCULAR_SPEED);
  assert.ok(sh.pitch > 0.8 && sh.pitch < 1.5);
});

test('hooks: a landing is quieter with distance', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0)]);
  const gains = [];
  for (const a of [0, 0.3, 1, 2.5]) {
    clock.t += 1000;
    hooks.events([{ type: 'landed', at: around(a).map((x) => x * C.R) }], v, ctxFor(0));
    gains.push(audio.played.at(-1).gain);
  }
  for (let i = 1; i < gains.length; i++) assert.ok(gains[i] < gains[i - 1], `${gains}`);
});

/** A rock flying past the listener at (0, 0, 1): `miss` units to the side, `ahead` units before its closest point. */
function rockPassing(v, miss, ahead, { owner = 1, releaseT = 1 } = {}) {
  const h = C.R + C.BODY_CENTRE_HEIGHT;
  const speed = 8;
  const rk = { id: v.rocks.length, mode: 'flying', p: [miss, -ahead, h], v: [0, speed, 0], owner, holder: -1, seq: 0, meteor: false, mp: null, timer: 0, releaseT, prov: false };
  v.rocks.push(rk);
  return rk;
}

test('hooks: a rock passing close whooshes louder the closer it passes, once per pass', () => {
  const gains = [];
  for (const miss of [2.5, 1.5, 0.6]) {
    const { audio, hooks } = rig();
    const v = viewWith([around(0), around(1)]);
    rockPassing(v, miss, 1.5);
    hooks.frame(v, ctxFor(0));
    assert.deepEqual(audio.names(), ['passBy'], `miss ${miss}`);
    gains.push(audio.played[0].gain);
    assert.ok(audio.played[0].pan > 0, 'it passes on the right');
  }
  assert.ok(gains[0] < gains[1] && gains[1] < gains[2], `${gains}`);
  // Too far, or not coming closer, or too early: nothing.
  for (const [miss, ahead] of [[3.5, 1.5], [1, -1], [1, 6]]) {
    const { audio, hooks } = rig();
    const v = viewWith([around(0)]);
    rockPassing(v, miss, ahead);
    hooks.frame(v, ctxFor(0));
    assert.deepEqual(audio.names(), [], `miss ${miss} ahead ${ahead}`);
  }
  // One voice per rock: frame after frame as it passes, one whoosh.
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0)]);
  const rk = rockPassing(v, 1, 2);
  for (let i = 0; i < 40; i++) {
    hooks.frame(v, ctxFor(0));
    rk.p[1] += 8 / 60;
    clock.t += 1000 / 60;
  }
  assert.deepEqual(audio.names(), ['passBy']);
  // Your own rock just thrown never whooshes past you.
  const r2 = rig();
  const v2 = viewWith([around(0)]);
  rockPassing(v2, 1, 1.5, { owner: 0, releaseT: v2.time - 0.1 });
  r2.hooks.frame(v2, ctxFor(0));
  assert.deepEqual(r2.audio.names(), []);
});

test('hooks: the meteor warning is loud only when it will land near you', () => {
  const near = rig(), far = rig();
  for (const [r, a] of [[near, 0.3 / C.R], [far, Math.PI / 2]]) {
    const v = viewWith([around(0)]);
    v.rocks.push({ id: 0, mode: 'incoming', p: [0, 0, 0], v: [0, 0, 0], mp: around(a), timer: 4, owner: -1, holder: -1, seq: 0, meteor: false, releaseT: 0, prov: false });
    r.hooks.events([{ type: 'meteorWarn', rock: 0, at: around(a), delay: 5 }], v, ctxFor(0));
    r.hooks.frame(v, ctxFor(0));
    // It rises over its five seconds.
    const p0 = r.hooks.meteor.pitch;
    v.rocks[0].timer = 1;
    r.hooks.frame(v, ctxFor(0));
    if (r === near) assert.ok(r.hooks.meteor.pitch > p0 + 0.5, 'the tone rises');
  }
  assert.ok(near.hooks.meteor.level > 0.8, `near: ${near.hooks.meteor.level}`);
  assert.ok(near.audio.loops.at(-1).level > 0.8);
  assert.deepEqual(near.audio.names(), [], 'no faint cue when near');
  assert.equal(far.hooks.meteor.level, 0);
  assert.deepEqual(far.audio.names(), ['meteorCue']);
  assert.ok(far.audio.played[0].gain < 1);
  // Gone (landed), or the game screen left: the voice falls silent.
  const v = viewWith([around(0)]);
  near.hooks.frame(v, ctxFor(0));
  assert.equal(near.hooks.meteor.level, 0);
  assert.equal(near.audio.loops.at(-1).level, 0);
});

test('hooks: countdown beeps, GO, and won or lost at the end of a round and a match', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0), around(1)], { phase: 'countdown', phaseLeft: 3 });
  const ctx = ctxFor(0);
  for (let t = 3; t > 0; t -= 1 / 30) {
    v.phaseLeft = t;
    hooks.frame(v, ctx);
    clock.t += 1000 / 30;
  }
  v.phase = 'play';
  hooks.frame(v, ctx);
  assert.deepEqual(audio.names(), ['countBeep', 'countBeep', 'countBeep', 'go']);
  audio.clear();
  v.phase = 'roundEnd'; v.winners = [0];
  hooks.frame(v, ctx);
  v.phase = 'countdown'; v.phaseLeft = 3;
  clock.t += 2000;
  hooks.frame(v, ctx);
  v.phase = 'play';
  clock.t += 2000;
  hooks.frame(v, ctx);
  v.phase = 'roundEnd'; v.winners = [1];
  clock.t += 2000;
  hooks.frame(v, ctx);
  v.phase = 'matchEnd'; v.matchWinners = [1];
  clock.t += 2000;
  hooks.frame(v, ctx);
  assert.deepEqual(audio.names(), ['roundWon', 'countBeep', 'go', 'roundLost', 'matchLost']);
  // Joining in the middle of play announces nothing.
  const r2 = rig();
  r2.hooks.frame(viewWith([around(0)], { phase: 'play' }), ctx);
  assert.deepEqual(r2.audio.names(), []);
});

test('hooks: the aim ticks at ring speed and, differently, at escape', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0)]);
  const ctx = ctxFor(0);
  ctx.aimActive = true;
  const speeds = [3, 5, 7, CIRCULAR_SPEED, CIRCULAR_SPEED, 8.6, 9.5, LOST_SPEED + 0.2, 11, LOST_SPEED - 0.2, 7];
  for (const s of speeds) {
    ctx.aimSpeed = s;
    hooks.frame(v, ctx);
    clock.t += 100;
  }
  assert.deepEqual(audio.names(), ['tickRing', 'tickEscape', 'tickEscape', 'tickRing']);
  // Not aiming: nothing, and a new drag starts afresh.
  audio.clear();
  ctx.aimActive = false;
  hooks.frame(v, ctx);
  assert.deepEqual(audio.names(), []);
});

test('hooks: nothing plays while muted', () => {
  const { audio, clock, hooks } = rig();
  audio.muted = true;
  const v = viewWith([around(0), around(0.5)], { phase: 'countdown', phaseLeft: 3 });
  const ctx = ctxFor(0);
  hooks.frame(v, ctx);
  hooks.ownThrow(8);
  hooks.noRock();
  hooks.ui('click');
  hooks.events([{ type: 'hit', seat: 0, by: 1 }, { type: 'landed', at: [0, 0, C.R] }, { type: 'thrown', seat: 1, speed: 6 }], v, ctx);
  rockPassing(v, 1, 1.5);
  v.rocks.push({ id: 1, mode: 'incoming', mp: around(0), timer: 3, p: [0, 0, 0], v: [0, 0, 0], owner: -1, holder: -1, seq: 0, meteor: false, releaseT: 0, prov: false });
  v.phase = 'play';
  clock.t += 1000;
  hooks.frame(v, ctx);
  assert.deepEqual(audio.names(), []);
  assert.equal(hooks.meteor.level, 0);
  assert.equal(hooks.stats.requested, 0);
  // Only the interface turned down: game sounds still play.
  audio.muted = false; audio.levels.interface = 0;
  clock.t += 1000;
  hooks.ui('click');
  hooks.noRock();
  assert.deepEqual(audio.names(), ['noRock']);
});

test('hooks: a burst of events is capped to a sane rate per sound', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0), around(0.4), around(0.8), around(1.2)]);
  const ctx = ctxFor(0);
  // Two seconds of a storm: every 5 ms, every kind of event at once.
  const burst = [
    { type: 'landed', at: [0, 0, C.R] }, { type: 'thrown', seat: 1, speed: 7 }, { type: 'hit', seat: 2, by: 1, at: [3, 0, 9] },
    { type: 'pickup', seat: 0 }, { type: 'meteorLand', at: [0, 0, C.R] }, { type: 'eliminated', seat: 3 }, { type: 'hit', seat: 0, by: 1 },
  ];
  for (let i = 0; i < 400; i++) {
    hooks.events(burst, v, ctx);
    hooks.ui('click');
    hooks.noRock();
    clock.t += 5;
  }
  const counts = {};
  for (const n of audio.names()) counts[n] = (counts[n] || 0) + 1;
  for (const [n, c] of Object.entries(counts)) {
    assert.ok(c <= 2 * capPerSecond(n), `${n}: ${c} in 2 s`);
    assert.ok(hooks.stats.per[n].maxPerSec <= capPerSecond(n), `${n}: ${hooks.stats.per[n].maxPerSec} a second`);
    assert.ok(capPerSecond(n) <= 26, `${n}: the cap itself is sane`);
  }
  assert.ok(audio.played.length < 250, `${audio.played.length} sounds from ${400 * 9} requests`);
  assert.ok(hooks.stats.capped > 3000);
});

test('hooks: the lobby: a guest joining, readying and leaving, not your own changes', () => {
  const { audio, clock, hooks } = rig();
  const seat = (kind, ready = false, conn = true) => ({ kind, ready, conn, name: 'x', color: 0 });
  hooks.lobby({ seats: [seat('human'), seat('open'), seat('bot')] }, 0);
  assert.deepEqual(audio.names(), [], 'the first lobby is only remembered');
  clock.t += 1000;
  hooks.lobby({ seats: [seat('human'), seat('human'), seat('bot')] }, 0);
  clock.t += 1000;
  hooks.lobby({ seats: [seat('human'), seat('human', true), seat('bot')] }, 0);
  clock.t += 1000;
  hooks.lobby({ seats: [seat('human', true), seat('human', true), seat('bot')] }, 0);
  clock.t += 1000;
  hooks.lobby({ seats: [seat('human', true), seat('open'), seat('bot')] }, 0);
  assert.deepEqual(audio.names(), ['join', 'ready', 'leave']);
  // During a match the lobby is only remembered.
  audio.clear();
  clock.t += 1000;
  hooks.lobby({ seats: [seat('human', true), seat('human'), seat('bot')] }, 0, true);
  assert.deepEqual(audio.names(), []);
});

test('hooks: watching (no seat): every throw is someone else\'s, heard from the followed player', () => {
  const { audio, hooks } = rig();
  const v = viewWith([around(0), around(2)]);
  hooks.events([{ type: 'thrown', seat: 0, speed: 8 }], v, ctxFor(-1, 0));
  assert.equal(audio.played[0].name, 'throwOther');
  assert.ok(audio.played[0].gain <= HOOKS.OTHERS);
  assert.ok(R0 > C.R);
});

test('hooks: Respawn (0.0.06): a hit that takes you out for a moment is heard once; your return and sudden death are heard', () => {
  const { audio, clock, hooks } = rig();
  const v = viewWith([around(0), around(0.5)]);
  const ctx = ctxFor(0);
  const cases = [
    [[{ type: 'hit', seat: 0, by: 1, at: [0, 0, C.R] }, { type: 'eliminated', seat: 0, place: 0, back: 3 }], ['hurt']],
    [[{ type: 'eliminated', seat: 1, place: 0, back: 3 }], []],
    [[{ type: 'respawn', seat: 0, at: [0, 0, 1] }], ['go']],
    [[{ type: 'respawn', seat: 1, at: [0, 0, 1] }], []],
    [[{ type: 'sudden' }], ['countBeep']],
  ];
  for (const [evs, names] of cases) {
    audio.clear();
    clock.t += 5000;
    hooks.events(evs, v, ctx);
    assert.deepEqual(audio.names(), names, evs.map((e) => e.type).join('+'));
  }
});

test('hooks (0.0.08): distances follow the world being played, not a world of radius 10', () => {
  // The same events at the same distance in units, on worlds of radius 7, 10 and 16: the same loudness.
  const landGain = (worldId, units) => {
    const { audio, hooks } = rig();
    const v = viewWith([around(0)]);
    v.rules = { ...v.rules, world: worldId, worldSeed: 1 };
    const R = getWorld(worldId, 1).radius;
    hooks.events([{ type: 'landed', at: around(units / R).map((x) => x * R) }], v, ctxFor(0));
    return audio.played[0].gain;
  };
  for (const units of [0.5, 3, 6]) {
    const std = landGain('standard', units);
    for (const id of ['pebble', 'giant']) assert.ok(Math.abs(landGain(id, units) - std) < 0.02 * std + 1e-3, `${id}, ${units} units away: ${landGain(id, units)} against ${std}`);
  }
  // A meteor coming down 4.8 units away on giant (radius 16) is near; with the old radius-10 sums it
  // was 3 units, and 9.6 units on giant would have looked 6 (still near). Check both sides.
  const meteorLevel = (worldId, units) => {
    const r = rig();
    const v = viewWith([around(0)]);
    v.rules = { ...v.rules, world: worldId, worldSeed: 1 };
    const a = units / getWorld(worldId, 1).radius;
    v.rocks.push({ id: 0, mode: 'incoming', p: [0, 0, 0], v: [0, 0, 0], mp: around(a), timer: 4, owner: -1, holder: -1, seq: 0, meteor: false, releaseT: 0, prov: false });
    r.hooks.frame(v, ctxFor(0));
    return r.hooks.meteor.level;
  };
  assert.ok(meteorLevel('giant', 4.8) > 0.6, 'giant: 4.8 units is near');
  assert.equal(meteorLevel('giant', 9.6), 0, 'giant: 9.6 units is far (it would have counted as 6 on a radius of 10)');
  assert.ok(Math.abs(meteorLevel('giant', 3) - meteorLevel('standard', 3)) < 0.02, 'the same 3 units on both');
  // A rock passing beside the listener's head on giant whooshes (the head is at giant's radius).
  const { audio, hooks } = rig();
  const v = viewWith([around(0)]);
  v.rules = { ...v.rules, world: 'giant', worldSeed: 1 };
  const W = getWorld('giant', 1);
  const h = W.radius + C.BODY_CENTRE_HEIGHT, speed = Math.sqrt(W.mu / h);
  v.rocks.push({ id: 0, mode: 'flying', p: [1, -speed * 0.2, h], v: [0, speed, 0], owner: 1, holder: -1, seq: 0, meteor: false, mp: null, timer: 0, releaseT: 1, prov: false });
  hooks.frame(v, ctxFor(0));
  assert.deepEqual(audio.names(), ['passBy'], 'a ring shot passing 1 unit from the head on giant');
});
