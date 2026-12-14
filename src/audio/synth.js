// Moonshot's sounds, made in code with the Web Audio API (no sound files). Clean and technical to
// match the instrument look: soft clicks, short tones and filtered noise, nothing cartoonish.
//
// Every sound is a recipe in SOUNDS: its group (whose volume slider it follows), the shortest gap
// between two plays of it (the rate cap src/audio/hooks.js applies), and a list of layers. A layer
// is a tone (an oscillator) or a burst of noise, with a pitch that glides from f0 to f1, a short
// rise and a fall over `dur` seconds, an optional filter, and a delay from the start of the sound.
// A new sound is one more entry here. The table is plain data: Node can import this file (the
// tests read the groups and gaps); only playRecipe() and makeNoise() touch Web Audio.
// Ported from "towers-and-tunnels" src/audio/synth.js (the recipe table, playRecipe, makeNoise),
// with the ending of "No Receipt No Mercy" src/audio/synth.js env(): after the fade to -60 dB a
// last 5 ms to true silence, so no sound ever ends on a click.
//
// Layer fields:
//   type   'tone' or 'noise'
//   wave   for a tone: 'sine', 'triangle', 'square' or 'sawtooth'
//   f0, f1 the pitch at the start and at the end (Hz); for noise, the filter's frequency instead
//   dur    seconds from the layer's start to silence
//   at     seconds of rise (default 0.004: a click-free start)
//   gain   loudness of the layer (0..1)
//   filter 'lowpass', 'highpass' or 'bandpass' (default none for tones, bandpass for noise)
//   q      the filter's sharpness (default 1)
//   delay  seconds after the sound's start (default 0)
// Options when played (opts of playRecipe): pitch (multiplies every frequency), len (multiplies
// every duration and delay).

const tone = (wave, f0, f1, dur, gain, more) => ({ type: 'tone', wave, f0, f1, dur, gain, ...more });
const hiss = (f0, f1, dur, gain, more) => ({ type: 'noise', f0, f1, dur, gain, ...more });

/** The recipes, by name: { group: 'game' | 'interface', gap (ms), layers }. Keep them short. */
export const SOUNDS = {
  // ---- your hand -----------------------------------------------------------------------------
  // Your throw: a soft release thump under a rising airy whoosh. Pitch and length follow the power.
  throw: { group: 'game', gap: 90, layers: [
    hiss(700, 2600, 0.24, 0.32, { at: 0.03, q: 1.3 }),
    tone('sine', 190, 95, 0.08, 0.26),
  ] },
  // Someone else's throw: only the whoosh, softer and duller.
  throwOther: { group: 'game', gap: 70, layers: [
    hiss(500, 1500, 0.22, 0.28, { at: 0.04, q: 1 }),
  ] },
  // The thumb's marks while aiming: a bright tick at ring speed, a lower falling one at escape.
  tickRing: { group: 'game', gap: 60, layers: [
    tone('sine', 1320, 1320, 0.035, 0.16),
    tone('triangle', 2640, 2600, 0.02, 0.04),
  ] },
  tickEscape: { group: 'game', gap: 60, layers: [
    tone('sine', 880, 700, 0.06, 0.16),
    hiss(4500, 4000, 0.02, 0.06, { filter: 'highpass' }),
  ] },
  pickup: { group: 'game', gap: 80, layers: [
    tone('sine', 660, 660, 0.06, 0.14),
    tone('sine', 990, 990, 0.09, 0.12, { delay: 0.05 }),
  ] },
  // Nothing to throw: a dry, short tick.
  noRock: { group: 'game', gap: 150, layers: [
    hiss(2600, 2200, 0.025, 0.22, { q: 3 }),
    tone('square', 220, 200, 0.04, 0.035, { filter: 'lowpass', q: 0.7 }),
  ] },

  // ---- rocks in the world --------------------------------------------------------------------
  // A rock passing close: a swell and fall of filtered air with a faint falling tone (the Doppler).
  passBy: { group: 'game', gap: 80, layers: [
    hiss(1100, 420, 0.42, 0.38, { at: 0.16, q: 1.6 }),
    tone('sine', 560, 300, 0.38, 0.05, { at: 0.14 }),
  ] },
  land: { group: 'game', gap: 50, layers: [
    hiss(420, 120, 0.18, 0.42, { filter: 'lowpass', q: 0.7 }),
    tone('sine', 115, 55, 0.16, 0.32),
  ] },
  meteorCue: { group: 'game', gap: 400, layers: [
    tone('sine', 520, 700, 0.5, 0.09, { at: 0.12 }),
  ] },
  meteorImpact: { group: 'game', gap: 120, layers: [
    hiss(900, 80, 0.9, 0.5, { filter: 'lowpass', q: 0.7 }),
    tone('sine', 72, 30, 0.8, 0.45),
    hiss(3000, 800, 0.15, 0.16, { q: 1 }),
  ] },

  // ---- players -------------------------------------------------------------------------------
  // You are hit: a hard, short crack and a brief low rumble.
  hurt: { group: 'game', gap: 200, layers: [
    hiss(1800, 500, 0.12, 0.42, { q: 0.9 }),
    tone('triangle', 300, 120, 0.15, 0.24),
    tone('sine', 62, 38, 0.5, 0.36, { at: 0.01 }),
    hiss(170, 70, 0.45, 0.26, { filter: 'lowpass', q: 0.7 }),
  ] },
  hitOther: { group: 'game', gap: 90, layers: [
    hiss(1400, 600, 0.09, 0.3, { q: 1 }),
    tone('triangle', 260, 140, 0.1, 0.17),
  ] },
  outOther: { group: 'game', gap: 200, layers: [
    tone('triangle', 440, 330, 0.18, 0.13),
    tone('triangle', 330, 220, 0.28, 0.13, { delay: 0.16 }),
  ] },
  outMe: { group: 'game', gap: 500, layers: [
    tone('sawtooth', 330, 110, 0.9, 0.1, { at: 0.02, filter: 'lowpass', q: 1 }),
    tone('sine', 82, 41, 1.0, 0.26),
    hiss(300, 80, 0.8, 0.16, { filter: 'lowpass' }),
  ] },

  // ---- moves and rock kinds (0.0.07) ----------------------------------------------------------
  // A jump: a short push of air and a low lift (pitch follows the charge); its landing: a soft thud.
  jump: { group: 'game', gap: 150, layers: [
    hiss(300, 900, 0.16, 0.22, { at: 0.02, q: 1.1 }),
    tone('sine', 140, 230, 0.12, 0.2),
  ] },
  jumpLand: { group: 'game', gap: 120, layers: [
    hiss(380, 110, 0.14, 0.3, { filter: 'lowpass', q: 0.7 }),
    tone('sine', 95, 50, 0.13, 0.26),
  ] },
  // A catch window opening: a quick bright rise; a catch: a firm clap with a clean high note; a
  // window that caught nothing: a dull falling note (the root).
  catchOpen: { group: 'game', gap: 150, layers: [
    tone('sine', 900, 1500, 0.07, 0.11),
    hiss(5000, 6000, 0.05, 0.06, { filter: 'highpass' }),
  ] },
  caught: { group: 'game', gap: 120, layers: [
    hiss(1600, 700, 0.06, 0.34, { q: 1.2 }),
    tone('triangle', 520, 520, 0.06, 0.16),
    tone('sine', 1560, 1560, 0.16, 0.08, { delay: 0.03 }),
  ] },
  catchMiss: { group: 'game', gap: 300, layers: [
    tone('triangle', 330, 220, 0.24, 0.12, { filter: 'lowpass', q: 0.8 }),
    hiss(400, 200, 0.2, 0.08, { filter: 'lowpass' }),
  ] },
  // A ring shot (0.0.09): a quick rising run of three bright notes with a shimmer over it, clearly a
  // reward, played on top of the hit's own sound.
  ringShot: { group: 'game', gap: 400, layers: [
    tone('triangle', 784, 790, 0.09, 0.13),
    tone('triangle', 1175, 1180, 0.09, 0.13, { delay: 0.07 }),
    tone('triangle', 1568, 1580, 0.3, 0.14, { delay: 0.14 }),
    tone('sine', 3136, 3300, 0.32, 0.035, { delay: 0.14 }),
    hiss(6000, 9000, 0.3, 0.05, { filter: 'highpass', delay: 0.1 }),
  ] },
  // A heavy rock's hit (under the usual one) and the knock-back: a deep thump, then air.
  heavyHit: { group: 'game', gap: 150, layers: [
    tone('sine', 70, 34, 0.42, 0.42),
    hiss(260, 80, 0.3, 0.3, { filter: 'lowpass', q: 0.7 }),
  ] },
  knock: { group: 'game', gap: 200, layers: [
    hiss(500, 1400, 0.3, 0.24, { at: 0.03, q: 1 }),
  ] },
  // A splitter breaking in three: a crisp crack with a short teal chime.
  split: { group: 'game', gap: 100, layers: [
    hiss(3200, 1400, 0.07, 0.26, { q: 1.4 }),
    tone('triangle', 1175, 1100, 0.12, 0.08),
    tone('triangle', 1480, 1400, 0.12, 0.06, { delay: 0.03 }),
  ] },
  // A mine arming: two short rising blips; its slow tick while armed and near; its blast.
  mineArm: { group: 'game', gap: 200, layers: [
    tone('square', 600, 600, 0.04, 0.05, { filter: 'lowpass', q: 0.7 }),
    tone('square', 900, 900, 0.05, 0.05, { filter: 'lowpass', q: 0.7, delay: 0.09 }),
  ] },
  mineTick: { group: 'game', gap: 250, layers: [
    tone('sine', 1250, 1200, 0.03, 0.09),
  ] },
  mineBlast: { group: 'game', gap: 150, layers: [
    hiss(1200, 70, 0.8, 0.5, { filter: 'lowpass', q: 0.7 }),
    tone('sine', 85, 30, 0.7, 0.45),
    hiss(4000, 900, 0.18, 0.2, { q: 0.9 }),
  ] },

  // ---- the match -----------------------------------------------------------------------------
  countBeep: { group: 'game', gap: 300, layers: [tone('sine', 880, 880, 0.12, 0.17)] },
  go: { group: 'game', gap: 300, layers: [
    tone('sine', 1320, 1320, 0.32, 0.17),
    tone('sine', 1980, 1980, 0.2, 0.05),
  ] },
  roundWon: { group: 'game', gap: 600, layers: [
    tone('triangle', 660, 660, 0.12, 0.14),
    tone('triangle', 880, 880, 0.12, 0.14, { delay: 0.1 }),
    tone('triangle', 1320, 1320, 0.32, 0.14, { delay: 0.2 }),
  ] },
  roundLost: { group: 'game', gap: 600, layers: [
    tone('triangle', 523, 520, 0.15, 0.14),
    tone('triangle', 392, 388, 0.38, 0.14, { delay: 0.14 }),
  ] },
  matchWon: { group: 'game', gap: 1000, layers: [
    tone('triangle', 523, 523, 0.14, 0.13),
    tone('triangle', 659, 659, 0.14, 0.13, { delay: 0.14 }),
    tone('triangle', 784, 784, 0.14, 0.13, { delay: 0.28 }),
    tone('triangle', 1047, 1047, 0.7, 0.13, { delay: 0.42 }),
    tone('sine', 2094, 2094, 0.5, 0.03, { delay: 0.42 }),
  ] },
  matchLost: { group: 'game', gap: 1000, layers: [
    tone('triangle', 392, 392, 0.24, 0.13),
    tone('triangle', 349, 349, 0.24, 0.13, { delay: 0.26 }),
    tone('triangle', 311, 311, 0.24, 0.13, { delay: 0.52 }),
    tone('triangle', 262, 240, 0.7, 0.13, { delay: 0.78 }),
  ] },
  // The standings (0.1.00): the round's win going in, a short rising glide with a small bright tick on top.
  pipRise: { group: 'game', gap: 300, layers: [
    tone('sine', 520, 1180, 0.2, 0.13, { at: 0.01 }),
    tone('triangle', 1760, 1760, 0.07, 0.05, { delay: 0.16 }),
  ] },

  // ---- the interface -------------------------------------------------------------------------
  click: { group: 'interface', gap: 40, layers: [tone('triangle', 1100, 900, 0.03, 0.16)] },
  toggle: { group: 'interface', gap: 40, layers: [tone('sine', 700, 1000, 0.06, 0.18)] },
  join: { group: 'interface', gap: 150, layers: [
    tone('sine', 587, 587, 0.08, 0.14),
    tone('sine', 880, 880, 0.14, 0.14, { delay: 0.08 }),
  ] },
  leave: { group: 'interface', gap: 150, layers: [
    tone('sine', 880, 880, 0.08, 0.14),
    tone('sine', 587, 587, 0.14, 0.14, { delay: 0.08 }),
  ] },
  ready: { group: 'interface', gap: 100, layers: [
    tone('triangle', 784, 784, 0.07, 0.15),
    tone('triangle', 1175, 1175, 0.12, 0.13, { delay: 0.06 }),
  ] },
  chat: { group: 'interface', gap: 250, layers: [
    tone('sine', 1568, 1568, 0.09, 0.09),
    tone('sine', 2093, 2093, 0.12, 0.06, { delay: 0.07 }),
  ] },
  error: { group: 'interface', gap: 300, layers: [
    tone('square', 200, 170, 0.14, 0.06, { filter: 'lowpass', q: 1 }),
    tone('square', 200, 170, 0.14, 0.06, { filter: 'lowpass', q: 1, delay: 0.17 }),
  ] },
  roomStart: { group: 'interface', gap: 1000, layers: [
    tone('sine', 523, 523, 0.1, 0.14),
    tone('sine', 784, 784, 0.1, 0.14, { delay: 0.09 }),
    tone('sine', 1047, 1047, 0.26, 0.14, { delay: 0.18 }),
  ] },
};

/** The names, in a fixed order. */
export const SOUND_NAMES = Object.keys(SOUNDS);

/**
 * The meteor warning: the one continuous voice (src/audio/sound.js loop()). A pulsing tone that
 * rises over the warning's 5 seconds; its level follows how near the meteor will land.
 */
export const METEOR_LOOP = Object.freeze({
  group: 'game',
  wave: 'triangle',
  f: 260,          // Hz at pitch 1 (the warning's start); pitch rises to about 2.5
  lowpass: 1800,
  pulseHz: 3,      // pulses a second at pitch 1, rising with the pitch
  gain: 0.12,      // at level 1
});

/** How long sound `name` lasts, in seconds, at length factor `len`. */
export function soundLength(name, len = 1) {
  const r = SOUNDS[name];
  let end = 0;
  if (r) for (const l of r.layers) end = Math.max(end, ((l.delay || 0) + l.dur) * len + 0.005);
  return end;
}

/** One second of white noise, shared by every noise layer (made once per context). */
export function makeNoise(ctx) {
  const n = Math.floor(ctx.sampleRate || 44100);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate || 44100);
  const d = buf.getChannelData(0);
  // A fixed seed: every page makes the same noise (no Math.random needed for a hiss).
  let a = 7;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    d[i] = (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  return buf;
}

/**
 * Plays the recipe `layers` on context `ctx` into node `out` at time `t` (seconds, the context's
 * clock), with `noise` the shared noise buffer. Every source is told to stop when its layer ends,
 * so nothing is left running. The nodes made are pushed onto `nodes` and the sources onto `srcs`
 * (when given), so the caller can cut the sound short and disconnect it all when it ends.
 * Returns the time the last layer is silent.
 */
export function playRecipe(ctx, layers, out, t, noise, pitch = 1, len = 1, nodes = null, srcs = null) {
  let end = t;
  for (let k = 0; k < layers.length; k++) {
    const l = layers[k];
    const t0 = t + (l.delay || 0) * len, dur = l.dur * len, t1 = t0 + dur;
    const at = Math.min(l.at || 0.004, dur * 0.5);
    const peak = l.gain;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + at);
    g.gain.exponentialRampToValueAtTime(peak * 0.001, t1);
    g.gain.linearRampToValueAtTime(0, t1 + 0.005);
    let src, head, flt = null;
    const f0 = Math.max(20, l.f0 * pitch), f1 = Math.max(20, l.f1 * pitch);
    if (l.type === 'noise') {
      src = ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      flt = ctx.createBiquadFilter();
      flt.type = l.filter || 'bandpass';
      flt.Q.value = l.q || 1;
      flt.frequency.setValueAtTime(Math.min(f0, 20000), t0);
      flt.frequency.exponentialRampToValueAtTime(Math.min(f1, 20000), t1);
      src.connect(flt);
      head = flt;
    } else {
      src = ctx.createOscillator();
      src.type = l.wave || 'sine';
      src.frequency.setValueAtTime(f0, t0);
      src.frequency.exponentialRampToValueAtTime(f1, t1);
      head = src;
      if (l.filter) {
        flt = ctx.createBiquadFilter();
        flt.type = l.filter;
        flt.Q.value = l.q || 1;
        flt.frequency.value = Math.min(f0 * 1.5, 20000);
        src.connect(flt);
        head = flt;
      }
    }
    head.connect(g);
    g.connect(out);
    // A noise source starts somewhere different in the buffer each time, so two hisses differ.
    if (l.type === 'noise') src.start(t0, (k * 0.137 + t * 0.61) % 0.9);
    else src.start(t0);
    src.stop(t1 + 0.02);
    if (nodes) { nodes.push(g); if (flt) nodes.push(flt); }
    if (srcs) srcs.push(src);
    if (t1 + 0.005 > end) end = t1 + 0.005;
  }
  return end;
}
