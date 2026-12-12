// Starts the game and runs the frame loop. Solo play is a host session and one client session
// joined over an in-memory link (src/net/transports.js), exactly the path online play will use:
// the screen draws only from the client's view. The page options:
//   ?seed=N        the match's random seed
//   ?demo=1        computer players on every seat; you watch
//   ?players=2|3|4 seats in the match (default 4)
//   ?lag=<ms>      a pretend slow link: one-way delay, with 20% jitter and 3% of snapshots lost
// The game clock stops while paused, and everything (host, link, client) reads it, so a pause
// freezes the whole pretend network too. window.__moonshot exposes the sessions for checks.
import { C, findThreats, hasNaN } from './sim/index.js';
import { HostSession } from './net/host.js';
import { ClientSession } from './net/client.js';
import { memoryLink } from './net/transports.js';
import { createScheduler } from './net/clock.js';
import { createRenderer, SEAT_HEX } from './render/render.js';
import { createHud } from './ui/hud.js';
import { createInput } from './ui/input.js';
import { createRadar } from './ui/radar.js';
import { h } from './ui/dom.js';

/** Frame-loop tuning. */
const LOOP = Object.freeze({
  MAX_FRAME_DT: 0.1,        // s: clamp for drawing after a stall
  THREAT_HORIZON: 3,        // radar warning look-ahead (s)
  THREAT_RADIUS: 1.0,
  THREAT_EVERY: 0.1,
  RADAR_EVERY: 1 / 30,      // s between radar redraws
  DEMO_RESTART: 4,          // s after a demo match ends
  RAF_STALL_MS: 100,        // the fallback timer acts only if no animation frame for this long
});

// ---- Errors and the debug hook -------------------------------------------------------------------
const errors = [];
const pushError = (msg) => { if (errors.length < 50) errors.push(String(msg).slice(0, 500)); };
addEventListener('error', (e) => pushError(e.message || 'error'));
addEventListener('unhandledrejection', (e) => pushError(`promise: ${e.reason && e.reason.message ? e.reason.message : e.reason}`));

const debug = { fps: 0, errors, frames: 0 };
window.__moonshot = debug;

// ---- Page options -----------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';
const seedParam = parseInt(params.get('seed'), 10);
let seed = Number.isFinite(seedParam) ? (seedParam >>> 0) : (DEMO ? 7 : (Date.now() % 1000000));
const playersParam = parseInt(params.get('players'), 10);
const SEATS = playersParam >= C.MIN_SEATS && playersParam <= C.MAX_SEATS ? playersParam : 4;
const lagParam = parseFloat(params.get('lag'));
const LAG = Number.isFinite(lagParam) && lagParam > 0 ? Math.min(2000, lagParam) : 0;

// ---- The game clock (stops while paused) and the pretend network ---------------------------------
let pausedAt = -1, pausedTotal = 0;
const gameNow = () => (pausedAt >= 0 ? pausedAt : performance.now()) - pausedTotal;
const sched = createScheduler(gameNow());
const link = memoryLink({ now: sched.now, at: sched.at, delay: LAG, jitter: LAG * 0.2, loss: LAG ? 0.03 : 0, seed: 1 });

let host = null, client = null;
/** A fresh host and client: the host's match starts as soon as you have a seat (at once in the demo). */
function newSession() {
  if (client) client.close();
  if (host) host.close();
  host = new HostSession({ clock: sched.now, seats: SEATS, seed, botsFill: true });
  const [a, b] = link.pair();
  host.accept(a);
  client = new ClientSession(b, { clock: sched.now, spectate: DEMO });
  if (DEMO) host.start();
  else host.on('lobby', (lobby) => { if (!host.started && lobby.seats.some((s) => s.kind === 'human')) host.start(); });
  follow = DEMO ? 0 : -1;
  demoEndAt = -1;
}

Object.defineProperty(debug, 'host', { get: () => host });
Object.defineProperty(debug, 'client', { get: () => client });
Object.defineProperty(debug, 'view', { get: () => (client ? client.view : null) });
debug.demo = DEMO;
debug.lag = LAG;

// ---- Page, renderer, HUD, input ------------------------------------------------------------------
const app = document.getElementById('app');
const canvas = h('canvas', { id: 'view', 'aria-label': 'Moonshot planet view' });
app.append(canvas);
let render;
try {
  render = createRenderer(canvas);
} catch (e) {
  pushError(`WebGL unavailable: ${e.message}`);
  throw e;
}

let paused = false, helpOpen = false;
let follow = -1;           // the seat the camera follows while you are out or watching
let demoEndAt = -1;
let clock = 0;             // s since load (animation only)
let hurtUntil = 0;
let threats = [], threatTimer = 0, radarTimer = 0;

const mySeat = () => (client ? client.seat : -1);
const view = () => client.view;
const me = () => view().players[mySeat()];

/** True while you may walk and throw. */
function canAct() {
  if (DEMO || paused || helpOpen || !client || !view().ready) return false;
  const pl = me();
  return !!pl && pl.alive && view().phase === 'play';
}

/** Pauses or resumes the whole game: the clock everything reads stops. */
function setPaused(p) {
  if (p === paused) return;
  paused = p;
  if (p) { pausedAt = performance.now(); input.cancelAim(); }
  else { pausedTotal += performance.now() - pausedAt; pausedAt = -1; }
}

/** Opens or closes help (which pauses). */
function toggleHelp(force) {
  helpOpen = force !== undefined ? force : !helpOpen;
  if (helpOpen) input.cancelAim();
  setPaused(helpOpen);
}

/** A new match with the next seed, over the same connection. */
function restart() {
  seed = (seed + 1) >>> 0;
  if (host && host.started) host.restart({ seed });
  else newSession();
  demoEndAt = -1;
  hurtUntil = 0;
  setPaused(false);
  helpOpen = false;
}

const hud = createHud(app, {
  restart,
  pause: () => { if (!helpOpen) setPaused(!paused); },
  help: (force) => toggleHelp(force),
  again: restart,
  canAgain: () => !DEMO,
  chip: (seat) => {
    // Watching (out, or a spectator): tap a player to follow them.
    const pl = me();
    if (!pl || !pl.alive || view().phase !== 'play') follow = seat;
  },
});
const radar = createRadar(hud.radarCanvas);

const input = createInput({
  canvas,
  render,
  actions: {
    canAct,
    myU: () => { const pl = client && me(); return pl ? pl.u : null; },
    carried: () => { const pl = me(); return pl ? pl.carried : 0; },
    walk: (t) => client.walk(t),
    stop: () => client.stop(),
    aim: (d) => client.aim(d),
    cancelAim: () => client.cancelAim(),
    throwRock: (d, s) => client.throwRock(d, s),
    noRock: () => hud.flashNoRock(mySeat()),
    key: (code, e) => {
      if (e.repeat && (code === 'KeyP' || code === 'KeyR' || code === 'KeyH')) return;
      if (code === 'Escape' && helpOpen) toggleHelp(false);
      else if (code === 'KeyP' && !helpOpen) setPaused(!paused);
      else if (code === 'KeyR') restart();
      else if (code === 'KeyH' || code === 'Slash') toggleHelp();
    },
  },
});
input.holdTurn(hud.turnLeft, 1);
input.holdTurn(hud.turnRight, -1);

/** Matches everything to the window size. */
function onResize() {
  render.resize();
  radar.resize();
  input.layout(render.width, render.height);
  hud.layoutGauge(input.gaugeFrac);
  radarTimer = 0;
}
addEventListener('resize', onResize);
addEventListener('orientationchange', onResize);

// ---- Each frame ------------------------------------------------------------------------------------
/** The seat the camera follows: you while alive; otherwise someone still in. */
function followSeat() {
  const v = view();
  const mine = me();
  if (mine && (mine.alive || v.phase !== 'play')) return mySeat();
  const pick = v.players[follow];
  if (pick && pick.alive) return follow;
  for (const p of v.players) if (p.alive) { follow = p.seat; return follow; }
  follow = Math.max(0, follow);
  return follow;
}

/** Effects for the host's events. */
function onEvents(evs, v, seat) {
  for (const ev of evs) {
    if (ev.type === 'hit') {
      const pl = v.players[ev.seat];
      if (pl) render.spawnFx(pl.u, SEAT_HEX[ev.seat], 1.4, 0.7);
      hud.flashHit(ev.seat);
      if (ev.seat === seat) hurtUntil = clock + 0.35;
    } else if (ev.type === 'landed') render.spawnFx(ev.at, 0x9AA6C0, 0.6, 0.45);
    else if (ev.type === 'meteorLand') render.spawnFx(ev.at, 0xFF7A3C, 1.0, 0.6);
    else if (ev.type === 'eliminated') {
      const pl = v.players[ev.seat];
      if (pl) render.spawnFx(pl.u, SEAT_HEX[ev.seat], 2.4, 1.0);
      if (ev.seat === mySeat()) input.cancelAim();
    }
  }
}

/** Runs the pretend network, the host and the client up to the game clock. */
function advance() {
  if (paused) return;
  const now = gameNow();
  sched.runUntil(now);
  host.update();
  sched.runUntil(now);
  client.update();
  input.update(now / 1000);
  if (host.state && hasNaN(host.state)) { pushError('NaN in the host state; restarting'); restart(); }
}

const shownAim = { u: null, dir: null, speed: 0 };
/** The aim to draw: yours while you drag, or a watched computer player's while it aims. */
function currentAim(seat) {
  const v = view();
  const mine = me();
  if (input.aim.active && input.aim.valid && mine) {
    shownAim.u = mine.u; shownAim.dir = input.aim.dir; shownAim.speed = input.aim.speed;
    return shownAim;
  }
  const pl = v.players[seat];
  if (seat !== mySeat() && pl && pl.alive && pl.aiming && pl.aimPower > 0) {
    shownAim.u = pl.u; shownAim.dir = pl.facing; shownAim.speed = pl.aimPower;
    return shownAim;
  }
  return null;
}

let lastDraw = -1;
// Options for the renderer and the HUD, filled in each frame (no new objects per frame).
const drawOpts = { dt: 0, clock: 0, followSeat: 0, turn: 0, aim: null, mySeat: -1, showMarker: false, frozen: false };
const hudOpts = { mySeat: -1, followSeat: 0, paused: false, helpOpen: false, demo: DEMO, showRtt: LAG > 0, input: null, aim: null, outcome: 'land', hurt: false };
const prof = { sim: 0, draw: 0 };
debug.prof = prof;
const profAdd = (key, ms) => { prof[key] = +(prof[key] * 0.95 + ms * 0.05).toFixed(3); };

/** Draws one frame from the client's view. */
function draw(now) {
  let dt = lastDraw < 0 ? 0 : (now - lastDraw) / 1000;
  lastDraw = now;
  if (!(dt >= 0)) dt = 0;
  if (dt > 0) debug.fps = debug.fps ? debug.fps * 0.92 + (1 / dt) * 0.08 : 1 / dt;
  dt = Math.min(dt, LOOP.MAX_FRAME_DT);
  clock += dt;
  const v = view();
  if (!v.ready) return;
  const seat = followSeat();
  render.follow(seat);
  onEvents(client.drainFx(), v, seat);
  if (DEMO && v.phase === 'matchEnd') {
    if (demoEndAt < 0) demoEndAt = clock + LOOP.DEMO_RESTART;
    else if (clock >= demoEndAt) restart();
  }
  threatTimer -= dt;
  if (threatTimer <= 0) {
    threatTimer = LOOP.THREAT_EVERY;
    threats = findThreats(v, seat, LOOP.THREAT_HORIZON, LOOP.THREAT_RADIUS, threats);
  }
  const aim = currentAim(seat);
  const t0 = performance.now();
  drawOpts.dt = dt; drawOpts.clock = clock; drawOpts.followSeat = seat; drawOpts.turn = input.turn(); drawOpts.aim = aim;
  drawOpts.mySeat = mySeat(); drawOpts.showMarker = input.showMarker; drawOpts.frozen = paused;
  render.draw(v, drawOpts);
  hudOpts.mySeat = mySeat(); hudOpts.followSeat = seat; hudOpts.paused = paused; hudOpts.helpOpen = helpOpen;
  hudOpts.input = input; hudOpts.aim = aim; hudOpts.outcome = render.aimOutcome; hudOpts.hurt = clock < hurtUntil;
  hud.update(v, hudOpts);
  radarTimer -= dt;
  if (radarTimer <= 0) {
    radarTimer = LOOP.RADAR_EVERY;
    radar.draw(v, seat, render.cam, threats, render.path, render.aimOutcome, render.trail, clock);
  }
  profAdd('draw', performance.now() - t0);
  debug.frames++;
  debug.drawCalls = render.drawCalls;
  debug.renderScale = render.renderScale;
}

let lastRaf = -1;
/** One animation frame: advance, then draw. */
function frame() {
  requestAnimationFrame(frame);
  try {
    const now = performance.now();
    if (lastRaf > 0) render.adaptQuality(now - lastRaf);
    lastRaf = now;
    advance();
    profAdd('sim', performance.now() - now);
    draw(now);
  } catch (e) {
    pushError(e && e.stack ? e.stack : e);
  }
}

newSession();
onResize();
requestAnimationFrame(frame);

// Fallback timer: only takes over when animation frames stop arriving (headless screenshot tools);
// in a normal tab it does nothing, so nothing is ever stepped twice.
setInterval(() => {
  const now = performance.now();
  if (now - lastRaf < LOOP.RAF_STALL_MS) return;
  try {
    advance();
    if (now - lastDraw > 120) draw(now);
  } catch (e) {
    pushError(e && e.stack ? e.stack : e);
  }
}, 16);

// Leaving the tab pauses a real game (the demo keeps running).
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !DEMO && view().phase === 'play') setPaused(true);
});

debug.restart = restart;
debug.render = render;
debug.input = input;
debug.setPaused = setPaused;
