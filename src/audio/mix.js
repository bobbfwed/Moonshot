// The master chain every sound goes through:
//
//   game bus ---------\
//                      >-- master (volume, mute) -- trim -- compressor -- soft limiter --> speakers
//   interface bus ----/
//
// Each group of effects (groups.js) has its own bus, whose gain is the player's level for it, so
// moving a slider changes a sound that is already playing. The master carries the overall volume
// and the mute (and goes to 0 while the page is hidden).
//
// The compressor evens out pile-ups (several rocks landing with a hit); the soft limiter after it
// is a wave-shaper that leaves normal levels untouched and rounds anything louder off below
// full scale, so the output can never clip however many sounds overlap.
// Uses only BaseAudioContext features, so a check page can build it in an OfflineAudioContext.
// Ported from "No Receipt No Mercy" src/audio/mix.js (createChain, the trim, the compressor and
// the limiter curve), with two buses instead of six and no music. The limiter here bends from 0.6
// and can never pass 0.88 (the earlier game's bent from 0.7 towards 0.98): Moonshot's brief wants
// every peak under 0.9.

/**
 * The level into the compressor. The earlier game used 0.7 to take back the compressor's automatic
 * make-up gain; Moonshot's recipes are quieter (restrained by design), and phone speakers are
 * small, so they go in at 1. Measured offline at full volume: single effects peak at 0.06 to 0.36,
 * six of the loudest at once at 0.64; the limiter below keeps everything under 0.88 regardless.
 */
const TRIM = 1.0;

/** Transfer curve of the soft limiter: straight up to 0.6, then bends smoothly towards 0.88. */
function limiterCurve() {
  const n = 2048;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 4 - 2; // the shaper sees input / 2, so the curve covers -2..2
    const ax = Math.abs(x);
    const y = ax < 0.6 ? ax : 0.6 + 0.28 * Math.tanh((ax - 0.6) / 0.28);
    c[i] = Math.sign(x) * y;
  }
  return c;
}

/** The groups with a bus of their own (the same keys as GROUPS in groups.js). */
export const BUSES = ['game', 'interface'];

/** Glides a gain to `v` over 50 ms, so a slider moved while a sound plays does not click. */
function glide(param, v, now) {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(v, now + 0.05);
}

/**
 * Builds the chain into `out` (default: the speakers).
 * Returns { buses, master, setVolume(v, now), setLevel(group, v, now), disconnect() }.
 * Connect each effect to its group's bus. `levels` gives each bus its starting level (default 1).
 */
export function createChain(ctx, out = ctx.destination, volume = 1, levels = {}) {
  const buses = {};
  for (const g of BUSES) {
    buses[g] = ctx.createGain();
    buses[g].gain.value = Number.isFinite(levels[g]) ? levels[g] : 1;
  }
  const master = ctx.createGain();
  master.gain.value = volume;
  const trim = ctx.createGain();
  trim.gain.value = TRIM;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.2;

  // The wave-shaper only maps -1..1, so halve the signal into it; the curve doubles it back.
  const pre = ctx.createGain();
  pre.gain.value = 0.5;
  const limiter = ctx.createWaveShaper();
  limiter.curve = limiterCurve();

  for (const g of BUSES) buses[g].connect(master);
  master.connect(trim).connect(comp).connect(pre).connect(limiter).connect(out);

  const nodes = [...Object.values(buses), master, trim, comp, pre, limiter];
  return {
    buses,
    master,
    /** Glides the master (0..1, the volume times the mute) to `v` over 50 ms so slider moves do not crackle. */
    setVolume(v, now = ctx.currentTime) {
      glide(master.gain, v, now);
    },
    /** Glides one group's level (0..1) the same way. */
    setLevel(group, v, now = ctx.currentTime) {
      if (buses[group]) glide(buses[group].gain, v, now);
    },
    disconnect() {
      for (const n of nodes) {
        try { n.disconnect(); } catch { /* already gone */ }
      }
    },
  };
}
