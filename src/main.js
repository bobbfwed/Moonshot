// Starts the game: the menu, rooms (host or join, online or between tabs), the lobby, the match,
// and the frame loop. Every way of playing is a host session and client sessions joined by
// connections (src/net/transports.js); the screen draws only from this page's client's view.
//   Solo:      a host and one client in this page over a pretend link (memoryLink), as before.
//   Hosting:   a host here, this page's own client over a memory link, and every friend over
//              the internet (PeerJS) or, for checks, between tabs (BroadcastChannel).
//   Joining:   a client here, connected to someone else's host.
// Page options (for development and checks):
//   ?join=CODE            the menu, with the code filled in (an invite link)
//   ?online=host|join&code=ABCDE   host or join over the internet at once
//   ?local=host|join&code=ABCDE    the same between tabs of this browser (no internet needed)
//   ?name=Ann             the name to use (not saved)
//   ?auto=1               for automated checks: a guest readies at once, and a host starts as soon
//                         as another person has joined and the match is allowed to start
//   ?relay=only           online connections go through a relay or not at all (a check of the relay)
//   ?solo=1               solo play at once (skipping the solo panel), as do the next three:
//   ?seed=N               the match's random seed
//   ?demo=1               computer players on every seat; you watch
//   ?players=2-8          seats in a solo match (default 4)
//   ?lag=<ms>             a pretend slow link in solo play: one-way delay, 20% jitter, 3% lost
//   ?sound=0              start muted (this page only; the saved mute is not changed)
//   ?world=<id>&wseed=N   the world of a solo match (an id, or random; default standard; its seed defaults to ?seed)
//   ?mode=lms|respawn     the mode of a solo match (default Last One Standing)
//   ?level=easy|normal|hard   the computer players' strength in a solo match (default normal)
//   ?teams=1              a solo match in two teams
//   ?rocks=plain          a solo match with every rock plain (no heavy rocks, splitters or mines)
//   ?controls=stick|tap   this page's control scheme (not saved): the joystick, or tap to walk
// In solo play the game clock stops while paused, and everything (host, link, client) reads it,
// so a pause freezes the whole pretend network too. A room's clock never stops: it is everyone's.
// Feel and feedback (0.0.09): being hit shakes the camera a little (a setting; off by default when the
// system asks for reduced motion), flashes the screen's edge and, on a phone, vibrates (a setting);
// your rock hitting someone puts a mark at the centre and buzzes briefly; a ring shot of yours draws a
// ring round the world; every hit goes into the HUD's hit feed. While you are out (and in the 3 s before
// a respawn) the camera follows a player still in, first whoever hit you; a tap on a chip or the V key
// (Shift+V back) switches. The first-game coach (src/ui/coach.js) runs in a first solo game.
// 0.0.11 (the owner's four requests after playing): in Last One Standing, once no person is still in
// the round, the host (in solo play, the player) can skip to its end (a button beside "OUT · WATCHING",
// or Enter; guests see a small mark; src/net/host.js works it out); every button that has a key shows
// it in a key cap on a device with a keyboard (body.kbd: a mouse that hovers, or once a key is pressed);
// comma and full stop turn the view as Z and X do; names float over the other players while they are
// truly in sight (src/ui/names.js; the setting "Player names"); lives show on every pawn.
// 0.1.00 (the owner's two requests about the end of a round): every round's end plays as one sequence
// (src/ui/sequence.js, drawn by src/ui/endshow.js): the winner (the camera on him), the highlights (the reel
// the host chose, replayed from the snapshots this page kept, src/net/replay.js, through a playback view of
// its own: the live client is never touched), the standings built up in front of you, then the next round
// (or the final table). Skip (the button, Enter or Escape) skips your own highlights; the host starts the
// next round once everyone has seen them (src/net/host.js). The setting "Highlights" turns them off; with
// reduced motion there is no slow motion, no camera sweep and no build-up. The top bar shows the round and
// the pips of round wins needed.
// Sound: src/audio/sound.js plays, src/audio/hooks.js decides what (from the client's events and
// view, the input, the lobby and the interface's buttons); this file only tells the hooks what
// happened. The settings panel (src/ui/settings.js) holds the volumes, the render scale and
// whether the screen is kept awake during a match (src/ui/wakelock.js).
// window.__moonshot exposes the sessions for checks (and .audio: the sound's state and counters).
import './ui/errors.js';
import { C, findThreats, hasNaN, worldOfRules, CIRCULAR_SPEED, LAND_LIMIT_SPEED, LOST_SPEED, isModeId, isLevel, isWorldId, predictJump, makeWalker, kindOf, height, modeOf, hitPoints, skippable, moonAt, S_FIELDS, P_FIELDS } from './sim/index.js';
import { HostSession } from './net/host.js';
import { ClientSession } from './net/client.js';
import { memoryLink, memoryPair, hostOnline, joinOnline, hostLocal, joinLocal, JoinError, JOIN_ERROR_TEXT, forceRelayOnly, iceReport, roomAddress } from './net/transports.js';
import { keepRelayChecked } from './net/relaycheck.js';
import { refuse } from './net/protocol.js';
import { afterProbe, AFTER_PROBE, addressesToTry, attemptOutcome, heirMayTakeOver, lonelyChoice, rejoinAddresses, keepLastRoom } from './net/succession.js';
import { makeRoomCode, normalizeCode, inviteLink, codeFromLocation, roomToken } from './net/roomcode.js';
import { cleanName } from './net/chat.js';
import { createScheduler } from './net/clock.js';
import { createRenderer, SEAT_HEX, setSeatColors } from './render/render.js';
import { createHud } from './ui/hud.js';
import { createNames } from './ui/names.js';
import { createInput } from './ui/input.js';
import { createRadar } from './ui/radar.js';
import { createMenu } from './ui/menu.js';
import { createLobby } from './ui/lobby.js';
import { createSoloPanel, loadSoloChoice, markPlayed } from './ui/solo.js';
import { createChat } from './ui/chat.js';
import { createToasts } from './ui/toasts.js';
import { createOverlay } from './ui/overlays.js';
import { loadName, saveName, loadToken, loadLastRoom, saveLastRoom, clearLastRoom } from './ui/identity.js';
import { h } from './ui/dom.js';
import { createSound } from './audio/sound.js';
import { createHooks, capPerSecond } from './audio/hooks.js';
import { createSettings } from './ui/settings.js';
import { prefs as sharedPrefs, controlScheme, touchFirst, shakeOn, canVibrate } from './ui/prefs.js';
import { createCoachLogic, createCoachView, coachDone, setCoachDone } from './ui/coach.js';
import { createScreenKeeper, browserWakeRequest } from './ui/wakelock.js';
import { watchInstall, registerServiceWorker } from './ui/install.js';
import { createReplayStore, storeReset, storeCollect, storeStats, createPlayback } from './net/replay.js';
import { CL, CLIP_KINDS, HOWS, CF } from './net/highlights.js';
import { createSequence, seqBegin, seqTick, seqSkip, seqClip, seqSetReel, seqToStandings } from './ui/sequence.js';
import { createEndShow, winnerSeat } from './ui/endshow.js';

/** Frame-loop tuning. */
const LOOP = Object.freeze({
  MAX_FRAME_DT: 0.1,        // s: clamp for drawing after a stall
  THREAT_HORIZON: 3,        // radar warning look-ahead (s)
  THREAT_RADIUS: 1.0,
  THREAT_EVERY: 0.1,
  RADAR_EVERY: 1 / 30,      // s between radar redraws
  DEMO_RESTART: 4,          // s after a demo match ends
  RAF_STALL_MS: 100,        // the fallback timer acts only if no animation frame for this long
  // The render scale chosen in the settings. The renderer picks its scale from the frame times it
  // is given (render.adaptQuality); "full" and "half" give it a frame time that holds it at its
  // sharpest or its fewest pixels, "auto" the real one.
  SCALE_FEED_MS: { full: 8, half: 60 },
});

/** Room tuning. */
const ROOM = Object.freeze({
  LOBBY_AFTER_MS: 10000,    // after a match, everyone goes back to the lobby this long later
  WELCOME_MS: 12000,        // a joiner waits this long for the host to let him in
  RECONNECT_FOR_MS: 30000,  // a guest who lost the host tries to get back in this long...
  RECONNECT_GAP_MS: 2000,   // ...this often,
  RECONNECT_FIRST_MS: 3500, // the first try after this long: the host lets a returning player take over a
                            // seat whose old link has been quiet 3 s (LOBBY.STALE_MS in src/net/host.js)
  NO_ROOM_TRIES: 3,         // "no such room" this many times in a row: the host is gone
  // The room outliving its host (0.0.08; see src/net/host.js):
  FIND_HOST_MS: 20000,      // after the host left on purpose, his successor is looked for this long
  FIND_GAP_MS: 300,         // between two looks between tabs (online, a look takes its own time)
  FIND_EARLY_MS: 1200,      // after losing the host, the announced next address is tried this soon (the heir takes
                            // about a second); the host's own address only after RECONNECT_FIRST_MS
  LOCAL_LOOK_MS: 800,       // one look between tabs waits this long for an answer
  ONLINE_LOOK_MS: 10000,    // ...and online
  PROBE_LOCAL_MS: 1000,     // the heir, having lost the host, first checks it is really gone (its own
  PROBE_ONLINE_MS: 8000,    // link may be what dropped): this long between tabs, and online
  REJOIN_FOR_MS: 20000,     // Rejoin keeps looking this long (the room may be changing host just then)
  LONELY_LOOK_MS: 20000,    // a host who lost every guest at once looks this long at the address he announced
  CLAIM_GAP_MS: 30000,      // a new host tries to take the room's public address (its code) this often until he has it,
  CLAIM_FIRST: [1000, 1000, 1000, 1500, 1500], // ...after these first gaps (the old host's peer is gone about a second after he leaves),
  CLAIM_FOR_MS: 300000,     // ...and gives up after this long (someone else holds the code)
  PROOF_MS: 4000,           // a knock not answered with a proof this soon: nobody of this room is there
  NOT_HOST_MS: 2000,        // the heir's "not hosting yet" port closes each arrival this soon
  NOT_HOST_MAX: 8,          // ...and keeps at most this many open
  HOST_CODE_TRIES: 3,       // fresh codes tried when the one picked is taken
  BG_TICK_MS: 50,           // a hidden host's page is stepped this often (a worker's timer)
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
const worldParam = params.get('world');
const WORLD_PARAM = worldParam === 'random' || isWorldId(worldParam) ? worldParam : 'standard';
const MODE_PARAM = isModeId(params.get('mode')) ? params.get('mode') : 'lms';
const LEVEL_PARAM = isLevel(params.get('level')) ? params.get('level') : 'normal';
const TEAMS_PARAM = params.get('teams') === '1';
const PLAIN_PARAM = params.get('rocks') === 'plain';
const CONTROLS_PARAM = ['stick', 'tap'].includes(params.get('controls')) ? params.get('controls') : null;
const lagParam = parseFloat(params.get('lag'));
const LAG = Number.isFinite(lagParam) && lagParam > 0 ? Math.min(2000, lagParam) : 0;
const wseedParam = parseInt(params.get('wseed'), 10);
/** The solo match to play: from the page options (a check), or the solo panel's choice. */
let soloSetup = { world: WORLD_PARAM, worldSeed: Number.isFinite(wseedParam) ? wseedParam >>> 0 : null, seats: SEATS, level: LEVEL_PARAM, mode: MODE_PARAM, teams: TEAMS_PARAM, specialRocks: !PLAIN_PARAM };
const soloRules = () => ({ world: soloSetup.world, worldSeed: soloSetup.worldSeed != null ? soloSetup.worldSeed : seed, mode: soloSetup.mode, teams: soloSetup.teams, specialRocks: soloSetup.specialRocks !== false });
const SOLO_NOW = DEMO || params.get('solo') === '1' || params.has('lag') || params.has('players');
const AUTO = params.get('auto') === '1';
const NAME_PARAM = params.get('name');
const LOCAL = params.get('local'), ONLINE = params.get('online');
const CODE_PARAM = normalizeCode(params.get('code') || '');
const JOIN_CODE = codeFromLocation(location.search) || '';
const SOUND_OFF = params.get('sound') === '0';
if (params.get('relay') === 'only') forceRelayOnly();
keepRelayChecked(); // quietly, so that hosting or joining later need not wait for it
const TOKEN = loadToken();
/** The name to play under: ?name= (for checks, not saved), else the saved one. */
let myName = NAME_PARAM !== null ? cleanName(NAME_PARAM) : loadName();

// ---- The game clock (stops while paused in solo play) and the pretend network ---------------------
let pausedAt = -1, pausedTotal = 0;
const gameNow = () => (pausedAt >= 0 ? pausedAt : performance.now()) - pausedTotal;
const realNow = () => performance.now();
const sched = createScheduler(gameNow());
const link = memoryLink({ now: sched.now, at: sched.at, delay: LAG, jitter: LAG * 0.2, loss: LAG ? 0.03 : 0, seed: 1 });

let host = null, client = null;
/** The room (null in solo play): { kind: 'online' | 'local', code, owner }. */
let net = null;
/** The transport's handle for a hosted room ({ close }). */
let room = null;
let screen = 'none';

Object.defineProperty(debug, 'host', { get: () => host });
Object.defineProperty(debug, 'client', { get: () => client });
Object.defineProperty(debug, 'view', { get: () => (client ? client.view : null) });
Object.defineProperty(debug, 'screen', { get: () => screen });
Object.defineProperty(debug, 'room', { get: () => (net ? { ...net, holdsCode: !!codeRoom, port: heirPort ? heirPort.addr : '', codeAfterMs: tookOverAt >= 0 && codeAt >= 0 ? Math.round(codeAt - tookOverAt) : -1 } : null) });
Object.defineProperty(debug, 'overlay', { get: () => overlay.shown() });
debug.lanes = () => (client && client.conn && client.conn.lanes ? client.conn.lanes() : null);
debug.ice = iceReport;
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

// ---- Sound, settings, the screen kept on ---------------------------------------------------------
/** The sound (null if it could not start: then everything is silent and nothing else changes). */
let sound = null;
try { sound = createSound({ startMuted: SOUND_OFF }); } catch { sound = null; }
const SILENT = { on: () => false, play: () => false, loop: () => {} };
const hooks = createHooks(sound || SILENT);
const prefs = sharedPrefs();
// Filled each frame for the hooks (no new object per frame).
const soundCtx = { mySeat: -1, listenerSeat: 0, right: [1, 0, 0], aimActive: false, aimSpeed: 0, paused: false };
const keeper = createScreenKeeper({ request: browserWakeRequest(), visible: () => !document.hidden });
/** The screen is kept on during a match, if the player wants it. */
const updateWake = () => keeper.setWanted(screen === 'game' && prefs.get('wakeLock') === true);
prefs.on(updateWake);
prefs.on(() => applyControls());

/** The mute, from the top bar's button or the M key. */
function toggleMute() {
  if (!sound) return;
  sound.unlock();
  if (!sound.toggleMute()) hooks.ui('toggle');
}

debug.audio = {
  get state() { return sound ? sound.state : 'unavailable'; },
  get muted() { return sound ? sound.muted : true; },
  /** Effects asked for by the hooks, and those held back by their rate caps. */
  get requested() { return hooks.stats.requested; },
  get capped() { return hooks.stats.capped; },
  /** Sounds actually started, and those cut short to make room for a newer one. */
  get played() { return sound ? sound.stats.started : 0; },
  get stolen() { return sound ? sound.stats.stolen : 0; },
  get voicesMax() { return sound ? sound.stats.voicesMax : 0; },
  /** Per effect asked for: { n, capped, maxPerSec, cap } (cap: the most a second its gap allows). */
  counts() {
    const out = {};
    for (const [name, s] of Object.entries(hooks.stats.per)) if (s.n || s.capped) out[name] = { n: s.n, capped: s.capped, maxPerSec: s.maxPerSec, cap: capPerSecond(name) };
    return out;
  },
  get meteor() { return hooks.meteor; },
};
debug.wakeHeld = () => keeper.held;

let paused = false, helpOpen = false;
let follow = -1;           // the seat the camera follows while you are out or watching
let demoEndAt = -1;
let clock = 0;             // s since load (animation only)
let hurtUntil = 0;         // the camera shakes until then (you were hit)
/** Who last hit each seat (the camera goes to him when the one you watch, or you, are taken out). */
const lastHitBy = new Int8Array(C.MAX_SEATS).fill(-1);
/** The camera was watching someone else (you were out): the next look at you swings back to you. */
let wasWatching = false;
/** How long a hit shakes the camera (s), and the vibrations (ms): hit, knocked out, your rock hitting. */
const FEEL = Object.freeze({ SHAKE_S: 0.25, BUZZ_HIT: 60, BUZZ_OUT: 150, BUZZ_SCORE: 20 });
// Reduced motion as the system asks, kept up to date (read each frame without making anything).
let reducedMotionNow = false;
try {
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotionNow = mq.matches;
  if (mq.addEventListener) mq.addEventListener('change', () => { reducedMotionNow = mq.matches; });
} catch { reducedMotionNow = false; }
/** A short vibration, if this browser can, the player wants it, and the page has had a touch or click (browsers refuse before). */
function buzz(ms) {
  if (!prefs.get('vibrate') || !canVibrate()) return;
  try {
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    navigator.vibrate(ms);
  } catch { /* no vibration, no harm */ }
}
let threats = [], threatTimer = 0, radarTimer = 0;

const mySeat = () => (client ? client.seat : -1);
const view = () => client.view;
const me = () => view().players[mySeat()];

/** True while you may walk and throw. */
function canAct() {
  if (DEMO || paused || screen !== 'game' || !client || !view().ready) return false;
  if (helpOpen && !net) return false;
  const pl = me();
  // (A new host's hold: nothing moves until it is over.)
  return !!pl && pl.alive && view().phase === 'play' && !(view().hold > 0);
}

/** Pauses or resumes solo play: the clock everything reads stops. Never in a room. */
function setPaused(p) {
  if (net) p = false;
  if (p === paused) return;
  paused = p;
  if (p) { pausedAt = performance.now(); input.cancelAim(); }
  else { pausedTotal += performance.now() - pausedAt; pausedAt = -1; }
}

/** Opens or closes help (which pauses solo play). */
function toggleHelp(force) {
  helpOpen = force !== undefined ? force : !helpOpen;
  if (helpOpen) input.cancelAim();
  setPaused(helpOpen);
}

/** This client has seen a match of its own to the end (the solo panel's strength then starts at normal). */
let playedMarked = false;

/** Solo: a new match with the next seed, over the same connection. */
function restart() {
  if (net) return;
  seed = (seed + 1) >>> 0;
  if (host && host.started) host.restart({ seed });
  else startSolo();
  hooks.reset();
  demoEndAt = -1;
  hurtUntil = 0;
  lastHitBy.fill(-1); wasWatching = false;
  hud.resetChips();
  setPaused(false);
  helpOpen = false;
}

const hud = createHud(app, {
  restart,
  pause: () => { if (!helpOpen) setPaused(!paused); },
  help: (force) => toggleHelp(force),
  again: restart,
  canAgain: () => !DEMO && !net,
  chip: (seat) => {
    // Watching (out, waiting to come back, or a spectator): tap a player still in to follow him.
    const pl = me();
    const o = client && view().players[seat];
    if ((!pl || !pl.alive || view().phase !== 'play') && o && o.alive && seat !== mySeat()) follow = seat;
  },
  leave: () => (net ? leaveRoom() : leaveSolo()),
  lobby: () => { if (client && client.owner) client.toLobby(); },
  canLobby: () => !!net && !!client && client.owner && client.status === 'playing',
  mute: toggleMute,
  settings: () => openSettings(),
  swap: () => { if (client && canAct()) client.swap(); },
  skip: () => skipRound(),
  watchNext: () => watchNext(1),
});
hud.setMuted(sound ? sound.muted : true);
if (sound) sound.onChange(() => hud.setMuted(sound.muted));
const radar = createRadar(hud.radarCanvas);

// ---- The end of a round as a sequence (0.1.00; see the top of this file) ------------------------------
/** The page's pictures for the highlights (kept across client sessions: a new host keeps them), the playback, the sequence. */
const replayStore = createReplayStore();
const playback = createPlayback();
const seq = createSequence();
/** The client session the sequence was begun with (a new one mid-sequence: a hand-over or a reconnection). */
let seqClient = null;
/** The live phase and its round as last seen (a round's end seen happening plays the whole sequence). */
let seenPhase = '', seenMatch = -1, seenRound = -1;
/** The round's end the sequence is about (its match, round, and whether the match is over). */
const seqAt = { on: false, match: -1, round: -1, final: false };
const seqInfo = { clip: null, index: 0, T: 0, slowNow: false, progress: 0, fresh: false, no: -1 };
/** The clip whose moment's sound has played (its number). */
let seqSoundNo = -1;
const endShow = createEndShow(hud.root, {
  skip: () => seqPress(),
  again: restart,
  lobby: () => { if (client && client.owner) client.toLobby(); },
  canAgain: () => !DEMO && !net,
  sound: (name) => hooks.ui(name),
});
/** Forgets the sequence (a new room, solo match or match). */
function resetSequence() {
  seq.key = ''; seq.step = ''; seq.clips = []; seq.ci = -1;
  seenPhase = ''; seenMatch = -1; seenRound = -1; seqAt.on = false; seqClient = null; seqSoundNo = -1;
}
/** True if nobody else is connected in this room (solo play, or a room left to this page): skipping may go on at once. */
function aloneInRoom() {
  if (!net) return true;
  const l = client && client.lobby;
  if (!l) return true;
  let people = l.watchers || 0;
  for (const s of l.seats) if (s.kind === 'human' && s.conn) people++;
  return people <= 1;
}
/** A press of skip (the button, Enter, Escape): see seqSkip in src/ui/sequence.js. True if it did something. */
function seqPress() {
  if (!client || screen !== 'game' || DEMO) return false;
  const r = seqSkip(seq, client.clock(), aloneInRoom());
  if ((r === 'go' || seq.go) && seq.seen && !seq.goSent) { seq.goSent = true; client.seen(seq.round, true); }
  return !!r;
}
debug.seq = () => ({ step: seq.step, key: seq.key, final: seq.final, ci: seq.ci, built: seq.built, seen: seq.seen, go: seq.go, stage: endShow.stage(),
  clips: seq.clips.map((k) => [k.c[CL.ID], CLIP_KINDS[k.c[CL.KIND]], k.c[CL.A], k.c[CL.B], k.c[CL.F], k.c[CL.L], k.c[CL.M], k.c[CL.S], HOWS[k.c[CL.HOW]], k.c[CL.FLAGS], k.n]),
  winner: client && client.view.ready ? winnerSeat(client.view) : -1 });
debug.replay = (bytes = false) => storeStats(replayStore, bytes);
debug.rend = () => (client && client.rend ? { r: client.rend.r, n: client.rend.n, c: client.rend.c, rh: client.rend.rh, ms: client.rend.ms } : null);
debug.seqPress = seqPress;
debug.standings = () => endShow.shown();

const input = createInput({
  canvas,
  render,
  actions: {
    canAct,
    myU: () => { const pl = client && me(); return pl ? pl.u : null; },
    worldRadius: () => worldOfRules(client ? client.rules : null).radius,
    canJump: () => canAct() && client.canJump(),
    jump: (charge) => { if (!canAct()) return 0; const seq = client.jump(charge); if (seq && hooks.ownMove) hooks.ownMove('jump', charge); return seq; },
    catchPress: () => {
      if (!canAct()) return 0;
      const seq = client.catchPress();
      if (seq) { hud.flashCatch(); if (hooks.ownMove) hooks.ownMove('catchOpen'); }
      return seq;
    },
    swap: () => (canAct() && client ? client.swap() : 0),
    carried: () => { const pl = me(); return pl ? pl.carried : 0; },
    walk: (t) => { if (coach) coach.walked(); return client.walk(t); },
    stop: () => client && client.stop(),
    aim: (d) => client.aim(d),
    cancelAim: () => client && client.cancelAim(),
    throwRock: (d, s) => {
      // The drag curve is laid out for the standard world; scale it to this one.
      const seq = client.throwRock(d, s * gaugeSpeeds.scale);
      // Your throw is heard as you let go, not a round trip later. The sound's pitch follows
      // the drag (s), which reads the same on every world.
      if (seq) hooks.ownThrow(s);
      return seq;
    },
    noRock: () => { hud.flashNoRock(mySeat()); hooks.noRock(); },
    key: (code, e) => {
      if (screen !== 'game') return;
      if (e.repeat && (code === 'KeyP' || code === 'KeyR' || code === 'KeyH' || code === 'KeyM')) return;
      if (code === 'Escape' && hud.menuOpen()) hud.setMenu(false);
      else if (code === 'Escape' && helpOpen) toggleHelp(false);
      // The round's end (0.1.00): Escape or Enter skips your highlights (then the standings' build-up; alone, goes on).
      else if ((code === 'Escape' || code === 'Enter' || code === 'NumpadEnter') && !e.repeat && seq.step && seqPress()) e.preventDefault();
      else if (code === 'KeyP' && !helpOpen && !net) setPaused(!paused);
      else if (code === 'KeyR' && !net) restart();
      else if (code === 'KeyH' || code === 'Slash') toggleHelp();
      else if (code === 'KeyM') toggleMute();
      else if (code === 'KeyV') watchNext(e.shiftKey ? -1 : 1);
      // Enter skips a round only computer players are left in (the host), before the chat sees it.
      else if ((code === 'Enter' || code === 'NumpadEnter') && !e.repeat && skipShown() === 'host') { e.preventDefault(); skipRound(); }
    },
  },
});

/** While watching: the camera goes to the next (or, with -1, the previous) player still in. */
function watchNext(dir) {
  if (!client || !view().ready) return;
  const v = view(), pl = me();
  if (pl && pl.alive && v.phase === 'play') return;
  const n = v.players.length;
  const from = followSeat();
  for (let k = 1; k <= n; k++) {
    const s = ((from + dir * k) % n + n) % n;
    const o = v.players[s];
    if (o && o.alive && s !== mySeat()) { follow = s; return; }
  }
}
/**
 * Whether the skip to the end of the round shows now (0.0.11), and as what: 'host' (this page hosts:
 * the room's owner, or solo play), 'guest' (a small mark: the host can skip), or ''.
 */
function skipShown() {
  if (DEMO || !client || screen !== 'game' || client.status !== 'playing') return '';
  const v = view();
  if (!v.ready || v.skipping || v.hold > 0 || !skippable(v.rules, v.phase, v.players)) return '';
  return client.owner ? 'host' : 'guest';
}
/** The host asks to skip to the end of the round (the host checks it may). */
function skipRound() {
  if (skipShown() !== 'host') return;
  input.cancelAim();
  client.skipRound();
}
debug.skipShown = skipShown;

// Key caps on the buttons (0.0.11): shown on a device with a keyboard: a mouse that hovers, or once a
// key has been pressed outside a text field. A touch-only device shows none.
let keyCaps = false;
function setKeyCaps(on) {
  if (on === keyCaps) return;
  keyCaps = on;
  document.body.classList.toggle('kbd', on);
}
try {
  const mq = matchMedia('(hover: hover) and (pointer: fine)');
  setKeyCaps(mq.matches);
  if (mq.addEventListener) mq.addEventListener('change', () => { if (mq.matches) setKeyCaps(true); });
} catch { setKeyCaps(false); }
addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || e.key === 'Unidentified') return;
  setKeyCaps(true);
}, true);
debug.keyCaps = () => keyCaps;

input.holdTurn(hud.turnLeft, 1);
input.holdTurn(hud.turnRight, -1);
input.attachStick(hud.stick, hud.stickKnob);
input.attachJump(hud.jumpBtn);
input.attachCatch(hud.catchBtn);

/**
 * The control scheme (the settings' choice, or the page option; the default follows the screen) and
 * the joystick's side: the input and the HUD's layout follow at once.
 */
function applyControls() {
  const scheme = controlScheme(CONTROLS_PARAM || prefs.get('controls'), touchFirst());
  const side = prefs.get('stickSide');
  input.setScheme(scheme);
  hud.setControls(scheme, side);
  radar.resize();
  radarTimer = 0;
}
debug.controls = () => ({ scheme: input.scheme, side: prefs.get('stickSide') });

// The screens over the view: the menu, the lobby, notices, the connection overlay.
const menuRoot = h('div', { id: 'menu-root' });
const lobbyRoot = h('div', { id: 'lobby-root' });
const chatOverlayRoot = h('div', { id: 'chat-root' });
const toastRoot = h('div', { id: 'toast-root' });
const overlayRoot = h('div', { id: 'overlay-root' });
app.append(menuRoot, lobbyRoot, chatOverlayRoot, toastRoot, overlayRoot);
const toasts = createToasts(toastRoot);
const overlay = createOverlay(overlayRoot);
let menu = null, lobbyUi = null, chat = null;
const settingsUi = createSettings(app, { sound, prefs, wakeAvailable: !!browserWakeRequest(), coachAgain: () => coachAgain() });

// ---- The first-game coach (0.0.09; src/ui/coach.js) ------------------------------------------------
/** The coach's steps in this solo game (null: none: coached already, a room, the demo). */
let coach = null;
const coachView = createCoachView(hud.root, { gauge: hud.gauge, stick: hud.stick, onDismiss: () => { if (coach) coach.dismiss(); } });
/** A coach for a solo game, unless this browser has been coached (or it is the demo). */
function startCoach() {
  coach = !DEMO && !net && !coachDone() ? createCoachLogic({ onDone: () => setCoachDone() }) : null;
  // With a mouse the ghost is a pointer mark, not a fingertip.
  if (coach) coachFrame.mouse = !touchFirst();
}
/** The settings' "show the coach again": forgotten, and back at once in a solo game. */
function coachAgain() {
  setCoachDone(undefined, false);
  if (!net && client && screen === 'game') startCoach();
}
debug.coach = () => ({ step: coachView.shown, state: coach ? { ...coach.state } : null });
/** Opens the settings panel (from the menu, the lobby or the game menu). */
function openSettings() {
  input.releaseAll();
  settingsUi.open();
}
debug.settings = settingsUi;

// Every button press has a soft click (a toggle for the buttons marked data-sound="toggle"; none
// for those marked "none"), from one listener, so no screen has to remember to ask for it.
document.addEventListener('click', (e) => {
  const b = e.target && e.target.closest ? e.target.closest('button') : null;
  if (!b || b.disabled) return;
  const kind = b.dataset.sound;
  if (kind === 'none') return;
  hooks.ui(kind === 'toggle' ? 'toggle' : 'click');
}, true);

// Installing as an app: the menu's Install button shows while the browser offers it.
let installFn = null;
watchInstall((fn) => { installFn = fn; if (menu) menu.setInstall(!!fn); });
registerServiceWorker();
debug.canInstall = () => !!installFn;

/** Matches everything to the window size. */
function onResize() {
  applyControls();
  render.resize();
  radar.resize();
  input.layout(render.width, render.height);
  hud.layoutGauge(input.gaugeFrac, gaugeSpeeds);
  radarTimer = 0;
}
addEventListener('resize', onResize);
addEventListener('orientationchange', onResize);

// ---- Screens ---------------------------------------------------------------------------------------
/** Shows one screen: 'menu', 'lobby' or 'game' (and 'none' while connecting). */
function setScreen(s) {
  if (s === screen) return;
  screen = s;
  document.body.dataset.screen = s;
  if (s !== 'game') {
    input.releaseAll();
    hud.setMenu(false);
    helpOpen = false;
    hooks.reset(); // the meteor warning stops with the match
  }
  updateWake();
  if (chat) {
    if (s === 'lobby' && lobbyUi) chat.setMode('lobby', lobbyUi.chatSlot);
    else chat.setMode(s === 'game' ? 'game' : 'off');
    if (s === 'game') hud.chatSlot.append(chat.button); else chat.button.remove();
  }
  if (s === 'game') { hud.resetChips(); onResize(); }
}

/** The menu, with an error to show if there is one. */
function showMenu(error = '') {
  const last = loadLastRoom();
  menu = createMenu(menuRoot, {
    name: myName,
    code: JOIN_CODE,
    rejoin: last ? last.code : '',
    // Rejoin tries the host and next addresses the room last announced, then its code.
    onRejoin: (name, code) => { remember(name); joinRoom(last ? last.kind : 'online', code, { addrs: rejoinAddresses({ publicAddr: roomAddress(code), host: last && last.host, next: last && last.next }), persistMs: ROOM.REJOIN_FOR_MS, key: last && last.key ? { gid: last.gid, key: last.key } : null }); },
    onHost: (name) => { remember(name); hostRoom('online'); },
    onJoin: (name, code) => { remember(name); joinRoom('online', code); },
    onSolo: (name) => { remember(name); showSoloPanel(); },
    onSettings: () => openSettings(),
    onInstall: () => { if (installFn) installFn(); },
    canInstall: !!installFn,
    onError: () => hooks.ui('error'),
  });
  setScreen('menu');
  if (error) menu.setStatus(error, 'error');
  menu.focus();
}

/** Keeps the name typed in the menu. */
function remember(name) {
  myName = saveName(name);
}

// ---- Solo ------------------------------------------------------------------------------------------
/** The solo panel: world, computer players, strength, mode; Start plays. */
function showSoloPanel() {
  createSoloPanel(menuRoot, {
    choice: loadSoloChoice(),
    onStart: (c) => {
      soloSetup = { world: c.world, worldSeed: c.worldSeed, seats: c.bots + 1, level: c.level, mode: c.mode, teams: false, specialRocks: c.specialRocks !== false };
      startSolo();
    },
    onBack: () => showMenu(),
  });
  setScreen('menu');
}

/** A fresh solo host and client: the match starts as soon as you have a seat (at once in the demo). */
function startSolo() {
  if (client) client.close();
  if (host) host.close();
  unbindClient();
  setSeatColors(null);
  render.recolorPlayers();
  colorsKey++;
  host = new HostSession({ clock: sched.now, seats: soloSetup.seats, seed, botsFill: true, rules: soloRules(), level: soloSetup.level, workClock: realNow, endSequence: true });
  const [a, b] = link.pair();
  host.accept(a, { owner: true });
  storeReset(replayStore);
  resetSequence();
  client = new ClientSession(b, { clock: sched.now, spectate: DEMO, name: myName, replay: replayStore });
  if (DEMO) host.start();
  else host.on('lobby', (lobby) => { if (!host.started && lobby.seats.some((s) => s.kind === 'human')) host.start(); });
  follow = DEMO ? 0 : -1;
  demoEndAt = -1;
  hurtUntil = 0;
  lastHitBy.fill(-1); wasWatching = false;
  names = null; namesKey = '';
  hooks.reset();
  if (!coach || coach.done) startCoach();
  setScreen('game');
}

/** Leaves solo play for the menu. */
function leaveSolo() {
  if (client) client.close();
  if (host) host.close();
  host = null; client = null;
  setPaused(false);
  showMenu();
}

// ---- Rooms ---------------------------------------------------------------------------------------------
/** Bumped by every leave, so the late result of an older attempt is dropped. */
let roomGen = 0;
let unbind = [];
let welcomeTimer = 0, reconnectTimer = 0, reconnectUntil = 0, noRoomCount = 0;
let awayNotice = null;
let bgWorker = null;
/** The seats' names for the player chips (null in solo play), and keys that change with them. */
let names = null, namesKey = '', colorsKey = 0;
/** A computer player's seat a watcher could take at the next round. */
let seatFree = false;

/** Stops listening to the client. */
function unbindClient() {
  for (const off of unbind) off();
  unbind = [];
}

/** Listens to a room's client: the lobby, the match, chat, and the connection's fate. */
function bindClient(c) {
  unbindClient();
  unbind.push(
    c.on('welcome', () => welcomed(c)),
    c.on('refused', ({ why }) => {
      clearTimeout(welcomeTimer);
      const kind = JOIN_ERROR_TEXT[why] ? why : 'other';
      failRoom(new JoinError(kind), kind === 'full' || kind === 'other');
    }),
    c.on('lobby', applyLobby),
    c.on('start', () => { setScreen('game'); hud.resetChips(); hurtUntil = 0; follow = -1; lastHitBy.fill(-1); wasWatching = false; hooks.reset(); hooks.ui('roomStart'); }),
    c.on('ended', () => setScreen('lobby')),
    c.on('chat', (l) => {
      if (chat) chat.add(l);
      if (!l.sys && !(l.seat >= 0 && l.seat === c.seat)) hooks.ui('chat');
    }),
    c.on('nope', ({ why }) => {
      hooks.ui('error');
      if (why === 'chat-fast') { if (chat) chat.showNote('Too fast. Wait a moment.'); }
      else if (why === 'color') toasts.notice('That colour is taken', 'warn');
      else if (why === 'cfg') toasts.notice('Too many players for that', 'warn');
      else if (why === 'team') toasts.notice('Not now: un-ready first', 'warn');
      else if (why === 'start') toasts.notice('Not everyone is ready', 'warn');
      else if (why === 'skip') toasts.notice('Not now: someone is still in the round', 'warn');
    }),
    c.on('away', ({ on }) => setAway(on)),
    c.on('closed', (info) => onClosed(info.why, info)),
  );
}

/** The host let this page's client in: the room as it is now (remembered, not announced). */
function welcomed(c) {
  clearTimeout(welcomeTimer);
  if (c.key) roomKey = { gid: c.gid, key: c.key };
  noRoomCount = 0;
  overlay.hide();
  rememberRoom();
  if (chat) chat.setLines(c.chatLines);
  setAway(c.hostAway);
  hooks.lobbyReset();
  applyLobby();
  setScreen(c.status === 'playing' ? 'game' : 'lobby');
}

/** Keeps the room for Rejoin: its code, and the host and next addresses it announced. */
function rememberRoom() {
  if (net) saveLastRoom(net.code, net.kind, { host: net.hostAddr, next: client && !net.owner ? client.next : (host && host.lastNext) || '', gid: roomKey ? roomKey.gid : '', key: roomKey ? roomKey.key : '' });
}

/** The lobby changed: colours, names, the lobby screen, the heir's port, and the checks' auto-play. */
function applyLobby() {
  const l = client && client.lobby;
  if (!l) return;
  if (net) { net.gen = l.gen; rememberRoom(); }
  keepHeirPort();
  if (setSeatColors(l.seats.map((s) => s.color))) { render.recolorPlayers(); colorsKey++; }
  names = l.seats.map((s) => (s.kind === 'bot' ? (s.hold ? s.name : 'CPU') : s.kind === 'human' ? s.name : ''));
  namesKey = names.join('\n');
  seatFree = l.seats.some((s) => s.kind === 'bot' && !s.hold);
  // Guests coming, going and readying are heard in the lobby; during a match only remembered.
  hooks.lobby(l, client.seat, client.status !== 'lobby');
  if (lobbyUi) lobbyUi.update(l, client.seat, client.owner);
  if (AUTO && client.status === 'lobby') {
    const mine = l.seats[client.seat];
    if (!client.owner && mine && mine.kind === 'human' && !mine.ready) client.setReady(true);
    const people = l.seats.filter((s) => s.kind === 'human' && s.conn).length;
    if (client.owner && l.can && people >= 2) client.start();
  }
}

/** Shows or takes down the notice that the host's page is in the background. */
function setAway(on) {
  if (on && !awayNotice && net && !net.owner) awayNotice = toasts.standing('Host\'s screen is off · the game may stall');
  else if (!on && awayNotice) { awayNotice(); awayNotice = null; }
}

/** The invite link for this room. */
function roomLink() {
  const base = `${location.origin}${location.pathname}`;
  if (net && net.kind === 'local') return `${base}?local=join&code=${net.code}`;
  return inviteLink(base, net ? net.code : '');
}

/** Copies text, through the clipboard where allowed and a hidden field otherwise. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const t = h('textarea', { class: 'copy-buffer', readonly: true });
    t.value = text;
    document.body.append(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    t.remove();
    return ok;
  }
}

/** Sets up the screens for a room (and, with bindNow, listens to its client at once). */
function enterRoom(bindNow = true) {
  const code = net.code;
  hooks.lobbyReset();
  lobbyUi = createLobby(lobbyRoot, {
    code,
    on: {
      leave: () => leaveRoom(),
      copy: async () => toasts.notice(await copyText(roomLink()) ? 'Link copied' : roomLink(), 'good'),
      share: async () => {
        const url = roomLink();
        if (navigator.share) {
          try { await navigator.share({ title: 'Moonshot', text: `Join my Moonshot game: ${code}`, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
        }
        toasts.notice(await copyText(url) ? 'Link copied' : url, 'good');
      },
      ready: (on) => { hooks.ui(on ? 'ready' : 'toggle'); return client && client.setReady(on); },
      color: (c) => client && client.setColor(c),
      cfg: (cfg) => client && client.setCfg(cfg),
      seat: (i, kind) => client && client.setSeat(i, kind),
      kick: (i) => client && client.kick(i),
      start: () => client && client.start(),
      settings: () => openSettings(),
      team: (i, v) => client && client.setTeam(i, v),
      level: (i, v) => client && client.setLevel(i, v),
      even: () => client && client.evenTeams(),
      newSeed: () => client && client.setCfg({ worldSeed: 1 + Math.floor(Math.random() * 99999) }),
    },
  });
  if (!chat) {
    chat = createChat({
      send: (text) => (client ? client.chat(text) : 'closed'),
      isMine: (l) => !!client && !l.sys && l.seat >= 0 && l.seat === client.seat,
      overlayRoot: chatOverlayRoot,
      feedRoot: app,
    });
  }
  if (bindNow) bindClient(client);
  if (host) startBackgroundTicker();
}

/** Something went wrong before getting in: say what, offer to try again (when it may help) or go back. */
function failRoom(err, noRetry = false) {
  const kind = err && err.kind ? err.kind : 'other';
  const again = net ? { kind: net.kind, code: net.code, owner: net.owner } : null;
  // A room that is not there is forgotten (no Rejoin for it).
  const last = loadLastRoom();
  if (again && kind === 'no-room' && last && last.code === again.code) clearLastRoom();
  teardownRoom();
  hooks.ui('error');
  const buttons = [];
  if (again && !noRetry && kind !== 'kicked' && kind !== 'version') {
    buttons.push({ id: 'retry', label: 'RETRY', primary: true, onClick: () => (again.owner ? hostRoom(again.kind, again.code) : joinRoom(again.kind, again.code)) });
  }
  buttons.push({ id: 'back', label: 'BACK', primary: !buttons.length, onClick: () => { overlay.hide(); showMenu(); } });
  overlay.show({ id: 'failed', text: err && err.message ? err.message : JOIN_ERROR_TEXT.other, buttons });
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** The token this browser shows this room (never the permanent one; src/net/roomcode.js). */
const roomTok = () => roomToken(TOKEN, net ? net.code : '');

// ---- The room's addresses (0.0.08) ---------------------------------------------------------------
// A room is reached at its public address (its code) or at an address its host announced: the
// heir's own (src/net/transports.js, src/net/host.js). Which to try, and whether to take over, is
// decided in src/net/succession.js; this part only carries it out.
/** Addresses made unreachable on purpose, with the error to give (checks only: __moonshot.block). */
const blocked = new Map();
/** Sessions being tried (not yet let in): the frame loop steps them. */
const trials = new Set();
/** The port this page opens as the heir (its own address); the new host's when it takes over. */
let heirPort = null;
/** The heir's checkpoint kept while his host's fate is unclear (see onClosed). */
let heirCk = null;
/** A new host's hold on the room's public address, and its claim on it. */
let codeRoom = null, claimTimer = 0;
/** When (performance.now) this page took the room over, and when it then got the code (checks). */
let tookOverAt = -1, codeAt = -1;
/**
 * This page's link key for the room it is in ({ gid, key }, from the host's welcome; src/net/knock.js):
 * with it, it knocks before saying anything wherever it goes back to. Kept in moonshot.lastRoom too.
 */
let roomKey = null;
/** The last attempts' timings (checks: __moonshot.attempts). */
const attemptLog = [];
/** "Not hosting yet" links open on the heir's port now (at most NOT_HOST_MAX). */
let notHostOpen = 0;

/** A connection to the room at `addr` (a JoinError on failure). */
function connectAddr(kind, addr, timeoutMs = 0) {
  if (blocked.has(addr)) return Promise.reject(new JoinError(blocked.get(addr)));
  if (kind === 'online') return joinOnline(net.code, timeoutMs ? { addr, timeoutMs } : { addr });
  return joinLocal(net.code, { addr, timeoutMs: timeoutMs || 3000 });
}

/**
 * One attempt at a host at `addr`: { result, session }. result is 'welcome' (session is in), a
 * refusal's reason ('not-host', 'not-room', 'full', ...), a JoinError kind, or 'quiet' (connected,
 * but no welcome within ROOM.WELCOME_MS). Only a welcome keeps the session. With `knock` (and a link
 * key for the room) it knocks first and says nothing more unless the host proves it is the room
 * (src/net/knock.js): a wrong proof, 'not-room', or none within ROOM.PROOF_MS is 'not-room'.
 */
async function attempt(addr, timeoutMs = 0, { knock = true } = {}) {
  const t0 = performance.now();
  const log = { addr, connectMs: -1, proofMs: -1, welcomeMs: -1, result: '' };
  const done = (result, session) => { log.result = result; attemptLog.push(log); if (attemptLog.length > 30) attemptLog.shift(); return { result, session }; };
  let conn;
  try { conn = await connectAddr(net.kind, addr, timeoutMs); } catch (e) { return done(e && e.kind ? e.kind : 'other', null); }
  log.connectMs = Math.round(performance.now() - t0);
  const k = knock && roomKey ? { gid: roomKey.gid, key: roomKey.key, addr } : null;
  const s = new ClientSession(conn, { clock: realNow, name: myName, token: roomTok(), knock: k, replay: replayStore });
  trials.add(s);
  const result = await new Promise((resolve) => {
    const offs = [];
    let t = 0, tp = 0;
    // The first of these decides.
    const finish = (r) => { clearTimeout(t); clearTimeout(tp); for (const off of offs) off(); resolve(r); };
    offs.push(s.on('welcome', () => finish('welcome')), s.on('refused', ({ why }) => finish(why || 'other')), s.on('closed', () => finish('closed')),
      s.on('proved', () => { clearTimeout(tp); log.proofMs = Math.round(performance.now() - t0); }));
    if (s.status === 'knocking') tp = setTimeout(() => { if (s.status === 'knocking') finish('not-room'); }, ROOM.PROOF_MS);
    t = setTimeout(() => finish('quiet'), ROOM.WELCOME_MS);
  });
  trials.delete(s);
  if (result !== 'welcome') { s.close(); return done(result, null); }
  log.welcomeMs = Math.round(performance.now() - t0);
  return done(result, s);
}

/** A tried session the host let in becomes this page's client, at `addr`. */
function adopt(s, addr) {
  client = s;
  if (net) net.hostAddr = addr;
  bindClient(s);
  welcomed(s);
}

/** The JoinError for an attempt's result. */
const errorOf = (result) => new JoinError(JOIN_ERROR_TEXT[result] && result !== 'not-host' ? result : result === 'quiet' ? 'timeout' : result === 'not-host' || result === 'not-room' ? 'no-room' : 'other');

/**
 * The heir's port, kept in step with the lobby: open (at this page's own address, refusing anyone
 * with "not hosting yet") while the host names this page the heir; closed when it is no longer.
 */
function keepHeirPort() {
  if (!net || net.owner || !client) return;
  const want = client.heirYou && client.conn && client.conn.openPort ? client.conn.addr : '';
  if (heirPort && heirPort.addr !== want && !heirCk) { heirPort.close(); heirPort = null; }
  if (want && !heirPort) {
    heirPort = client.conn.openPort();
    heirPort.setHandler(answerNotHost);
    client.conn.onAddrLost = renewAddress;
  }
  // The new session has a checkpoint of its own, or is not the heir: the kept one is done with.
  if (heirCk && (!client.heirYou || client.takeoverCheckpoint())) heirCk = null;
}

/**
 * The heir's own address was taken by someone else while his broker link was down: he goes back to
 * his host on a new link (a new id), so the host announces the new address. (Not as a guest leaving:
 * the old link just ends, and his seat is kept for him as for anyone whose link dropped.)
 */
function renewAddress() {
  if (!net || net.owner || !client) return;
  const c = client;
  unbindClient();
  if (heirPort) { heirPort.close(); heirPort = null; }
  heirCk = null;
  client = null;
  try { c.conn.close(); } catch { /* gone */ }
  findRoomAgain({ addrs: [net.hostAddr], firstMs: 0, forMs: ROOM.RECONNECT_FOR_MS, text: 'Reconnecting...', endText: JOIN_ERROR_TEXT.lost, fresh: true });
}

/**
 * Someone reached the heir before he hosts: "not hosting yet" to whatever he sends (a knock or a
 * hello; he tries elsewhere and comes back). Each arrival is closed after NOT_HOST_MS whatever it
 * sent, and at most NOT_HOST_MAX are open at once.
 */
function answerNotHost(c) {
  if (notHostOpen >= ROOM.NOT_HOST_MAX) { c.close(); return; }
  notHostOpen++;
  let open = true;
  const end = () => { if (!open) return; open = false; notHostOpen--; c.close(); };
  c.onmessage = () => { if (open) c.send(refuse('not-host')); };
  c.onclose = () => { if (open) { open = false; notHostOpen--; } };
  setTimeout(end, ROOM.NOT_HOST_MS);
}

/** Hosts a room: the room code is registered first, then the host and this page's player. */
async function hostRoom(kind, fixedCode = null) {
  teardownRoom();
  const gen = ++roomGen;
  overlay.show({ id: 'connecting', text: 'Opening a room...', spin: true, buttons: [{ id: 'back', label: 'BACK', onClick: () => { roomGen++; overlay.hide(); showMenu(); } }] });
  setScreen('none');
  const h0 = new HostSession({ clock: realNow, seats: 4, seed, botsFill: true, lobbyAfterMs: ROOM.LOBBY_AFTER_MS, endSequence: true });
  let code = fixedCode || makeRoomCode();
  let handle = null;
  for (let tries = 1; ; tries++) {
    try {
      handle = await openCode(kind, code, h0);
      break;
    } catch (e) {
      if (gen !== roomGen) return;
      if (e && e.kind === 'code-taken' && !fixedCode && tries < ROOM.HOST_CODE_TRIES) { code = makeRoomCode(); continue; }
      net = { kind, code, owner: true, gen: 0, hostAddr: roomAddress(code) };
      failRoom(e instanceof JoinError ? e : new JoinError('other', e && e.message));
      return;
    }
  }
  if (gen !== roomGen) { handle.close(); return; }
  net = { kind, code, owner: true, gen: 0, hostAddr: roomAddress(code) };
  codeRoom = handle;
  h0.setAddresses([roomAddress(code)]);
  beHost(h0, { close: () => { if (codeRoom) { codeRoom.close(); codeRoom = null; } } });
  enterRoom();
}

/** Opens the room's public address (its code) for `h0`. */
function openCode(kind, code, h0) {
  return kind === 'online' ? hostOnline(code, (c) => h0.accept(c)) : Promise.resolve(hostLocal(code, (c) => h0.accept(c)));
}

/** This page hosts the room from now on (a new room, or taking over): the host, the transports, its own player. */
function beHost(h0, handle) {
  host = h0;
  room = handle;
  host.setAway(document.hidden);
  host.on('dropped', onGuestDropped);
  const [a, b] = memoryPair();
  host.accept(a, { owner: true });
  client = new ClientSession(b, { clock: realNow, name: myName, token: roomTok(), replay: replayStore });
}

/**
 * Joins a room: at its public address (its code), tried once, as a newcomer; or (Rejoin, holding a
 * link key) at `addrs` in turn, knocking at each (the addresses it last announced, then its code),
 * and last at the code as a newcomer. Only a host that lets us in counts. `persistMs`: go on trying
 * this long (Rejoin: the room may be changing host just then).
 */
async function joinRoom(kind, code, { addrs = null, persistMs = 0, key = null } = {}) {
  teardownRoom();
  const gen = ++roomGen;
  net = { kind, code, owner: false, gen: 0, hostAddr: '' };
  roomKey = key;
  overlay.show({ id: 'connecting', text: `Joining ${code}...`, spin: true, buttons: [{ id: 'back', label: 'BACK', onClick: () => leaveRoom() }] });
  setScreen('none');
  enterRoom(false);
  const list = (addrs && addrs.length && key ? addrs.map((addr) => ({ addr, knock: true })) : []).concat([{ addr: roomAddress(code), knock: false }]);
  const until = performance.now() + persistMs;
  let last = 'no-room';
  for (;;) {
    for (const { addr, knock } of list) {
      const { result, session } = await attempt(addr, 0, { knock });
      if (gen !== roomGen) { if (session) session.close(); return; }
      if (result === 'welcome') { adopt(session, addr); return; }
      if (attemptOutcome(result) === 'fail') { failRoom(errorOf(result), result === 'full'); return; }
      last = result;
    }
    if (performance.now() >= until) break;
    await pause(ROOM.FIND_GAP_MS * 3);
    if (gen !== roomGen) return;
  }
  failRoom(errorOf(last));
}

/**
 * The client's connection ended: why decides what the player sees.
 *   kicked / host (closed on purpose, nobody to take over): the room is over.
 *   handover (the room moves to the announced next address): the heir takes over there at once;
 *   the others join him there.
 *   lost: the heir checks the host's address himself and takes over only if nobody is registered
 *   there; the others try the announced next address and the host's (src/net/succession.js).
 */
function onClosed(why, info = {}) {
  if (!net) return;
  const c = client;
  if (why === 'kicked') { endRoom('kicked', JOIN_ERROR_TEXT.kicked); return; }
  if (why === 'host') { endRoom('closed', JOIN_ERROR_TEXT['host-closed']); return; }
  if (net.owner) { endRoom('lost', JOIN_ERROR_TEXT.lost); return; }
  const ck = (c && c.takeoverCheckpoint()) || (heirCk ? heirCk.ck : null);
  const myAddr = heirPort ? heirPort.addr : '';
  const nextAddr = c ? c.next : '';
  const hostAddr = net.hostAddr;
  if (c) { c.close(); unbindClient(); }
  client = null;
  input.releaseAll();
  if (why === 'handover') {
    if (ck && heirPort && info.addr === heirPort.addr) { becomeHost(ck); return; }
    dropHeirPort();
    findRoomAgain({ addrs: [info.addr], firstMs: 0, forMs: ROOM.FIND_HOST_MS, text: 'The host left. Joining the new host...', endText: JOIN_ERROR_TEXT['host-closed'], fresh: true });
    return;
  }
  if (ck && heirPort) { heirCk = { ck }; probeHost(); return; }
  dropHeirPort();
  const addrs = addressesToTry({ hostAddr, nextAddr, myAddr });
  const early = addrs.length > 1 ? [addrs[0]] : null;
  findRoomAgain({ addrs, firstMs: ROOM.RECONNECT_FIRST_MS, forMs: ROOM.RECONNECT_FOR_MS, text: 'Connection lost. Reconnecting...', endText: JOIN_ERROR_TEXT.lost, fresh: !!early, early });
}

/** Closes the heir's port (this page is not to take over), and forgets the kept checkpoint. */
function dropHeirPort() {
  if (heirPort) { heirPort.close(); heirPort = null; }
  heirCk = null;
}

/** Where a lost room is being looked for: the addresses, until when, what to say when giving up. */
let finding = { addrs: [], endText: '', fresh: false, early: null, firstAt: 0, heir: false };

/**
 * Looks for the room again at `addrs` (each try goes through them in turn): the first try after
 * `firstMs`, then again until `forMs` have passed. `fresh`: a new host is expected, so tries close
 * together, and "no such room" does not end it early. `early`: addresses tried already from
 * FIND_EARLY_MS, before the others (the host's own waits RECONNECT_FIRST_MS: its host takes a
 * returning player's seat from a quiet link only after LOBBY.STALE_MS). `heir`: this page is the
 * heir, holding a checkpoint, and may still take over (src/net/succession.js, heirMayTakeOver).
 */
function findRoomAgain({ addrs, firstMs, forMs, text, endText, fresh = false, early = null, heir = false }) {
  clearTimeout(reconnectTimer);
  const now = performance.now();
  reconnectUntil = now + forMs;
  noRoomCount = 0;
  finding = { addrs, endText, fresh, early, firstAt: now + firstMs, heir };
  overlay.show({ id: 'reconnecting', text, spin: true, buttons: [{ id: 'leave', label: 'LEAVE', onClick: () => leaveRoom() }] });
  reconnectTimer = setTimeout(reconnect, early ? Math.min(ROOM.FIND_EARLY_MS, firstMs) : firstMs);
}

/** One round of attempts to get back into the room (see findRoomAgain). */
async function reconnect() {
  if (!net || net.owner) return;
  const gen = roomGen;
  const { endText, fresh, heir } = finding;
  const addrs = finding.early && performance.now() < finding.firstAt ? finding.early : finding.addrs;
  for (const addr of addrs) {
    const lookMs = net.kind === 'online' ? ROOM.ONLINE_LOOK_MS : fresh ? ROOM.LOCAL_LOOK_MS : 0;
    const { result, session } = await attempt(addr, lookMs);
    if (gen !== roomGen) { if (session) session.close(); return; }
    if (result === 'welcome') { adopt(session, addr); return; }
    if (attemptOutcome(result) === 'fail') { failRoom(errorOf(result), result === 'full'); return; }
    if (heir && addr === net.hostAddr && heirMayTakeOver({ hasCheckpoint: !!heirCk, isHeir: !!heirPort, hostResult: result })) { becomeHost(heirCk.ck); return; }
    if (result === 'no-room') noRoomCount++;
  }
  if ((!fresh && noRoomCount >= ROOM.NO_ROOM_TRIES) || performance.now() >= reconnectUntil) { dropHeirPort(); endRoom('lost', endText); return; }
  reconnectTimer = setTimeout(reconnect, fresh ? ROOM.FIND_GAP_MS : ROOM.RECONNECT_GAP_MS);
}

/**
 * This page was the heir and lost the host: it checks the host's address itself (its own link may
 * be what dropped). Nobody registered there: it takes over. Let in: it stays a guest (keeping the
 * checkpoint until the new session has one of its own). Anything else (no route, a timeout, no
 * welcome): the old host may be alive, so it looks for the room as a guest, and takes over only if
 * the host's address later reports nobody there.
 */
async function probeHost() {
  const g = roomGen;
  overlay.show({ id: 'takeover', text: 'The host is gone. Checking...', spin: true, buttons: [{ id: 'leave', label: 'LEAVE', onClick: () => leaveRoom() }] });
  const { result, session } = await attempt(net.hostAddr, net.kind === 'online' ? ROOM.PROBE_ONLINE_MS : ROOM.PROBE_LOCAL_MS);
  if (g !== roomGen) { if (session) session.close(); return; }
  const d = afterProbe(result);
  if (d === AFTER_PROBE.GUEST) { adopt(session, net.hostAddr); return; }
  if (d === AFTER_PROBE.TAKE_OVER) { becomeHost(heirCk.ck); return; }
  findRoomAgain({ addrs: [net.hostAddr], firstMs: ROOM.FIND_GAP_MS, forMs: ROOM.RECONNECT_FOR_MS, text: 'Connection lost. Reconnecting...', endText: JOIN_ERROR_TEXT.lost, fresh: true, heir: true });
}

/**
 * This page carries the room on as its host, from the checkpoint (src/net/host.js,
 * HostSession.fromCheckpoint), at its own address (the heir's port, which everyone was told); it
 * then also takes the room's public address (its code) as soon as the broker lets it, so joining by
 * code and Rejoin work as before.
 */
function becomeHost(ck) {
  const g = roomGen;
  const port = heirPort;
  let h0 = null;
  try { h0 = port ? HostSession.fromCheckpoint(ck, { clock: realNow, lobbyAfterMs: ROOM.LOBBY_AFTER_MS, endSequence: true }) : null; } catch { h0 = null; }
  if (!h0) {
    // A checkpoint that cannot be used: the room ends here (it will be gone for the others too).
    dropHeirPort();
    endRoom('lost', JOIN_ERROR_TEXT.lost);
    return;
  }
  heirCk = null;
  tookOverAt = performance.now(); codeAt = -1;
  h0.setAddresses([port.addr]);
  port.setHandler((c) => h0.accept(c));
  net = { kind: net.kind, code: net.code, owner: true, gen: h0.gen, hostAddr: port.addr };
  beHost(h0, { close: () => { clearTimeout(claimTimer); if (codeRoom) { codeRoom.close(); codeRoom = null; } port.close(); if (heirPort === port) heirPort = null; } });
  bindClient(client);
  startBackgroundTicker();
  toasts.notice('You are the host now', 'good');
  claimStart = performance.now(); claimWarned = false;
  claimCode(g, h0, 0);
}

/** When the claim on the code began; whether players were told it could not be had. */
let claimStart = 0, claimWarned = false;

/** A new host tries to take the room's public address until he has it (it is free once the old host's page is gone). */
async function claimCode(g, h0, tries) {
  if (g !== roomGen || host !== h0 || codeRoom) return;
  try {
    const handle = await openCode(net.kind, net.code, h0);
    if (g !== roomGen || host !== h0) { handle.close(); return; }
    codeRoom = handle;
    codeAt = performance.now();
    h0.setAddresses([net.hostAddr, roomAddress(net.code)]);
  } catch {
    if (g !== roomGen || host !== h0) return;
    if (tries + 1 >= ROOM.CLAIM_FIRST.length && !claimWarned) {
      // Said once: the room goes on, but newcomers cannot find it by its code just now.
      claimWarned = true;
      toasts.notice('New players cannot join by code right now', 'warn');
      h0._system('New players cannot join by code right now');
    }
    if (performance.now() - claimStart >= ROOM.CLAIM_FOR_MS) return;
    claimTimer = setTimeout(() => claimCode(g, h0, tries + 1), tries < ROOM.CLAIM_FIRST.length ? ROOM.CLAIM_FIRST[tries] : ROOM.CLAIM_GAP_MS);
  }
}

/**
 * A guest's link to this page's host dropped. If that leaves no guest at all, this page may be the
 * one whose link went (a phone that lost its signal), and the heir may have taken the room over: it
 * looks at the next address it announced itself, and nowhere else. If the heir answers there as a
 * host, it tells anyone still linked where the room went, closes its room (freeing the code) and
 * joins as a guest (its seat is kept for it); otherwise it goes on hosting.
 */
let lonelyUntil = 0;
function onGuestDropped({ why }) {
  if (why !== 'lost' || !host || !net || !net.owner || !host.lastNext) return;
  if ([...host.peers.values()].some((p) => p.helloed && !p.owner)) return;
  lonelyUntil = performance.now() + ROOM.LONELY_LOOK_MS;
  lookForSuccessor(roomGen, host, host.lastNext);
}
async function lookForSuccessor(g, h0, addr) {
  if (g !== roomGen || host !== h0 || performance.now() > lonelyUntil) return;
  // A guest came back: it was only his link.
  if ([...h0.peers.values()].some((p) => p.helloed && !p.owner)) return;
  const { result, session } = await attempt(addr, net.kind === 'online' ? ROOM.ONLINE_LOOK_MS : ROOM.LOCAL_LOOK_MS);
  if (g !== roomGen || host !== h0) { if (session) session.close(); return; }
  if (lonelyChoice({ announced: h0.lastNext, looked: addr, result }) !== 'move') {
    setTimeout(() => lookForSuccessor(g, h0, addr), ROOM.RECONNECT_GAP_MS);
    return;
  }
  // The room went on without this page: everyone still here is sent after it, then it joins as a guest.
  h0.moveTo(addr);
  unbindClient();
  if (client) client.close();
  if (room) room.close();
  host = null; room = null; client = null;
  stopBackgroundTicker();
  net = { kind: net.kind, code: net.code, owner: false, gen: h0.gen + 1, hostAddr: addr };
  toasts.notice('Another player hosts the room now', 'warn');
  adopt(session, addr);
}

/** The room is over for this player: one sentence, and back to the menu. */
function endRoom(id, text) {
  clearLastRoom();
  teardownRoom();
  hooks.ui('error');
  overlay.show({ id, text, buttons: [{ id: 'back', label: 'BACK TO MENU', primary: true, onClick: () => { overlay.hide(); showMenu(); } }] });
}

/** Leaves the room on purpose, for the menu. A host hands the room over to his heir first. */
function leaveRoom() {
  const isHost = !!(host && net && net.owner);
  if (isHost && !host.handedOver) host.handOver();
  // Leaving keeps the room for Rejoin (the ten minutes count from now), unless it closed with him.
  if (keepLastRoom({ reason: 'leave', isHost, handedOver: isHost && host.handedOver })) {
    if (client && client.lobby) rememberRoom();
  } else clearLastRoom();
  teardownRoom();
  overlay.hide();
  showMenu();
}

/** Closes everything of the room this page is in (sessions, transport, screens, timers). */
function teardownRoom() {
  roomGen++;
  clearTimeout(welcomeTimer);
  clearTimeout(reconnectTimer);
  welcomeTimer = 0; reconnectTimer = 0;
  unbindClient();
  if (client) client.close();
  if (host) host.close();
  if (room) room.close();
  clearTimeout(claimTimer);
  if (codeRoom) { codeRoom.close(); codeRoom = null; }
  if (heirPort) { heirPort.close(); heirPort = null; }
  heirCk = null;
  roomKey = null;
  for (const s of trials) s.close();
  trials.clear();
  client = null; host = null; room = null; net = null;
  coach = null;
  stopBackgroundTicker();
  setAway(false);
  if (chat) { chat.destroy(); chat = null; }
  lobbyUi = null;
  lobbyRoot.replaceChildren();
  names = null; namesKey = '';
  storeReset(replayStore);
  resetSequence();
  if (setSeatColors(null)) { render.recolorPlayers(); colorsKey++; }
  setPaused(false);
  input.releaseAll();
}

// A host's page that is hidden gets its timers slowed to about once a second, and every other
// player's game would crawl. A worker's timer is not slowed that way: it keeps the host stepping.
function startBackgroundTicker() {
  stopBackgroundTicker();
  try {
    const src = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ROOM.BG_TICK_MS});`], { type: 'text/javascript' }));
    bgWorker = new Worker(src);
    URL.revokeObjectURL(src);
    bgWorker.onmessage = () => {
      if (performance.now() - lastRaf < LOOP.RAF_STALL_MS) return;
      try { tick(performance.now()); } catch (e) { pushError(e && e.stack ? e.stack : e); }
    };
  } catch { bgWorker = null; /* the plain fallback timer below still steps it, more slowly */ }
}
function stopBackgroundTicker() {
  if (bgWorker) { bgWorker.terminate(); bgWorker = null; }
}

// ---- Each frame ------------------------------------------------------------------------------------
/**
 * The seat the camera follows: you while you are in (and between rounds); while you are out, or
 * wait to come back (0.0.09: until 0.0.08 the camera stayed with you then), or only watch, a player
 * still in: the one you picked (a chip, the V key), first whoever hit you.
 */
function followSeat() {
  const v = view();
  const mine = me();
  if (mine && (mine.alive || v.phase !== 'play')) return mySeat();
  const pick = v.players[follow];
  if (pick && pick.alive && follow !== mySeat()) return follow;
  for (const p of v.players) if (p.alive && p.seat !== mySeat()) { follow = p.seat; return follow; }
  // Nobody else is in (the round is ending): stay with you, or where the camera was.
  if (mine) return mySeat();
  follow = Math.max(0, follow);
  return follow;
}

/** Effects for the host's events (the sounds: src/audio/hooks.js). */
function onEvents(evs, v, seat) {
  hooks.events(evs, v, soundCtx);
  const me0 = mySeat();
  for (const ev of evs) {
    if (ev.type === 'hit') {
      const pl = v.players[ev.seat];
      if (pl) render.spawnFx(pl.u, SEAT_HEX[ev.seat], 1.4, 0.7);
      hud.flashHit(ev.seat);
      hud.feedHit(ev, v);
      const by = ev.by >= 0 && !ev.meteor ? ev.by : -1;
      if (ev.seat >= 0 && ev.seat < lastHitBy.length) lastHitBy[ev.seat] = by >= 0 && by !== ev.seat ? by : -1;
      // Respawn: the points it gave rise from the thrower's chip ("+2" for a ring shot).
      if (by >= 0 && modeOf(v.rules).scored) hud.scorePop(by, hitPoints(by, ev.seat, false, (s) => (v.players[s] ? v.players[s].team : -1), !!ev.ring));
      if (ev.seat === me0 && me0 >= 0) {
        // You were hit: the edge flashes, the camera jolts, the phone buzzes (longer when you are out of the round).
        const out = modeOf(v.rules).lives && ev.lives === 0;
        hud.edgeFlash(out);
        if (shakeOn(prefs.get('shake'), reducedMotionNow)) hurtUntil = clock + FEEL.SHAKE_S;
        buzz(out ? FEEL.BUZZ_OUT : FEEL.BUZZ_HIT);
        // Out (or gone until you come back): the camera goes to whoever hit you.
        if (lastHitBy[me0] >= 0) follow = lastHitBy[me0];
      } else if (by === me0 && me0 >= 0) {
        // Your rock hit someone: a mark at the centre and a short buzz; a ring shot draws its ring round the world.
        hud.hitMark(!!ev.ring);
        buzz(FEEL.BUZZ_SCORE);
        const mine = v.players[me0];
        if (ev.ring && mine && ev.at) render.ringFlourish(mine.u, ev.at);
      }
    } else if (ev.type === 'landed') render.spawnFx(ev.at, 0x9AA6C0, 0.6, 0.45);
    else if (ev.type === 'meteorLand') render.spawnFx(ev.at, 0xFF7A3C, 1.0, 0.6);
    else if (ev.type === 'eliminated') {
      const pl = v.players[ev.seat];
      if (pl) render.spawnFx(pl.u, SEAT_HEX[ev.seat], 2.4, 1.0);
      if (ev.seat === me0) input.cancelAim();
      // The player you watch is out: the camera goes to whoever took him out, if he is still in.
      else if (ev.seat === follow) { const k = lastHitBy[ev.seat]; if (k >= 0 && v.players[k] && v.players[k].alive && k !== me0) follow = k; }
    } else if (ev.type === 'thrown' && ev.seat === me0 && coach) {
      coach.thrown(ev.speed || 0, worldOfRules(client.rules).ring);
    }
  }
}

/** Runs the network, the host and the client up to now. */
function advance() {
  // Sessions being tried (src/main.js, attempt) run even while this page has no client.
  for (const s of trials) s.update();
  if (!client) return;
  if (!net) {
    // Solo: the pretend network, the host and the client on the game clock (which pauses).
    if (paused) return;
    const now = gameNow();
    sched.runUntil(now);
    if (host) host.update();
    sched.runUntil(now);
    client.update();
    if (screen === 'game') input.update(now / 1000);
  } else {
    if (host) host.update();
    if (client) client.update();
    if (client && screen === 'game') input.update(realNow() / 1000);
  }
  if (host && host.state && hasNaN(host.state)) {
    pushError('NaN in the host state');
    if (!net) restart();
  }
}

/**
 * The world's speeds for the gauge, and the drag curve's scale to them (it is laid out for the
 * standard world). The marks are where the drag gives each outcome for the rock you would throw: a
 * heavy one leaves the hand slower (and never escapes), so its marks sit higher (src/sim/rocks.js).
 */
const gaugeSpeeds = { ring: CIRCULAR_SPEED, landLimit: LAND_LIMIT_SPEED, lost: LOST_SPEED, scale: 1, key: '' };
function worldSpeeds(kind = 0) {
  const W = worldOfRules(client ? client.rules : null);
  const key = `${W.key}/${kind}`;
  if (gaugeSpeeds.key !== key) {
    const kd = kindOf(kind);
    const lost = W.lost <= kd.ringCap * W.ring ? W.lost / kd.speed : 1e9;
    Object.assign(gaugeSpeeds, { ring: W.ring / kd.speed, landLimit: W.landLimit / kd.speed, lost, scale: W.ring / CIRCULAR_SPEED, key });
    hud.layoutGauge(input.gaugeFrac, gaugeSpeeds);
  }
  return gaugeSpeeds;
}

/** The jump being charged, as the renderer draws it: its flight (feet positions) and landing point. */
const jumpPreview = { pts: new Float32Array(3 * 400), count: 0, land: [0, 0, 1], code: 0, hex: 0 };
const jumpTmp = makeWalker(), jumpRes = { count: 0, code: 0, time: 0 };
/** The flight a jump of the charge held now would take, from where you are predicted to stand; null when none is held. */
function currentJump() {
  const charge = input.jumpCharge();
  const wk = client && client.jumpWalker();
  if (charge < 0 || !wk || !canAct() || wk.air) return null;
  const W = worldOfRules(client.rules);
  predictJump(W, wk, input.directed() ? charge : 0, jumpTmp, jumpPreview.pts, jumpPreview.land, jumpRes, 3);
  jumpPreview.count = jumpRes.count; jumpPreview.code = jumpRes.code;
  return jumpPreview;
}
/** The moves' state for the HUD's buttons (filled each frame). */
const movesUi = { canJump: false, charge: -1, lockLeft: 0, lockTotal: 1, catchOpen: false, rooted: false, result: '', canAct: false };
const catchTmp = {};

const shownAim = { u: null, dir: null, speed: 0 };
/** The aim to draw: yours while you drag, or a watched computer player's while it aims. */
function currentAim(seat) {
  const v = view();
  const mine = me();
  if (input.aim.active && input.aim.valid && mine) {
    shownAim.u = mine.u; shownAim.dir = input.aim.dir; shownAim.speed = input.aim.speed * gaugeSpeeds.scale;
    // The rock to be thrown decides the speed (src/sim/rocks.js) and what the preview shows.
    shownAim.kind = mine.hand && mine.hand.length ? mine.hand[0] : 0;
    shownAim.alt = mine.alt || 0;
    return shownAim;
  }
  const pl = v.players[seat];
  if (seat !== mySeat() && pl && pl.alive && pl.aiming && pl.aimPower > 0) {
    shownAim.u = pl.u; shownAim.dir = pl.facing; shownAim.speed = pl.aimPower;
    shownAim.kind = pl.hand && pl.hand.length ? pl.hand[0] : 0;
    shownAim.alt = pl.alt || 0;
    return shownAim;
  }
  return null;
}

/**
 * What the sound hooks need this frame: whose ears (the seat the camera follows), the screen's
 * right (the camera's forward x up, as input.js turns keys into walking), and your drag.
 */
function fillSoundCtx(seat) {
  soundCtx.mySeat = mySeat();
  soundCtx.listenerSeat = seat;
  soundCtx.paused = paused;
  soundCtx.aimActive = input.aim.active && input.aim.valid;
  soundCtx.aimSpeed = input.aim.speed;
  const cam = render.cam, r = soundCtx.right;
  if (cam && cam.fwd && cam.up) {
    const fw = cam.fwd, up = cam.up;
    r[0] = fw.y * up.z - fw.z * up.y; r[1] = fw.z * up.x - fw.x * up.z; r[2] = fw.x * up.y - fw.y * up.x;
  } else { r[0] = 0; r[1] = 0; r[2] = 0; }
}

/** The coach's frame (where the player is on the screen, his size, the screen), filled each frame it shows. */
const coachFrame = { x: 0, y: 0, feet: 0, size: 60, w: 1, h: 1, scheme: 'tap', mouse: false, side: 1, t: 0 };
const coachP = [0, 0, 0], coachOut = { x: 0, y: 0, z: 0 };
/** Shows the coach's step beside your player (or hides it). */
function updateCoach(step, v) {
  const pl = step ? me() : null;
  if (!pl) { coachView.update('', coachFrame); return; }
  const W = worldOfRules(client.rules);
  const g = W.radius + height(W, pl.u) + (pl.alt || 0);
  coachP[0] = pl.u[0] * g; coachP[1] = pl.u[1] * g; coachP[2] = pl.u[2] * g;
  render.project(coachP, coachOut);
  const feetY = coachOut.y;
  const gh = g + C.PLAYER_HEIGHT;
  coachP[0] = pl.u[0] * gh; coachP[1] = pl.u[1] * gh; coachP[2] = pl.u[2] * gh;
  render.project(coachP, coachOut);
  coachFrame.size = Math.max(20, feetY - coachOut.y);
  coachFrame.x = coachOut.x; coachFrame.y = (feetY + coachOut.y) / 2; coachFrame.feet = feetY;
  coachFrame.w = render.width; coachFrame.h = render.height;
  coachFrame.scheme = input.scheme; coachFrame.t = clock;
  // The ghost beside the player on the side clear of the scoreboard (with the joystick on the left the scoreboard is right of the middle).
  coachFrame.side = input.scheme === 'stick' && prefs.get('stickSide') === 'left' ? -1 : 1;
  coachView.update(step, coachFrame);
}

// The names over the other players (0.0.11): their layer is the HUD's, their options filled each frame.
const namesUi = createNames(hud.namesLayer, hud.root);
const namesOpts = { W: null, cam: null, project: render.project, width: 1, height: 1, mySeat: -1, followSeat: -1, names: null, enabled: true, now: 0, moon: null };
const moonInfo = { x: 0, y: 0, z: 0, r: 0 }, moonP = [0, 0, 0];
/** The names over the other players this frame (after the camera has moved). */
function updateNames(v, seat) {
  const W = render.world;
  namesOpts.W = W;
  namesOpts.cam = render.camera.position;
  namesOpts.width = render.width; namesOpts.height = render.height;
  namesOpts.mySeat = mySeat();
  // While you watch, the player followed is in the middle of the screen: no label over him either.
  namesOpts.followSeat = seat !== mySeat() ? seat : -1;
  namesOpts.names = names;
  namesOpts.enabled = prefs.get('names') !== false && !namesOpts.hide;
  namesOpts.now = clock;
  if (W && W.moon) { moonAt(W, v.time, moonP); moonInfo.x = moonP[0]; moonInfo.y = moonP[1]; moonInfo.z = moonP[2]; moonInfo.r = W.moon.radius; namesOpts.moon = moonInfo; } else namesOpts.moon = null;
  namesUi.update(v, namesOpts);
}
debug.names = (seat) => namesUi.info(seat);
debug.namesStats = namesUi.stats;

let lastDraw = -1;
// Options for the renderer and the HUD, filled in each frame (no new objects per frame).
const drawOpts = { dt: 0, clock: 0, followSeat: 0, turn: 0, aim: null, mySeat: -1, showMarker: false, frozen: false, jump: null, catchOpen: false, rooted: false, shake: 0, coachRing: false };
const hudOpts = { mySeat: -1, followSeat: 0, paused: false, helpOpen: false, settingsOpen: false, demo: DEMO, showRtt: LAG > 0, input: null, aim: null, outcome: 'land',
  online: false, owner: false, names: null, namesKey: '', colorsKey: 0, seatFree: false, clock: 0 };
// Frame costs (ms, smoothed): sim = the sessions (host, client, input); draw = everything drawn;
// view = updating the 3D scene from the view; gl = three.js drawing it; hud = the HUD and radar;
// own = the game's own code each frame (sim + view + hud), without the drawing itself.
const prof = { sim: 0, draw: 0, view: 0, gl: 0, hud: 0, own: 0, names: 0 };
debug.prof = prof;
const profAdd = (key, ms) => { prof[key] = +(prof[key] * 0.95 + ms * 0.05).toFixed(3); };

/** The seat a replay's camera follows (see replayFollow). */
let reelFollow = 0;
/** Seat positions at a clip's moment, from its snapshots (unit vectors; made once). */
const momentA = [0, 0, 1], momentB = [0, 0, 1];
/**
 * The seat a clip's camera follows: its main player (the thrower of a hit, the catcher, the one who escaped);
 * for a hit thrown from far away (more than about 60 degrees round the world at its moment: a ring shot, a
 * long lob) the one hit instead, or the moment itself would be out of sight.
 */
function replayFollow(k) {
  const c = k.c, a = c[CL.A], b = c[CL.B];
  if (CLIP_KINDS[c[CL.KIND]] !== 'hit' || b < 0 || b === a) return a;
  let j = 0;
  for (let i = 1; i < k.n; i++) if (Math.abs(k.list.t[i] - c[CL.M]) < Math.abs(k.list.t[j] - c[CL.M])) j = i;
  const ps = k.list.s[j][S_FIELDS.PLAYERS], U = P_FIELDS.U;
  if (!ps[a] || !ps[b]) return a;
  for (let i = 0; i < 3; i++) { momentA[i] = ps[a][U + i]; momentB[i] = ps[b][U + i]; }
  const dot = momentA[0] * momentB[0] + momentA[1] * momentB[1] + momentA[2] * momentB[2];
  return dot < Math.cos(1.05) ? b : a;
}
/**
 * Where a replay's camera looks: the clip's rock (the nearest flying rock of its thrower within
 * REPLAY_FACE_R units of the followed player), else the other player of the clip; null for neither.
 */
const REPLAY_FACE_R = 14;
function replayFace(c, followed) {
  const pv = playback.view, kind = CLIP_KINDS[c[CL.KIND]];
  const thrower = kind === 'catch' || kind === 'near' ? c[CL.B] : c[CL.A];
  const me0 = pv.players[followed];
  if (!me0) return null;
  const R = worldOfRules(client.rules).radius;
  let best = null, bd = REPLAY_FACE_R * REPLAY_FACE_R;
  for (const rk of pv.rocks) {
    if (rk.mode !== 'flying' || rk.owner !== thrower || rk.meteor) continue;
    const dx = rk.p[0] - me0.u[0] * R, dy = rk.p[1] - me0.u[1] * R, dz = rk.p[2] - me0.u[2] * R;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bd && d > 1) { bd = d; best = rk.p; }
  }
  if (best) return best;
  const other = followed === c[CL.A] ? c[CL.B] : c[CL.A];
  return other >= 0 && other !== followed && pv.players[other] ? pv.players[other].u : null;
}

/** The camera was on the winner, or in a replay, last frame (it comes back from there). */
let wasWinner = false, wasReel = false;
/** What the end-of-round panels need each frame (filled, not made). */
const endShowOpts = { mySeat: -1, names: null, online: false, owner: false, alone: true, demo: DEMO, now: 0, rend: null };
const collectClip = (f, l, out) => storeCollect(replayStore, f, l, out);

/**
 * The round's end as a sequence (0.1.00): begun when a round's end (or the match's) is seen, the whole
 * of it when this page saw it happen (else straight to the standings: it joined, or came back); the reel
 * taken as soon as the host's round end is in; after a new client session in the middle of it (a
 * hand-over, a reconnection) on to the standings, and the new host is told this page has seen them; over
 * when the next round's countdown begins. The host hears 'seen' once the standings are up (and 'go' when,
 * alone, the player asked to go on).
 */
function updateSequence(v) {
  const now = client.clock();
  const ph = v.phase;
  const match = client.matchNo, round = v.round, final = ph === 'matchEnd';
  const ended = ph === 'roundEnd' || final;
  // (Compared as numbers: nothing is made on the frames where nothing changes.)
  if (ended && !(seqAt.on && seqAt.match === match && seqAt.round === round && seqAt.final === final)) {
    // A Last One Standing match's last round: the same round's standings go on as the final table.
    const continuing = final && seqAt.on && seqAt.match === match && seqAt.round === round && seq.step;
    const fresh = seenPhase === 'play' && seenMatch === match && seenRound === round;
    seqAt.on = true; seqAt.match = match; seqAt.round = round; seqAt.final = final;
    if (continuing) seq.final = true;
    else {
      seqBegin(seq, { key: `${match}/${round}${final ? '/end' : ''}`, round, final, now, rend: client.rend && client.rend.r === round ? client.rend : null,
        highlights: prefs.get('highlights') !== false, reduced: reducedMotionNow, fresh, collect: collectClip, respawn: !modeOf(v.rules).lives });
    }
    seqClient = client;
    seqSoundNo = -1;
  } else if (!ended && seqAt.on) {
    seqAt.on = false;
    seq.step = '';
    seq.key = '';
  }
  if (seq.step) {
    if (seq.step === 'winner' && client.rend && client.rend.r === v.round) seqSetReel(seq, client.rend);
    if (client !== seqClient) {
      // A new client session mid-sequence (a new host): to the standings; the new host is told again.
      seqToStandings(seq, now, true);
      seq.seen = false;
      seqClient = client;
    }
    seqTick(seq, now);
    if (seq.step === 'standings' && !seq.seen) { seq.seen = true; client.seen(seq.round, seq.go); seq.goSent = seq.go; } else if (seq.seen && seq.go && !seq.goSent) { seq.goSent = true; client.seen(seq.round, true); }
  }
  seenPhase = ph;
  seenMatch = match;
  seenRound = round;
}

/** Draws one frame from the client's view. */
function draw(now) {
  let dt = lastDraw < 0 ? 0 : (now - lastDraw) / 1000;
  lastDraw = now;
  if (!(dt >= 0)) dt = 0;
  if (dt > 0) debug.fps = debug.fps ? debug.fps * 0.92 + (1 / dt) * 0.08 : 1 / dt;
  dt = Math.min(dt, LOOP.MAX_FRAME_DT);
  clock += dt;
  if (!client) return;
  const v = view();
  if (!v.ready) return;
  const tTop = performance.now();
  // The round's end as a sequence (0.1.00): which step, and in the highlights the clip and its moment.
  updateSequence(v);
  const reel = seq.step === 'reel' ? seqClip(seq, client.clock(), seqInfo) : null;
  const wSeat = seq.step === 'winner' ? winnerSeat(v) : -1;
  let seat = followSeat();
  if (wSeat >= 0) seat = wSeat;
  // Back to you after watching someone (you came back, or a new round): the camera swings over; to the
  // winner, and back from him, too (at once with reduced motion).
  const watching = seat !== mySeat() && mySeat() >= 0;
  if (!reel) {
    if (wasReel) render.resetCamera();
    render.follow(seat, ((wasWatching && !watching) || wSeat >= 0 || wasWinner) && !reducedMotionNow);
  }
  wasWatching = watching;
  wasWinner = wSeat >= 0;
  wasReel = !!reel;
  fillSoundCtx(reel ? reel.clip.c[CL.A] : seat);
  // In the highlights the live events are not shown or heard (the replay is); they are still drained.
  if (reel) { client.drainFx(); soundCtx.paused = true; } else onEvents(client.drainFx(), v, seat);
  hooks.frame(v, soundCtx);
  if (!playedMarked && !DEMO && v.phase === 'matchEnd' && mySeat() >= 0) { playedMarked = true; markPlayed(); }
  // The demo plays its sequence too, then starts again a moment after the final table is up.
  if (DEMO && v.phase === 'matchEnd' && (!seq.step || (seq.step === 'standings' && seq.built))) {
    if (demoEndAt < 0) demoEndAt = clock + LOOP.DEMO_RESTART;
    else if (clock >= demoEndAt) restart();
  }
  if (!reel) {
    threatTimer -= dt;
    if (threatTimer <= 0) {
      threatTimer = LOOP.THREAT_EVERY;
      threats = findThreats(v, seat, LOOP.THREAT_HORIZON, LOOP.THREAT_RADIUS, threats);
    }
  }
  const mineNow = me();
  hudOpts.speeds = worldSpeeds(mineNow && mineNow.hand && mineNow.hand.length ? mineNow.hand[0] : 0);
  const aim = currentAim(seat);
  const t0 = performance.now();
  drawOpts.dt = dt; drawOpts.clock = clock; drawOpts.followSeat = seat; drawOpts.turn = input.turn(); drawOpts.aim = aim;
  drawOpts.mySeat = mySeat(); drawOpts.showMarker = input.showMarker; drawOpts.frozen = paused;
  drawOpts.jump = currentJump();
  drawOpts.autoTurn = !input.steering();
  // A hit's jolt fades over its quarter second; the coach's step (its dotted ring is the renderer's).
  drawOpts.shake = clock < hurtUntil && !paused ? (hurtUntil - clock) / FEEL.SHAKE_S : 0;
  const coachStep = coach ? coach.update(paused ? 0 : dt, canAct() && !helpOpen && !settingsUi.isOpen && !hud.menuOpen() && seat === mySeat()) : '';
  drawOpts.coachRing = coachStep === 'orbit';
  const ci = client.catchInfo(catchTmp);
  drawOpts.catchOpen = ci.open;
  drawOpts.rooted = ci.rooted;
  movesUi.canAct = canAct(); movesUi.canJump = movesUi.canAct && client.canJump(); movesUi.charge = input.jumpCharge();
  movesUi.lockLeft = ci.lockLeft; movesUi.lockTotal = ci.lockTotal; movesUi.catchOpen = ci.open; movesUi.rooted = ci.rooted; movesUi.result = ci.result;
  hudOpts.moves = movesUi;
  drawOpts.face = null; drawOpts.faceSnap = false;
  if (reel) {
    // The replay: its own view, the clip's main player followed, turned toward the rock or the other player.
    const c = reel.clip.c;
    if (reel.fresh) {
      playback.start(reel.clip.list, reel.clip.n, client.rules, -1 - seq.clipNo);
      reelFollow = replayFollow(reel.clip);
      render.follow(reelFollow, false);
      render.resetCamera();
    }
    playback.seek(reel.T);
    playback.view.mySeat = mySeat();
    drawOpts.followSeat = reelFollow; drawOpts.aim = null; drawOpts.jump = null; drawOpts.shake = 0; drawOpts.coachRing = false;
    drawOpts.catchOpen = false; drawOpts.rooted = false; drawOpts.autoTurn = false; drawOpts.turn = 0; drawOpts.showMarker = false;
    drawOpts.face = replayFace(c, reelFollow);
    drawOpts.faceSnap = reel.fresh || reducedMotionNow;
    // The moment's sound, quieter, as the replay reaches it.
    if (seqSoundNo !== reel.no && reel.T >= c[CL.M] * C.DT) {
      seqSoundNo = reel.no;
      hooks.replayMoment(CLIP_KINDS[c[CL.KIND]], HOWS[c[CL.HOW]], !!(c[CL.FLAGS] & CF.RING));
    }
    render.draw(playback.view, drawOpts);
  } else render.draw(v, drawOpts);
  const tHud = performance.now();
  hudOpts.mySeat = mySeat(); hudOpts.followSeat = seat; hudOpts.paused = paused; hudOpts.helpOpen = helpOpen;
  hudOpts.settingsOpen = settingsUi.isOpen; hudOpts.clock = clock;
  hudOpts.input = input; hudOpts.aim = aim; hudOpts.outcome = render.aimOutcome;
  hudOpts.online = !!net; hudOpts.owner = !!net && client.owner; hudOpts.showRtt = LAG > 0 || (!!net && !net.owner);
  hudOpts.names = names; hudOpts.namesKey = namesKey; hudOpts.colorsKey = colorsKey; hudOpts.seatFree = seatFree;
  hudOpts.skip = skipShown();
  hudOpts.skipAgo = v.skippedAt > -1e8 ? (client.clock() - v.skippedAt) / 1000 : -1;
  hud.update(v, hudOpts);
  endShowOpts.mySeat = mySeat(); endShowOpts.names = names; endShowOpts.online = !!net; endShowOpts.owner = !!net && client.owner;
  endShowOpts.alone = aloneInRoom(); endShowOpts.demo = DEMO; endShowOpts.now = client.clock(); endShowOpts.rend = client.rend;
  endShow.update(v, endShowOpts, seq, reel);
  const tNames = performance.now();
  // (No names over the players in the replay: they belong to the live view.)
  namesOpts.hide = !!reel;
  updateNames(v, seat);
  profAdd('names', performance.now() - tNames);
  updateCoach(coachStep, v);
  radarTimer -= dt;
  if (radarTimer <= 0 && !reel) {
    radarTimer = LOOP.RADAR_EVERY;
    radar.draw(v, seat, render.cam, threats, render.path, render.aimOutcome, render.trail, clock);
  }
  const tEnd = performance.now();
  profAdd('draw', tEnd - t0);
  profAdd('view', render.timing.update);
  profAdd('gl', render.timing.gl);
  profAdd('hud', tEnd - tHud);
  // Everything this frame but three.js's drawing: the sessions, threats, sounds, scene update, HUD, radar.
  profAdd('own', lastSimMs + (tEnd - tTop) - render.timing.gl);
  debug.frames++;
  debug.drawCalls = render.drawCalls;
  debug.renderScale = render.renderScale;
}

/** One step of the page from the worker's timer: the sessions, the picture if anyone can see it, notices. */
function tick(now) {
  advance();
  if (screen === 'game' && !document.hidden) draw(now);
  else lastDraw = now;
  toasts.tick(now);
  if (chat) chat.tick(now);
}

let lastRaf = -1, lastSimMs = 0;
/** One animation frame. */
function frame() {
  requestAnimationFrame(frame);
  try {
    const now = performance.now();
    if (lastRaf > 0 && screen === 'game') render.adaptQuality(LOOP.SCALE_FEED_MS[prefs.get('renderScale')] || now - lastRaf);
    lastRaf = now;
    const t0 = performance.now();
    advance();
    lastSimMs = performance.now() - t0;
    profAdd('sim', lastSimMs);
    if (screen === 'game') draw(now);
    else lastDraw = now;
    toasts.tick(now);
    if (chat) chat.tick(now);
  } catch (e) {
    pushError(e && e.stack ? e.stack : e);
  }
}

onResize();
requestAnimationFrame(frame);

// Fallback timer: only takes over when animation frames stop arriving (headless screenshot tools,
// a hidden tab); in a normal tab it does nothing, so nothing is ever stepped twice.
setInterval(() => {
  const now = performance.now();
  if (now - lastRaf < LOOP.RAF_STALL_MS) return;
  try {
    advance();
    if (screen === 'game' && now - lastDraw > 120) draw(now);
    toasts.tick(now);
    if (chat) chat.tick(now);
  } catch (e) {
    pushError(e && e.stack ? e.stack : e);
  }
}, 16);

// Leaving the tab pauses solo play (the demo keeps running); a host's room says it is away.
// The screen's wake lock is dropped by the browser while hidden: it is taken again on return.
document.addEventListener('visibilitychange', () => {
  keeper.onVisibility();
  if (host && net) host.setAway(document.hidden);
  else if (document.hidden && !DEMO && !net && client && screen === 'game' && view().phase === 'play') setPaused(true);
});

// Closing the page (best effort: the browser may not wait): a host hands the room over to his heir
// (or, with nobody to take over, closes it: everyone is told at once); a guest says goodbye. The
// room is remembered for Rejoin, as of now. Only pagehide: beforeunload also fires when the page
// then stays (a cancelled navigation), and the room would have been handed over for nothing.
function leavingPage() {
  rememberRoom();
  if (host && net && !host.handedOver) host.handOver();
  else if (host && net) host.close();
  if (room) room.close();
  if (client) client.close();
}
addEventListener('pagehide', leavingPage);
// A page brought back from the browser's back-forward cache after leaving: its room is gone.
addEventListener('pageshow', (e) => { if (e.persisted && net) { teardownRoom(); showMenu(); } });

debug.restart = restart;
debug.render = render;
debug.input = input;
debug.setPaused = setPaused;
debug.leave = () => (net ? leaveRoom() : leaveSolo());
debug.chat = () => (chat ? { open: chat.open, unread: chat.unread, mode: chat.mode } : null);
// For checks of the hand-over (tools/handover.mjs): make an address unreachable with a given error
// (as a network in between would), let it through again, end this page's link as if it had died.
debug.block = (addr, kind = 'no-route') => { blocked.set(addr, kind); return true; };
debug.unblock = (addr) => { if (addr) blocked.delete(addr); else blocked.clear(); return true; };
debug.attempts = () => attemptLog.slice();
debug.cutLink = () => { const c = client && client.conn; if (c && c.drop) { c.drop(); return true; } return false; };

// ---- Start -------------------------------------------------------------------------------------------
if (SOLO_NOW) startSolo();
else if (LOCAL === 'host' || ONLINE === 'host') hostRoom(LOCAL === 'host' ? 'local' : 'online', CODE_PARAM || null);
else if (LOCAL === 'join' || ONLINE === 'join') {
  if (CODE_PARAM) joinRoom(LOCAL === 'join' ? 'local' : 'online', CODE_PARAM);
  else showMenu('A room code is 5 letters.');
} else showMenu();
