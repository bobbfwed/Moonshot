// What the game sounds like: the one place that turns what happened into sounds. The rest of the
// game only says what happened; this file decides what is heard, how loud, from which side, and
// how often. No Web Audio here (it is handed an audio module with play/loop/on), so the tests run
// it in Node with a stand-in and scripted events.
//
//   const hooks = createHooks(audio, { now })    audio: src/audio/sound.js (or a stand-in);
//                                                now(): milliseconds (default performance.now)
//   hooks.events(list, view, ctx)   the host's events since the last frame (client.drainFx())
//   hooks.frame(view, ctx)          once per drawn frame: countdown and round-end sounds, the aim
//                                   ticks, rocks passing close, the meteor warning
//   hooks.ownThrow(speed)           you let go of a throw (heard at once, not when the host says so)
//   hooks.ownMove(name, charge)     you jumped ('jump') or opened a catch window ('catchOpen'): heard at
//                                   once; the host's event for it is not heard again (0.0.07)
//   hooks.noRock()                  a drag with nothing to throw
//   hooks.ui(name)                  an interface sound: click, toggle, ready, chat, error, roomStart
//                                   (0.1.00: and pipRise, the standings' round win going in)
//   hooks.replayMoment(kind, how, ring)  a moment in the highlights' replay: its sound, quieter (0.1.00)
//   hooks.lobby(lobby, you, quiet)  a lobby update: guests joining, leaving, readying (quiet: only
//                                   remember it, e.g. during a match)
//   hooks.reset()                   a new match, or the game screen left: forget the last frame's
//                                   state and silence the meteor warning
//   hooks.stats                     { requested, capped, per: { name: { n, capped, maxPerSec } } }
// ctx (filled by the caller each frame, reused): { mySeat, listenerSeat (the seat the camera
//   follows: sounds are heard from there), right: [x, y, z] (the screen's right, for the pan),
//   aimActive, aimSpeed (your drag right now), paused }
//
// A ring shot (0.0.09, a hit event with ring: true) adds its own rising reward over the hit.
//
// Where a sound comes from: the angle between the listener and the thing around the world. Near:
// full loudness, panned to its side of the screen. Over the horizon: quieter and muffled (a
// low-pass), and at the far side of the world quietest. Other players' actions are always
// quieter than your own (HOOKS.OTHERS).
// How often: each sound has a shortest gap between two plays (`gap` in synth.js SOUNDS); a burst of
// events (eight rocks landing in one frame) plays it once. The audio module also keeps at most 12
// sounds at once.
// The frame work allocates nothing: the opts object handed to audio.play is reused, and the per-rock
// memory is a typed array made once.
import { SOUNDS, SOUND_NAMES } from './synth.js';
import { C, CIRCULAR_SPEED, LOST_SPEED, worldOfRules } from '../sim/index.js';

/**
 * Tuning. Distances in world units, along the world being played (its own radius, gravity and landing
 * height come from the view's rules: since 0.0.08 not the standard world's), times in seconds unless named ms.
 */
export const HOOKS = Object.freeze({
  OTHERS: 0.5,              // other players' actions are at most this loud (yours are 1)
  QUIET: 0.01,              // softer than this is not worth a voice
  BEHIND_GAIN: 0.2,         // loudness factor at the far side of the world
  LAND_GAIN: 0.75,          // a rock landing at your feet
  LAND_NEAR: 4,             // a landing this far away is at half loudness
  IMPACT_NEAR: 7,           // the same for a meteor's impact
  PASS_R: 3,                // a rock predicted to pass closer than this whooshes...
  PASS_LEAD: 0.28,          // ...when its closest approach is at most this soon (the whoosh swells into it)
  PASS_HORIZON: 0.5,        // how far ahead a rock's path is followed
  PASS_STEP: 0.05,          // one step of that prediction
  PASS_REARM: 4.5,          // a rock that has whooshed may again once it is this far away (a ring shot coming round)
  PASS_OWN_GRACE: 0.6,      // your own rock just thrown never whooshes past you
  METEOR_NEAR: 6,           // a meteor landing closer than this is warned loudly...
  METEOR_FADE: 3,           // ...fading out over this much further
  METEOR_CUE: 0.6,          // the faint cue for a meteor landing far away (the cue itself is quiet)
  OWN_PAIR_MS: 2000,        // your throw is heard on release; the host's event for it this soon after is not heard again
  OWN_KEEP: 8,              // throws remembered for that
  MINE_NEAR: 5,             // an armed mine this close ticks (0.0.07)...
  MINE_TICK: 0.9,           // ...this often (s), faster as you come closer
  REPLAY: 0.35,             // a replayed moment's sound (0.1.00) is this loud
});

/** The most plays a second a sound can get through its gap (for checks). */
export const capPerSecond = (name) => (SOUNDS[name] ? Math.floor(1000 / SOUNDS[name].gap) + 1 : 0);

/** Your throw's pitch and length from its speed: harder throws are higher and longer. */
export function throwShape(speed) {
  const k = Math.max(0, Math.min(1, (speed - C.MIN_THROW_SPEED) / (C.MAX_THROW_SPEED - C.MIN_THROW_SPEED)));
  return { pitch: 0.8 + 0.7 * k, len: 0.8 + 0.5 * k };
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const HALF_PI = Math.PI / 2;

/**
 * @param {Object} audio  { play(name, opts), loop(name, level, pitch), on(group) }
 * @param {Object} [o]
 * @param {() => number} [o.now] the time in milliseconds
 */
export function createHooks(audio, { now = () => performance.now() } = {}) {
  const O = { gain: 1, pan: 0, muffle: 0, pitch: 1, len: 1 }; // handed to audio.play, reused
  const per = Object.create(null);
  for (const n of SOUND_NAMES) per[n] = { n: 0, capped: 0, maxPerSec: 0, last: -1e12, winStart: -1e12, win: 0 };
  const stats = { requested: 0, capped: 0, per };

  // ---- Playing, with the rate caps ----------------------------------------------------------------
  /** Asks for one sound; returns true if it was requested (heard, unless the audio module refuses). */
  function fire(name, gain = 1, pan = 0, muffle = 0, pitch = 1, len = 1) {
    const s = SOUNDS[name];
    if (!s || !(gain >= HOOKS.QUIET)) return false;
    if (!audio.on(s.group)) return false;
    const t = now();
    const st = per[name];
    if (t - st.last < s.gap) { st.capped++; stats.capped++; return false; }
    st.last = t;
    if (t - st.winStart >= 1000) { st.winStart = t; st.win = 0; }
    if (++st.win > st.maxPerSec) st.maxPerSec = st.win;
    st.n++;
    stats.requested++;
    O.gain = gain > 1 ? 1 : gain; O.pan = pan; O.muffle = muffle; O.pitch = pitch; O.len = len;
    audio.play(name, O);
    return true;
  }

  // ---- The listener and where things are -------------------------------------------------------------
  let hasL = false, Lx = 0, Ly = 0, Lz = 1, Rx = 1, Ry = 0, Rz = 0;
  /** The world being played: its radius, gravity (mu) and the radius a rock lands at. */
  let WR = C.R, WMU = 0, WLAND = 0;
  /** Where a sound comes from (filled by place(), reused). */
  const SP = { gain: 1, pan: 0, muffle: 0, dist: 0 };

  /** The listener: the followed seat's player, and the screen's right along the ground there. */
  function setListener(view, ctx) {
    // The world from the view's rules (worlds are made once and kept: this is a lookup).
    const W = worldOfRules(view && view.rules && view.rules.world ? view.rules : null);
    WR = W.radius; WMU = W.mu; WLAND = W.landR;
    const pl = view && view.players ? view.players[ctx.listenerSeat] : null;
    if (!pl || !pl.u) { hasL = false; return; }
    hasL = true;
    Lx = pl.u[0]; Ly = pl.u[1]; Lz = pl.u[2];
    let rx = 0, ry = 0, rz = 0;
    const r = ctx.right;
    if (r) { rx = r[0]; ry = r[1]; rz = r[2]; }
    // Along the ground under the listener.
    let d = rx * Lx + ry * Ly + rz * Lz;
    rx -= Lx * d; ry -= Ly * d; rz -= Lz * d;
    let l = Math.hypot(rx, ry, rz);
    if (!(l > 1e-6) && pl.facing) {
      // No camera: the player's right hand (facing x up).
      const f = pl.facing;
      rx = f[1] * Lz - f[2] * Ly; ry = f[2] * Lx - f[0] * Lz; rz = f[0] * Ly - f[1] * Lx;
      d = rx * Lx + ry * Ly + rz * Lz;
      rx -= Lx * d; ry -= Ly * d; rz -= Lz * d;
      l = Math.hypot(rx, ry, rz);
    }
    if (l > 1e-6) { Rx = rx / l; Ry = ry / l; Rz = rz / l; } else { Rx = 0; Ry = 0; Rz = 0; }
  }

  /**
   * Loudness factor, pan and muffle of a point (any radius) for the listener, by the angle between
   * them around the world; SP.dist is the straight distance from the listener's feet.
   */
  function place(x, y, z) {
    if (!hasL) { SP.gain = 0.6; SP.pan = 0; SP.muffle = 0; SP.dist = 0; return SP; }
    const l = Math.hypot(x, y, z) || 1;
    const ux = x / l, uy = y / l, uz = z / l;
    const c = clamp(ux * Lx + uy * Ly + uz * Lz, -1, 1);
    const ang = Math.acos(c);
    SP.gain = HOOKS.BEHIND_GAIN + (1 - HOOKS.BEHIND_GAIN) * (1 + c) / 2;
    SP.muffle = clamp((ang - HALF_PI) / HALF_PI, 0, 1);
    // The way to it along the ground, against the screen's right; centred again at the far side.
    const tx = ux - Lx * c, ty = uy - Ly * c, tz = uz - Lz * c;
    const tl = Math.hypot(tx, ty, tz); // the sine of the angle
    SP.pan = tl > 1e-6 ? clamp((tx * Rx + ty * Ry + tz * Rz) / tl, -1, 1) * 0.8 * Math.min(1, 2 * tl) : 0;
    SP.dist = Math.hypot(x - Lx * WR, y - Ly * WR, z - Lz * WR);
    return SP;
  }

  // ---- Events from the host -------------------------------------------------------------------------
  // Your own throws, heard on release (times in ms), so the host's event for each is skipped.
  const own = new Float64Array(HOOKS.OWN_KEEP).fill(-1e12);
  let ownNext = 0;
  function consumeOwn() {
    const t = now();
    for (let i = 0; i < own.length; i++) {
      if (t - own[i] <= HOOKS.OWN_PAIR_MS) { own[i] = -1e12; return true; }
    }
    return false;
  }

  function ownThrow(speed) {
    const sh = throwShape(speed);
    own[ownNext] = now();
    ownNext = (ownNext + 1) % own.length;
    return fire('throw', 1, 0, 0, sh.pitch, sh.len);
  }

  // Your own jump and catch press, heard at once (ms): the host's events for them are skipped.
  let ownJumpT = -1e12, ownCatchT = -1e12;
  function ownMove(name, charge = 0) {
    if (name === 'jump') { ownJumpT = now(); return fire('jump', 1, 0, 0, 0.9 + 0.35 * Math.max(0, Math.min(1, charge))); }
    if (name === 'catchOpen') { ownCatchT = now(); return fire('catchOpen'); }
    return false;
  }
  /** A move of someone else's (or yours the host reports late), placed where he is. */
  function placed(name, view, seat, gain = HOOKS.OTHERS) {
    const pl = view.players[seat];
    if (!pl) return;
    place(pl.u[0], pl.u[1], pl.u[2]);
    fire(name, gain * SP.gain, SP.pan, SP.muffle);
  }

  function events(list, view, ctx) {
    if (!list || !list.length || !view) return;
    setListener(view, ctx);
    const me = ctx.mySeat;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const mine = e.seat === me && me >= 0;
      switch (e.type) {
        case 'jump':
          if (mine) { if (now() - ownJumpT > HOOKS.OWN_PAIR_MS) fire('jump'); break; }
          placed('jump', view, e.seat);
          break;
        case 'jumpLand':
          if (mine) fire('jumpLand', 0.8); else placed('jumpLand', view, e.seat);
          break;
        case 'catchOpen':
          if (mine) { if (now() - ownCatchT > HOOKS.OWN_PAIR_MS) fire('catchOpen'); break; }
          placed('catchOpen', view, e.seat, HOOKS.OTHERS * 0.6);
          break;
        case 'caught':
          if (mine) fire('caught'); else placed('caught', view, e.seat);
          break;
        case 'catchMiss':
          if (mine) fire('catchMiss');
          break;
        case 'knock':
          if (mine) fire('knock'); else placed('knock', view, e.seat);
          break;
        case 'split':
          if (!e.at) break;
          place(e.at[0], e.at[1], e.at[2]);
          fire('split', 0.7 * SP.gain / (1 + (SP.dist / HOOKS.IMPACT_NEAR) ** 2) + 0.05, SP.pan, SP.muffle);
          break;
        case 'mineArm':
          if (!e.at) break;
          place(e.at[0], e.at[1], e.at[2]);
          fire('mineArm', (e.by === me ? 0.8 : 0.5) / (1 + (SP.dist / HOOKS.LAND_NEAR) ** 2), SP.pan, SP.muffle);
          break;
        case 'blast':
          if (!e.at) break;
          place(e.at[0], e.at[1], e.at[2]);
          fire('mineBlast', 1 / (1 + (SP.dist / HOOKS.IMPACT_NEAR) ** 2), SP.pan, SP.muffle);
          break;
        case 'thrown': {
          if (e.seat === me && me >= 0) {
            if (consumeOwn()) break;
            const sh = throwShape(e.speed || 0);
            fire('throw', 1, 0, 0, sh.pitch, sh.len);
            break;
          }
          const pl = view.players[e.seat];
          if (!pl) break;
          place(pl.u[0], pl.u[1], pl.u[2]);
          fire('throwOther', HOOKS.OTHERS * SP.gain, SP.pan, SP.muffle, throwShape(e.speed || 0).pitch * 0.9);
          break;
        }
        case 'landed':
          if (!e.at) break;
          place(e.at[0], e.at[1], e.at[2]);
          fire('land', HOOKS.LAND_GAIN / (1 + (SP.dist / HOOKS.LAND_NEAR) ** 2), SP.pan, SP.muffle);
          break;
        case 'pickup':
          if (e.seat === me && me >= 0) fire('pickup');
          break;
        case 'hit': {
          // A heavy rock's hit has a deep thump under it.
          if (e.kind === 1) { if (e.at) place(e.at[0], e.at[1], e.at[2]); fire('heavyHit', mine || e.by === me ? 1 : HOOKS.OTHERS * SP.gain, mine ? 0 : SP.pan, mine ? 0 : SP.muffle); }
          // A ring shot (0.0.09): its reward over the hit, full for the thrower, placed and quieter for anyone else.
          if (e.ring) {
            if (e.by === me && me >= 0) fire('ringShot', 0.9);
            else { const at = e.at || (view.players[e.seat] && view.players[e.seat].u); if (at) { place(at[0], at[1], at[2]); fire('ringShot', HOOKS.OTHERS * SP.gain, SP.pan, SP.muffle); } }
          }
          if (e.seat === me && me >= 0) { fire('hurt'); break; }
          if (e.by === me && me >= 0) { fire('hitOther', 0.8); break; } // yours struck someone
          const at = e.at || (view.players[e.seat] && view.players[e.seat].u);
          if (!at) break;
          place(at[0], at[1], at[2]);
          fire('hitOther', HOOKS.OTHERS * SP.gain, SP.pan, SP.muffle);
          break;
        }
        case 'respawn':
          // Respawn: you are back in play (others coming back make no sound).
          if (e.seat === me && me >= 0) fire('go', 0.6);
          break;
        case 'sudden':
          // Respawn: the clock ran out on a tie; the next point wins.
          fire('countBeep');
          break;
        case 'eliminated': {
          // In Respawn every hit takes a player out for a moment: the hit has already been heard.
          if (e.back) break;
          if (e.seat === me && me >= 0) { fire('outMe'); break; }
          const pl = view.players[e.seat];
          if (pl) place(pl.u[0], pl.u[1], pl.u[2]); else { SP.gain = 0.6; SP.pan = 0; }
          // A knockout matters wherever it is: never muffled, never very faint.
          fire('outOther', HOOKS.OTHERS * Math.max(0.6, SP.gain), SP.pan, 0);
          break;
        }
        case 'meteorWarn':
          // Near: the warning voice rises (frame()); far: only this faint cue.
          if (!e.at) break;
          if (!hasL || meteorDist(e.at) >= HOOKS.METEOR_NEAR) fire('meteorCue', HOOKS.METEOR_CUE);
          break;
        case 'meteorLand':
          if (!e.at) break;
          place(e.at[0], e.at[1], e.at[2]);
          fire('meteorImpact', 1 / (1 + (SP.dist / HOOKS.IMPACT_NEAR) ** 2), SP.pan, SP.muffle);
          break;
        default: break; // phase changes: frame() hears them from the view
      }
    }
  }

  /** Distance from the listener's feet to where a meteor will come down (unit vector). */
  function meteorDist(mp) {
    return WR * Math.hypot(mp[0] - Lx, mp[1] - Ly, mp[2] - Lz);
  }

  // ---- Every frame ------------------------------------------------------------------------------------
  let lastPhase = null, lastCount = 0, lastZone = -1, lastHold = 0;
  let meteorLevel = 0, meteorPitch = 1;
  // Per rock slot: the flight that last whooshed (its release time) and whether it may again.
  let passKey = new Float64Array(64).fill(NaN);
  let passArmed = new Uint8Array(64);

  /** Countdown beeps, GO, and the end of a round or a match, from the view's phase. */
  function phases(view, ctx) {
    // A new host's hold (0.0.08): beeps like a countdown, GO when play goes on.
    if (view.hold > 0) {
      const n = Math.max(1, Math.ceil(view.hold));
      if (n !== lastHold) { lastHold = n; fire('countBeep'); }
    } else if (lastHold) { lastHold = 0; fire('go'); }
    const ph = view.phase;
    if (ph === 'countdown') {
      const n = Math.max(1, Math.ceil(view.phaseLeft));
      if (n !== lastCount) { lastCount = n; fire('countBeep'); }
    } else lastCount = 0;
    if (ph === lastPhase) return;
    const was = lastPhase;
    lastPhase = ph;
    if (was === null) return; // first look (joined mid-match): nothing to announce
    const me = ctx.mySeat;
    if (ph === 'play' && was === 'countdown') fire('go');
    else if (ph === 'roundEnd') {
      if (me < 0) fire('roundWon', HOOKS.OTHERS);
      else fire(view.winners.includes(me) ? 'roundWon' : 'roundLost');
    } else if (ph === 'matchEnd') {
      if (me < 0) fire('matchWon', HOOKS.OTHERS);
      else fire(view.matchWinners.includes(me) ? 'matchWon' : 'matchLost');
    }
  }

  /** The thumb's marks: a tick on reaching ring speed, another on crossing into escape. */
  function aimTicks(ctx) {
    if (!ctx.aimActive) { lastZone = -1; return; }
    const v = ctx.aimSpeed;
    // 0 below ring speed, 1 at it (the sticky detent gives exactly ring speed), 2 above, 3 escape.
    const zone = v >= LOST_SPEED ? 3 : v > CIRCULAR_SPEED + 1e-6 ? 2 : v >= CIRCULAR_SPEED - 1e-6 ? 1 : 0;
    if (lastZone >= 0 && zone !== lastZone) {
      if ((zone === 3) !== (lastZone === 3)) fire('tickEscape');
      // Reaching the ring mark, or jumping over it in one frame.
      else if (zone === 1 || (zone === 2 && lastZone === 0) || (zone === 0 && lastZone === 2)) fire('tickRing');
    }
    lastZone = zone;
  }

  /** Rocks about to pass close to the listener: a whoosh, louder the closer, once per pass. */
  function passBys(view, ctx) {
    if (!hasL) return;
    const rocks = view.rocks;
    if (rocks.length > passKey.length) {
      const k = new Float64Array(rocks.length * 2).fill(NaN); k.set(passKey); passKey = k;
      const a = new Uint8Array(rocks.length * 2); a.set(passArmed); passArmed = a;
    }
    const hb = WR + C.BODY_CENTRE_HEIGHT;
    const bx = Lx * hb, by = Ly * hb, bz = Lz * hb;
    const H = HOOKS, steps = Math.round(H.PASS_HORIZON / H.PASS_STEP), h = H.PASS_STEP;
    for (let k = 0; k < rocks.length; k++) {
      const rk = rocks[k];
      if (rk.mode !== 'flying' || rk.prov) continue;
      if (rk.owner === ctx.listenerSeat && !rk.meteor && view.time - rk.releaseT < H.PASS_OWN_GRACE) continue;
      let x = rk.p[0], y = rk.p[1], z = rk.p[2];
      const d0 = Math.hypot(x - bx, y - by, z - bz);
      if (passKey[k] === rk.releaseT && !passArmed[k]) {
        if (d0 > H.PASS_REARM) passArmed[k] = 1;
        continue;
      }
      let vx = rk.v[0], vy = rk.v[1], vz = rk.v[2];
      if (d0 > Math.hypot(vx, vy, vz) * H.PASS_HORIZON + H.PASS_R + 1) continue;
      // Its path for the next half second (the host's gravity, coarse steps: enough for a sound).
      let best = d0, bestT = 0, cx = x, cy = y, cz = z;
      for (let i = 1; i <= steps; i++) {
        const r = Math.hypot(x, y, z);
        const a = -WMU / (r * r * r);
        vx += a * x * h; vy += a * y * h; vz += a * z * h;
        x += vx * h; y += vy * h; z += vz * h;
        const d = Math.hypot(x - bx, y - by, z - bz);
        if (d < best) { best = d; bestT = i * h; cx = x; cy = y; cz = z; }
        if (r <= WLAND) break;
      }
      // Only a rock still coming closer, about to be at its closest.
      if (!(best < H.PASS_R) || bestT <= 0 || bestT > H.PASS_LEAD) continue;
      const near = 1 - best / H.PASS_R;
      const gain = 0.12 + 0.88 * near * Math.sqrt(near);
      const ox = cx - bx, oy = cy - by, oz = cz - bz;
      const pan = clamp((ox * Rx + oy * Ry + oz * Rz) / Math.max(0.5, best), -1, 1) * 0.8;
      if (fire('passBy', gain, pan, 0)) { passKey[k] = rk.releaseT; passArmed[k] = 0; }
    }
  }

  /** Armed mines near the listener tick slowly, faster the closer he is. */
  let mineNext = 0;
  function mineTicks(view) {
    if (!hasL) return;
    let best = Infinity, bx = 0, by = 0, bz = 0;
    for (const rk of view.rocks) {
      if (rk.mode !== 'mine' || !rk.armed) continue;
      const l = Math.hypot(rk.p[0], rk.p[1], rk.p[2]) || 1;
      // (Along the ground at the mine's own radius: the world's size, not the standard one's.)
      const d = l * Math.hypot(rk.p[0] / l - Lx, rk.p[1] / l - Ly, rk.p[2] / l - Lz);
      if (d < best) { best = d; bx = rk.p[0]; by = rk.p[1]; bz = rk.p[2]; }
    }
    if (!(best < HOOKS.MINE_NEAR)) return;
    const t = now();
    if (t < mineNext) return;
    const k = best / HOOKS.MINE_NEAR;
    mineNext = t + 1000 * HOOKS.MINE_TICK * (0.4 + 0.6 * k);
    place(bx, by, bz);
    fire('mineTick', 0.35 + 0.65 * (1 - k), SP.pan, 0);
  }

  /** The meteor warning voice: the nearest meteor to come, loud if it will land near the listener. */
  function meteorVoice(view, ctx) {
    let level = 0, pitch = meteorPitch;
    if (hasL && !ctx.paused && audio.on(SOUNDS.meteorCue.group)) {
      let best = Infinity, timer = 0;
      const rocks = view.rocks;
      for (let k = 0; k < rocks.length; k++) {
        const rk = rocks[k];
        if (rk.mode !== 'incoming' || !rk.mp) continue;
        const d = meteorDist(rk.mp);
        if (d < best) { best = d; timer = rk.timer; }
      }
      const H = HOOKS;
      if (best < H.METEOR_NEAR) level = 1 - 0.4 * (best / H.METEOR_NEAR);
      else if (best < H.METEOR_NEAR + H.METEOR_FADE) level = 0.6 * (1 - (best - H.METEOR_NEAR) / H.METEOR_FADE);
      if (level > 0) pitch = 1 + 1.5 * clamp(1 - timer / C.METEOR_DELAY, 0, 1);
    }
    setMeteor(level, pitch);
  }

  function setMeteor(level, pitch) {
    if (Math.abs(level - meteorLevel) < 0.02 && Math.abs(pitch - meteorPitch) < 0.03 && (level === 0) === (meteorLevel === 0)) return;
    meteorLevel = level; meteorPitch = pitch;
    audio.loop('meteor', level, pitch);
  }

  function frame(view, ctx) {
    if (!view || !view.ready) return;
    setListener(view, ctx);
    phases(view, ctx);
    aimTicks(ctx);
    if (!ctx.paused) { passBys(view, ctx); mineTicks(view); }
    meteorVoice(view, ctx);
  }

  // ---- The lobby and the interface -------------------------------------------------------------------
  let seats = null; // the last lobby's seats: { human, ready } each

  function lobby(l, you, quiet = false) {
    if (!l || !Array.isArray(l.seats)) return;
    const cur = l.seats.map((s) => ({ human: !!s && s.kind === 'human' && !!s.conn, ready: !!s && !!s.ready }));
    const prev = seats;
    seats = cur;
    if (!prev || quiet) return;
    let joined = false, left = false, readied = false;
    const n = Math.max(prev.length, cur.length);
    for (let i = 0; i < n; i++) {
      if (i === you) continue;
      const a = prev[i] || { human: false, ready: false }, b = cur[i] || { human: false, ready: false };
      if (!a.human && b.human) joined = true;
      else if (a.human && !b.human) left = true;
      else if (b.human && b.ready && !a.ready) readied = true;
    }
    if (joined) fire('join');
    if (left) fire('leave');
    if (readied) fire('ready', 0.8);
  }

  function ui(name, gain = 1) {
    const s = SOUNDS[name];
    if (!s) return false;
    return fire(name, gain);
  }

  /**
   * A replayed moment (0.1.00, the highlights): its sound, at HOOKS.REPLAY of its loudness and unplaced.
   * kind: 'hit' | 'self' | 'catch' | 'near'; how: the hit's picture name ('heavy' thumps); ring: a ring shot.
   */
  function replayMoment(kind, how = '', ring = false) {
    const g = HOOKS.REPLAY;
    if (kind === 'catch') return fire('caught', g);
    if (kind === 'near') return fire('passBy', g * 1.4);
    if (how === 'heavy') fire('heavyHit', g);
    if (ring) fire('ringShot', g);
    return fire('hitOther', g * 1.4);
  }

  function reset() {
    lastPhase = null; lastCount = 0; lastZone = -1; lastHold = 0;
    passKey.fill(NaN); passArmed.fill(0);
    own.fill(-1e12);
    setMeteor(0, 1);
  }

  return {
    events,
    frame,
    ownThrow,
    ownMove,
    noRock: () => fire('noRock'),
    ui,
    replayMoment,
    lobby,
    /** Forgets the lobby (a new room). */
    lobbyReset() { seats = null; },
    reset,
    stats,
    /** The meteor warning's level and pitch as last set (for tests and checks). */
    get meteor() { return { level: meteorLevel, pitch: meteorPitch }; },
  };
}
