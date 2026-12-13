// The game's sound: effects made in code (synth.js) through a master chain (mix.js), with the
// player's volume settings (groups.js). It only plays what it is told to; what to play and when is
// decided in one place, src/audio/hooks.js, from the client's events and view.
//
//   const sound = createSound({ startMuted })   startMuted: ?sound=0 (this page only, not saved)
//   sound.unlock()             makes and wakes the audio context; called by itself on the first
//                              tap, click or key press (phones and browsers allow sound only then)
//   sound.play(name, opts)     one effect from SOUNDS; opts { gain 0..1, pan -1..1, muffle 0..1
//                              (a low-pass for things behind the world), pitch, len }. Returns true
//                              if it started. The opts object is read at once and may be reused.
//   sound.loop(name, level, pitch)   the continuous voice ('meteor'): its level 0..1 and pitch
//   sound.preview(group)       a short sample at that group's level ('master', 'game', 'interface')
//   sound.on(group)            would a sound of this group be heard now (unlocked, running, not
//                              hidden, not muted, its level and the master above 0)
//   sound.get(key) / sound.set(key, v)   'master', 'game', 'interface' (0..1), 'muted' (boolean)
//   sound.setMuted(on) / sound.toggleMute() / sound.muted
//   sound.onChange(fn)         called after any setting changed; returns an unsubscribe
//   sound.stats                { unlocked, started, stolen, voicesMax, counts: { name: n } }
//   sound.state                the context's state ('none' before the first gesture)
//   sound.destroy()
//
// Voices. At most VOICES.game + VOICES.interface sounds at once (12), each in a fixed slot made once
// when the context is made: a level, a low-pass (for muffling) and a stereo pan, connected for good
// to its group's bus. A new sound takes a free slot, or the oldest one, which is faded out over
// 10 ms first, so it never clicks. Only a sound's own sources and envelopes are made when it plays
// (an oscillator plays once and is gone, by design of Web Audio); they disconnect themselves when
// they end. The meteor warning is one more voice, made once and left running at level 0.
// Hidden page: the master goes to 0 and the context is suspended; it is resumed on return.
// Before the first gesture, and in browsers without Web Audio, every call is silent and harmless.
// The structure follows "No Receipt No Mercy" src/audio/sound.js (unlock, the chain, the levels and
// their saving, preview, visibility) and "towers-and-tunnels" src/audio/sound.js (fixed voices,
// the pan, setHidden suspending the context, the AudioContext constructor injectable for tests).
import { SOUNDS, METEOR_LOOP, playRecipe, makeNoise } from './synth.js';
import { createChain, BUSES } from './mix.js';
import { loadSettings, saveSettings, setLevel, isOn, defaultStore, LEVEL_KEYS } from './groups.js';

/** Voices (slots) per group. */
export const VOICES = Object.freeze({ game: 9, interface: 3 });
/** The low-pass with nothing muffled, and at full muffle (Hz). */
const OPEN_HZ = 20000, MUFFLE_HZ = 600;
/** What the settings panel plays when a slider is let go: one sound per slider. */
const SAMPLES = { master: 'pickup', game: 'throw', interface: 'click' };
/** Changes smaller than these do not touch the meteor voice (so it is not automated every frame). */
const LOOP_LEVEL_STEP = 0.02, LOOP_PITCH_STEP = 0.03;

const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);

/**
 * @param {Object} [o]
 * @param {boolean} [o.startMuted]  start muted on this page only (?sound=0); not saved unless the
 *   player then changes the mute himself
 * @param {Function|null} [o.AudioContext] the constructor to use (default the browser's)
 * @param {Object|null} [o.store] localStorage or a stand-in
 */
export function createSound({ startMuted = false, AudioContext: Ctor, store = defaultStore() } = {}) {
  const settings = loadSettings(store);
  // ?sound=0 mutes this page; the saved mute stays as it was until the player touches it.
  let forcedMute = !!startMuted && !settings.muted;
  if (startMuted) settings.muted = true;
  const AC = Ctor !== undefined ? Ctor : (globalThis.AudioContext || globalThis.webkitAudioContext || null);
  const win = typeof window !== 'undefined' ? window : null;
  const doc = typeof document !== 'undefined' ? document : null;

  let ctx = null, chain = null, noise = null;
  let destroyed = false;
  let hidden = !!(doc && doc.hidden);
  const slots = { game: [], interface: [] };
  let meteor = null; // { out, osc, lfo, level, pitch }
  const listeners = new Set();
  const stats = { unlocked: false, started: 0, stolen: 0, voicesMax: 0, counts: Object.create(null) };

  const running = () => !!ctx && ctx.state === 'running';
  const masterLevel = () => (settings.muted || hidden ? 0 : settings.master);

  // ---- Building (once, at the first gesture) ---------------------------------------------------

  function makeSlot(bus) {
    const g = ctx.createGain();
    g.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = OPEN_HZ;
    lp.Q.value = 0.5;
    g.connect(lp);
    let pan = null;
    if (ctx.createStereoPanner) {
      pan = ctx.createStereoPanner();
      lp.connect(pan);
      pan.connect(bus);
    } else lp.connect(bus);
    return { g, lp, pan, start: -1, end: 0, srcs: null };
  }

  function makeMeteor(bus) {
    const m = METEOR_LOOP;
    const osc = ctx.createOscillator();
    osc.type = m.wave;
    osc.frequency.value = m.f;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = m.lowpass;
    // The pulse: a gain that a slow sine swings between about 0.1 and 1.
    const pulse = ctx.createGain();
    pulse.gain.value = 0.55;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = m.pulseHz;
    const depth = ctx.createGain();
    depth.gain.value = 0.45;
    lfo.connect(depth).connect(pulse.gain);
    const out = ctx.createGain();
    out.gain.value = 0;
    osc.connect(lp).connect(pulse).connect(out).connect(bus);
    const t = ctx.currentTime;
    osc.start(t);
    lfo.start(t);
    return { out, osc, lfo, level: 0, pitch: 1 };
  }

  function build() {
    chain = createChain(ctx, ctx.destination, masterLevel(), settings);
    noise = makeNoise(ctx);
    for (const g of BUSES) for (let i = 0; i < VOICES[g]; i++) slots[g].push(makeSlot(chain.buses[g]));
    meteor = makeMeteor(chain.buses[METEOR_LOOP.group]);
  }

  /** Makes the context (once) and wakes it. Only works from a tap, click or key press. */
  function unlock() {
    if (destroyed || !AC) return;
    try {
      if (!ctx) {
        ctx = new AC({ latencyHint: 'interactive' });
        build();
      }
      if (ctx.state !== 'running' && ctx.state !== 'closed' && !hidden) {
        const p = ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
      stats.unlocked = true;
    } catch {
      ctx = null; chain = null;
    }
  }

  // The gestures browsers accept for starting sound (making the context on any other event only
  // earns a warning in the console and a context that stays suspended): a mouse button going down,
  // a finger or pen lifting, a key other than Escape.
  const onPointerDown = (e) => { if (e.pointerType === 'mouse') unlock(); };
  const onPointerUp = (e) => { if (e.pointerType !== 'mouse') unlock(); };
  const onKey = (e) => { if (e.key !== 'Escape') unlock(); };
  if (win) {
    win.addEventListener('pointerdown', onPointerDown, true);
    win.addEventListener('pointerup', onPointerUp, true);
    win.addEventListener('touchend', unlock, { capture: true, passive: true });
    win.addEventListener('keydown', onKey, true);
  }

  // ---- Levels and the page's visibility ----------------------------------------------------------

  function applyLevels() {
    if (!chain || !ctx) return;
    const now = ctx.currentTime;
    chain.setVolume(masterLevel(), now);
    for (const g of BUSES) chain.setLevel(g, settings[g], now);
  }

  function onVisibility() {
    hidden = !!(doc && doc.hidden);
    if (!ctx) return;
    applyLevels();
    try {
      const r = hidden ? ctx.suspend() : (stats.unlocked ? ctx.resume() : null);
      if (r && r.catch) r.catch(() => {});
    } catch { /* a sound must never break the game */ }
  }
  if (doc) doc.addEventListener('visibilitychange', onVisibility);

  // ---- Playing -----------------------------------------------------------------------------------

  /** Cuts the sound in `slot` short: its level fades over 10 ms and its sources stop just after. */
  function steal(slot, t) {
    const p = slot.g.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(0, t + 0.01);
    if (slot.srcs) for (const s of slot.srcs) { try { s.stop(t + 0.012); } catch { /* already stopped */ } }
    slot.srcs = null;
  }

  function play(name, o) {
    const s = SOUNDS[name];
    if (!s || destroyed || hidden || !running() || !isOn(settings, s.group)) return false;
    const gain = o && Number.isFinite(o.gain) ? clamp01(o.gain) : 1;
    if (gain < 0.005) return false;
    try {
      const list = slots[s.group];
      const t = ctx.currentTime;
      let slot = null, oldest = null, busy = 0;
      for (const v of list) {
        if (v.end > t) busy++;
        else if (!slot) slot = v;
        if (!oldest || v.start < oldest.start) oldest = v;
      }
      let t0 = t + 0.005;
      if (!slot) {
        slot = oldest;
        steal(slot, t);
        t0 = t + 0.014;
        stats.stolen++;
      } else {
        busy++;
        slot.g.gain.cancelScheduledValues(t);
      }
      slot.g.gain.setValueAtTime(gain, t0);
      const muffle = o && Number.isFinite(o.muffle) ? clamp01(o.muffle) : 0;
      slot.lp.frequency.setValueAtTime(OPEN_HZ * Math.pow(MUFFLE_HZ / OPEN_HZ, muffle), t0);
      if (slot.pan) slot.pan.pan.setValueAtTime(o && Number.isFinite(o.pan) ? Math.max(-1, Math.min(1, o.pan)) : 0, t0);
      const pitch = o && o.pitch > 0 ? o.pitch : 1;
      const len = o && o.len > 0 ? o.len : 1;
      const nodes = [], srcs = [];
      const end = playRecipe(ctx, s.layers, slot.g, t0, noise, pitch, len, nodes, srcs);
      // When the last source has ended, everything this sound made lets go of the slot.
      let live = srcs.length;
      const done = () => {
        if (--live > 0) return;
        for (const n of nodes) { try { n.disconnect(); } catch { /* gone */ } }
        for (const n of srcs) { try { n.disconnect(); } catch { /* gone */ } }
      };
      for (const src of srcs) src.onended = done;
      slot.srcs = srcs;
      slot.start = t;
      slot.end = end + 0.02;
      stats.started++;
      stats.counts[name] = (stats.counts[name] || 0) + 1;
      if (busy > stats.voicesMax) stats.voicesMax = busy;
      return true;
    } catch {
      return false; // a sound must never break the game
    }
  }

  /** The continuous voice: level 0..1 (0 silences it) and pitch (1 at the warning's start). */
  function loop(name, level, pitch = 1) {
    if (name !== 'meteor' || !meteor || !ctx) return;
    const lv = isOn(settings, METEOR_LOOP.group) ? clamp01(level) : 0;
    const p = pitch > 0 ? pitch : 1;
    const levelMoved = Math.abs(lv - meteor.level) >= LOOP_LEVEL_STEP || (lv === 0) !== (meteor.level === 0);
    const pitchMoved = Math.abs(p - meteor.pitch) >= LOOP_PITCH_STEP;
    if (!levelMoved && !pitchMoved) return;
    try {
      const t = ctx.currentTime;
      if (levelMoved) { meteor.level = lv; meteor.out.gain.setTargetAtTime(lv * METEOR_LOOP.gain, t, 0.05); }
      if (pitchMoved) {
        meteor.pitch = p;
        meteor.osc.frequency.setTargetAtTime(METEOR_LOOP.f * p, t, 0.08);
        meteor.lfo.frequency.setTargetAtTime(METEOR_LOOP.pulseHz * p, t, 0.08);
      }
    } catch { /* ignore */ }
  }

  /** A short sample for a slider just let go, at its new level (skips the game's rate caps). */
  function preview(group) {
    const name = SAMPLES[group];
    if (name) play(name, null);
  }

  // ---- Settings ------------------------------------------------------------------------------------

  function changed() {
    const save = { ...settings };
    if (forcedMute) save.muted = false;
    saveSettings(save, store);
    applyLevels();
    if (!isOn(settings, METEOR_LOOP.group)) loop('meteor', 0, meteor ? meteor.pitch : 1);
    for (const fn of [...listeners]) { try { fn(); } catch { /* ignore */ } }
  }

  function set(key, value) {
    if (key === 'muted') { setMuted(value); return true; }
    if (!LEVEL_KEYS.includes(key) || !setLevel(settings, key, value)) return false;
    changed();
    return true;
  }

  function setMuted(on) {
    forcedMute = false;
    settings.muted = !!on;
    changed();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    listeners.clear();
    if (win) {
      win.removeEventListener('pointerdown', onPointerDown, true);
      win.removeEventListener('pointerup', onPointerUp, true);
      win.removeEventListener('touchend', unlock, { capture: true });
      win.removeEventListener('keydown', onKey, true);
    }
    if (doc) doc.removeEventListener('visibilitychange', onVisibility);
    if (ctx) {
      try { chain.disconnect(); } catch { /* ignore */ }
      try { const p = ctx.close(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    }
    ctx = null; chain = null; meteor = null;
  }

  return {
    unlock,
    play,
    loop,
    preview,
    on: (group) => !hidden && running() && isOn(settings, group),
    get: (key) => settings[key],
    set,
    setMuted,
    toggleMute() { setMuted(!settings.muted); return settings.muted; },
    get muted() { return settings.muted; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    stats,
    get state() { return ctx ? ctx.state : 'none'; },
    /** The context, for checks only. */
    get context() { return ctx; },
    destroy,
  };
}
