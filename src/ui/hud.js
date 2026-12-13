// The HUD: everything drawn in HTML over the 3D view. Player chips (name, lives or score, rocks held,
// round wins, the team mark), the clock (a round's, or Respawn's match), the round-trip readout,
// the power gauge, the countdown, Respawn's scoreboard, the round-end and match-end panels, help,
// the game menu (leave; back to the lobby for the host), a place for the chat button, the mute
// button (always one tap away during a match; it shows its state), and the "rotate your phone"
// cover. It reads the client's view and the input state each frame and writes to the page only what
// changed. Text goes in with textContent (player names included); the only markup set directly is
// this file's own icons.
// With more than four players the chips turn compact (colour, team mark, the mode's number; your
// own also shows your rocks): names are in the scoreboard and on a tap of a chip. Team-mates' chips
// sit together, team A (the ring) first.
// Moves (0.0.07): the Jump button (hold: it fills as it charges; dim while a jump cannot start), the
// Catch button (a press flashes it; the lockout after it shows as a sweep; dim while rooted), the
// joystick (in the joystick scheme), and the rock marks on your chip, each the shape of its rock's
// kind, first to be thrown first (a tap on them swaps the two). Where they sit depends on the control
// scheme and the joystick's side (setControls): the stick in its corner, Jump and Catch in the other,
// the radar moved up out of that corner; with tap to walk, Jump and Catch bottom right.
import { h, setText, setClass, setStyle } from './dom.js';
import { SEAT_CSS, OUTCOME_CSS } from '../render/render.js';
import { C, LAND_LIMIT_SPEED, LOST_SPEED, CIRCULAR_SPEED, modeOf } from '../sim/index.js';
import { versionText } from '../version.js';
import { SETTINGS_ICONS } from './settings.js';

const ICONS = {
  flying: '<svg viewBox="0 0 24 24" class="ico"><ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-20 12 12)"></ellipse><circle cx="12" cy="12" r="3.2" class="fill"></circle></svg>',
  timer: '<svg viewBox="0 0 36 36" class="ring"><circle cx="18" cy="18" r="15" class="track"></circle><circle cx="18" cy="18" r="15" class="arc"></circle></svg>',
  restart: '<svg viewBox="0 0 24 24" class="ico"><path d="M19 12a7 7 0 1 1-2.05-4.95"></path><path d="M19 4.5v4h-4" class="join"></path></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico ico-pause"><path d="M9 6v12M15 6v12"></path></svg><svg viewBox="0 0 24 24" class="ico ico-play hidden"><path d="M8 5.5l11 6.5-11 6.5z" class="join"></path></svg>',
  left: '<svg viewBox="0 0 24 24" class="ico"><path d="M8 7a8 8 0 1 1-2.5 7"></path><path d="M4 4.5l4 2.5-1 4.5" class="join"></path></svg>',
  right: '<svg viewBox="0 0 24 24" class="ico"><path d="M16 7a8 8 0 1 0 2.5 7"></path><path d="M20 4.5l-4 2.5 1 4.5" class="join"></path></svg>',
  rotate: '<svg viewBox="0 0 48 48" class="ico big"><rect x="15" y="6" width="18" height="30" rx="3"></rect><path d="M8 40a18 18 0 0 0 26 2"></path><path d="M30 38l4 4-5 2" class="join"></path></svg>',
  menu: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 7h14M5 12h14M5 17h14"></path></svg>',
  drag: '<svg id="drag" class="hidden" aria-hidden="true"><line id="drag-line" x1="0" y1="0" x2="0" y2="0"></line><circle id="drag-origin" cx="0" cy="0" r="7"></circle><circle id="drag-tip" cx="0" cy="0" r="4"></circle></svg>',
  jump: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 19c2-9 12-9 14 0"></path><path d="M12 13V4M8.5 7.5L12 4l3.5 3.5" class="join"></path></svg>',
  catch: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="7.5"></circle><circle cx="12" cy="12" r="2.6" class="fill"></circle><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"></path></svg>',
};

/** The rock kinds' class names for their marks (src/sim/rocks.js ids: plain, heavy, splitter, mine). */
const KIND_CLASS = ['k-plain', 'k-heavy', 'k-split', 'k-mine'];

/** m:ss for a number of seconds (rounded up). */
const fmtTime = (t) => {
  const s = Math.max(0, Math.ceil(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** 1st, 2nd, 3rd, 4th. */
const ordinal = (n) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;

/** A name cut to fit a player chip. */
const shortName = (name, max) => {
  const chars = Array.from(String(name || ''));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}.` : chars.join('');
};

/** Respawn's 'back in n' texts, made once (the status is compared every frame). */
const BACK_IN = Array.from({ length: 10 }, (_, n) => `BACK IN ${n}`);
/** Chips turn compact above this many players. */
const COMPACT_OVER = 4;
/** s a chip's name shows after a tap on a compact chip. */
const NAME_SHOW = 1.8;

/** A team's mark: a ring for team A, a diamond for team B (shapes, not only colours). */
const teamMark = (team) => h('span', { class: `tm ${team === 1 ? 'b' : 'a'}`, title: team === 1 ? 'team B' : 'team A', 'aria-label': team === 1 ? 'team B' : 'team A' });

/** Round trip readout colours: good, fair, poor (ms). */
const RTT_GOOD = 100, RTT_FAIR = 220;

/** The gauge's speeds on the standard world; ui.speeds gives the world's own (scale: its ring speed over the standard's). */
const STD_SPEEDS = { ring: CIRCULAR_SPEED, landLimit: LAND_LIMIT_SPEED, lost: LOST_SPEED, scale: 1 };

/**
 * Builds the HUD inside `root`. `on` holds the buttons' actions:
 *   restart(), pause(), help(force), again(), canAgain(), chip(seat), leave(), lobby(), canLobby(),
 *   mute() (toggles the sound's mute), settings() (opens the settings panel)
 * and (0.0.07) swap() (the rocks in hand), with the moves' elements jumpBtn, catchBtn, stick, stickKnob.
 * Returns { update(view, ui), layoutGauge(gaugeFrac), flashHit(seat), flashNoRock(seat), flashCatch(),
 *   radarCanvas, turnLeft, turnRight, chatSlot, setMenu(open), menuOpen(), setMuted(on), setControls(scheme, side) }.
 */
export function createHud(root, on) {
  const el = {};
  const btn = (id, title, icon, fn) => h('button', { class: 'btn', id, title, 'aria-label': title, html: icon, onclick: fn });

  el.dragLayer = h('div', { class: 'drag-layer', html: ICONS.drag });
  el.players = h('div', { id: 'players' });
  el.rtt = h('div', { class: 'chip stat hidden', id: 'rtt', title: 'round trip to the host' }, el.rttN = h('span', null, '--'), h('small', null, 'ms'));
  el.flying = h('div', { class: 'chip stat', id: 'flying', title: 'rocks in flight', html: ICONS.flying });
  el.flying.append(el.flyingN = h('span', null, '0'));
  el.timer = h('div', { class: 'chip stat', id: 'timer', title: 'round time', html: ICONS.timer });
  el.timer.append(el.timerN = h('span', { id: 'timer-n' }, '3:00'));
  el.timerArc = el.timer.querySelector('.arc');
  el.pause = btn('btn-pause', 'pause (P)', ICONS.pause, () => on.pause());
  el.restart = btn('btn-restart', 'restart (R)', ICONS.restart, () => on.restart());
  el.help = h('button', { class: 'btn', id: 'btn-help', title: 'help (H)', 'aria-label': 'help', onclick: () => on.help() }, h('span', { class: 'q' }, '?'));
  el.chatSlot = h('span', { class: 'chat-slot' });
  el.menuBtn = btn('btn-menu', 'menu', ICONS.menu, () => setMenu(!menuOpen));
  // Mute: its own sound would be muted by the tap that turns it off, so it plays none of the clicks.
  el.mute = btn('btn-mute', 'mute (M)', SETTINGS_ICONS.sound + SETTINGS_ICONS.muted, () => on.mute());
  el.mute.dataset.sound = 'none';
  el.mute.setAttribute('aria-pressed', 'false');
  el.soundIco = el.mute.querySelector('.ico-sound');
  el.mutedIco = el.mute.querySelector('.ico-muted');
  el.mutedIco.classList.add('hidden');
  const topbar = h('div', { id: 'topbar' },
    h('div', { class: 'chip title' }, 'MOONSHOT'),
    el.players,
    h('div', { class: 'right-group' }, el.rtt, el.flying, el.timer, el.restart, el.pause, el.chatSlot, el.mute, el.help, el.menuBtn));

  // The game menu: settings, leave, and for the host of a room, back to the lobby.
  el.leave = h('button', { class: 'btn wide', id: 'menu-leave', onclick: () => { setMenu(false); on.leave(); } }, 'LEAVE');
  el.toLobby = h('button', { class: 'btn wide', id: 'menu-lobby', onclick: () => { setMenu(false); on.lobby(); } }, 'BACK TO LOBBY');
  el.settingsBtn = h('button', { class: 'btn wide', id: 'menu-settings', onclick: () => { setMenu(false); on.settings(); } }, 'SETTINGS');
  el.menuPanel = h('div', { id: 'game-menu', class: 'panel modal hidden' },
    el.settingsBtn, el.toLobby, el.leave,
    h('button', { class: 'btn wide', onclick: () => setMenu(false) }, 'CLOSE'));
  let menuOpen = false;
  function setMenu(open) {
    menuOpen = !!open;
    setClass(el.menuPanel, 'hidden', !menuOpen);
    setClass(el.toLobby, 'hidden', !on.canLobby());
    setClass(el.menuBtn, 'on', menuOpen);
  }

  el.radarCanvas = h('canvas', { id: 'radar' });
  const radar = h('div', { id: 'radar-wrap', class: 'panel' }, el.radarCanvas);

  // Power gauge: zones laid out in drag space (so the gauge shows how far your finger travels).
  el.zDrop = h('div', { class: 'zone drop' }); el.zOrbit = h('div', { class: 'zone orbit' }); el.zEsc = h('div', { class: 'zone esc' });
  el.gCirc = h('div', { class: 'tick', title: 'ring speed' });
  el.gFill = h('div', { class: 'fill' }); el.gMarker = h('div', { class: 'marker' });
  el.lEsc = h('span', { class: 'z-esc' }, 'ESCAPE'); el.lOrbit = h('span', { class: 'z-orbit' }, 'ORBIT'); el.lDrop = h('span', { class: 'z-drop' }, 'DROP');
  el.gauge = h('div', { id: 'gauge', class: 'panel' },
    h('div', { class: 'g-head' }, 'PWR'),
    h('div', { class: 'g-body' },
      h('div', { class: 'g-labels' }, el.lEsc, el.lOrbit, el.lDrop),
      h('div', { class: 'g-bar' }, el.zDrop, el.zOrbit, el.zEsc, el.gCirc, el.gFill, el.gMarker)),
    h('div', { class: 'g-num' }, el.gSpeed = h('span', null, '--'), h('small', null, 'u/s')));

  el.left = btn('btn-left', 'turn view (Z)', ICONS.left, null);
  el.right = btn('btn-right', 'turn view (X)', ICONS.right, null);
  // Held to turn, many times a minute: no click sound each time.
  el.left.dataset.sound = 'none';
  el.right.dataset.sound = 'none';
  const turn = h('div', { id: 'turn' }, el.left, el.right);
  // The moves: Jump (hold) and Catch (a press), each with its own finger (src/ui/input.js), so they
  // make their own sounds, not the button click.
  el.jumpFill = h('span', { class: 'act-fill' });
  el.jumpBtn = h('button', { class: 'btn act touch-own', id: 'btn-jump', title: 'jump: hold to charge (Space)', 'aria-label': 'jump: hold to charge, let go to jump', 'data-sound': 'none', html: ICONS.jump });
  el.jumpBtn.prepend(el.jumpFill);
  el.catchSweep = h('span', { class: 'act-sweep' });
  el.catchBtn = h('button', { class: 'btn act touch-own', id: 'btn-catch', title: 'catch (E)', 'aria-label': 'catch an incoming rock', 'data-sound': 'none', html: ICONS.catch });
  el.catchBtn.prepend(el.catchSweep);
  el.pad = h('div', { id: 'pad' }, el.catchBtn, el.jumpBtn);
  // The joystick (the joystick scheme only): a base and a knob that follows the thumb.
  el.stickKnob = h('div', { class: 'stick-knob' });
  el.stick = h('div', { id: 'stick', class: 'touch-own', role: 'application', 'aria-label': 'walk: push the stick the way to go' }, h('div', { class: 'stick-ring' }), el.stickKnob);

  el.status = h('div', { id: 'status', class: 'chip hidden' });
  // Respawn's scoreboard: team totals (team play), then everyone by score, yours marked.
  el.board = h('div', { id: 'board', class: 'panel hidden', 'aria-label': 'scores' });
  el.countLabel = h('div', { class: 'count-label' });
  el.countN = h('div', { class: 'count-n' });
  el.count = h('div', { id: 'count', class: 'hidden' }, el.countLabel, el.countN);

  const row = (key, text, cls = '') => h('div', { class: `row${cls ? ` ${cls}` : ''}` }, typeof key === 'string' ? h('span', { class: 'key' }, key) : key, h('span', null, text));
  const iconKey = (icon) => h('span', { class: 'key key-ico', html: icon });
  const kindMarks = h('span', { class: 'key key-kinds' }, h('i', { class: 'k-heavy' }), h('i', { class: 'k-split' }), h('i', { class: 'k-mine' }));
  el.helpPanel = h('div', { id: 'help', class: 'panel modal hidden' },
    row('STICK', 'push: walk that way', 'only-stick'),
    row('TAP', 'walk there', 'only-tap'),
    row('DRAG', 'pull back, release: throw'),
    row('LEN', 'drag length = power'),
    row(iconKey(ICONS.jump), 'hold, let go: jump (Space)'),
    row(iconKey(ICONS.catch), 'as it arrives: catch (E)'),
    row(kindMarks, 'heavy · splitter · mine (Q swaps)'),
    row('WASD', 'walk'),
    row('Z X', 'turn view'),
    row('CHIP', 'tap a player: watch them'),
    row('M', 'sound on / off'),
    h('button', { class: 'btn wide', onclick: () => on.help(false) }, 'OK'),
    h('div', { class: 'version' }, `v${versionText()}`));

  // Round end: who took the round, and the tally.
  el.roundTitle = h('div', { class: 'end-title' });
  el.roundSub = h('div', { class: 'end-sub' });
  el.roundTally = h('div', { class: 'tally' });
  el.roundPanel = h('div', { id: 'round-end', class: 'panel modal hidden' }, el.roundTitle, el.roundSub, el.roundTally);

  // Match end: the winner, the tally, and another match.
  el.matchTitle = h('div', { class: 'end-title' });
  el.matchSub = h('div', { class: 'end-sub' });
  el.matchTally = h('div', { class: 'tally' });
  el.again = h('button', { class: 'btn wide primary', onclick: () => on.again() }, 'AGAIN');
  el.lobbyBtn = h('button', { class: 'btn wide primary', id: 'end-lobby', onclick: () => on.lobby() }, 'LOBBY');
  el.matchNote = h('div', { class: 'end-note hidden' }, 'Back to the lobby in a moment');
  el.matchPanel = h('div', { id: 'match-end', class: 'panel modal hidden' }, el.matchTitle, el.matchSub, el.matchTally,
    h('div', { class: 'end-buttons' }, el.again, el.lobbyBtn), el.matchNote);

  el.hud = h('div', { id: 'hud', class: 'ctl-tap side-right' }, topbar, el.board, radar, el.gauge, el.stick, el.pad, turn, el.status, el.count, el.helpPanel, el.roundPanel, el.matchPanel, el.menuPanel);
  el.rotate = h('div', { id: 'rotate', html: ICONS.rotate }, h('div', null, 'ROTATE'));
  root.append(el.dragLayer, el.hud, el.rotate);
  el.drag = el.dragLayer.querySelector('#drag');
  el.dragLine = el.dragLayer.querySelector('#drag-line');
  el.dragOrigin = el.dragLayer.querySelector('#drag-origin');
  el.dragTip = el.dragLayer.querySelector('#drag-tip');
  el.pauseIco = el.pause.querySelector('.ico-pause');
  el.playIco = el.pause.querySelector('.ico-play');

  // ---- Player chips ------------------------------------------------------------------------------
  const chips = [];
  let chipKey = null;
  /** The name to show for a seat: the lobby's, or in solo play YOU and CPU n. */
  const nameOf = (names, i, mySeat) => (names && names[i] ? names[i] : i === mySeat ? 'YOU' : `CPU ${i + 1}`);
  /** Seats in the order chips and tables show them: team A, then team B (free-for-all: by seat). */
  const seatOrder = (view) => {
    const order = view.players.map((p) => p.seat);
    return view.rules.teams ? order.sort((a, b) => (view.players[a].team - view.players[b].team) || a - b) : order;
  };
  /**
   * (Re)builds the chips when the number of seats, your seat, the rules, the names, the colours or
   * the teams change. `names` is the lobby's seat names (or null in solo play: no names shown).
   */
  function buildChips(view, mySeat, names, namesKey, colorsKey) {
    // Compared field by field, so nothing is made on the frames where nothing changed.
    const k = chipKey;
    let teamsKey = 0;
    for (let i = 0; i < view.players.length; i++) teamsKey = teamsKey * 3 + view.players[i].team + 1;
    if (k && k.n === view.players.length && k.me === mySeat && k.lives === view.rules.lives && k.wins === view.rules.roundWins
      && k.names === namesKey && k.colors === colorsKey && k.mode === view.rules.mode && k.teams === teamsKey) return;
    chipKey = { n: view.players.length, me: mySeat, lives: view.rules.lives, wins: view.rules.roundWins, names: namesKey, colors: colorsKey, mode: view.rules.mode, teams: teamsKey };
    el.players.textContent = '';
    chips.length = 0;
    const n = view.players.length;
    const compact = n > COMPACT_OVER;
    const lifeMode = modeOf(view.rules).lives;
    const maxName = n > 3 ? 7 : 10;
    setClass(el.players, 'compact', compact);
    let lastTeam = null;
    for (const i of seatOrder(view)) {
      const pl = view.players[i];
      const lives = [], ammo = [], wins = [];
      if (!compact && lifeMode) for (let k = 0; k < view.rules.lives; k++) lives.push(h('span', { class: 'pip on' }));
      if (!compact || i === mySeat) for (let k = 0; k < C.MAX_CARRY; k++) ammo.push(h('i'));
      if (lifeMode) for (let k = 0; k < view.rules.roundWins; k++) wins.push(h('b'));
      const name = !compact && names && names[i] ? names[i] : '';
      const num = compact || !lifeMode ? h('span', { class: 'pnum' }, '0') : null;
      const bubble = compact ? h('span', { class: 'pbubble' }, nameOf(names, i, mySeat)) : null;
      // The name sits beside the marks on a wide screen and above them on a small one (style.css).
      // Your own rock marks swap the two rocks in hand when tapped (not the chip's own tap).
      const ammoBox = ammo.length ? h('div', { class: `ammo${i === mySeat ? ' swap' : ''}`, title: i === mySeat ? 'swap the rocks in hand (Q)' : null,
        onclick: i === mySeat ? (e) => { e.stopPropagation(); if (on.swap) on.swap(); } : null }, ammo) : null;
      const chip = h('div', { class: `chip pchip${compact ? ' compact' : ''}${i === mySeat ? ' me' : ''}${name ? ' named' : ''}`, onclick: () => { on.chip(i); showName(i); }, title: nameOf(names, i, mySeat) },
        pl.team >= 0 ? teamMark(pl.team) : null,
        name ? h('span', { class: 'pname' }, shortName(name, maxName)) : null,
        h('div', { class: 'prow' },
          num,
          lives.length ? h('div', { class: 'pips' }, lives) : null,
          ammoBox,
          wins.length ? h('div', { class: 'wins', title: 'rounds won' }, wins) : null),
        !compact && i === mySeat && !name ? h('span', { class: 'tag' }, 'YOU') : null,
        bubble);
      chip.style.setProperty('--c', SEAT_CSS[i]);
      if (view.rules.teams && lastTeam !== null && pl.team !== lastTeam) el.players.append(h('span', { class: 'team-gap' }));
      lastTeam = pl.team;
      el.players.append(chip);
      chips[i] = { chip, num, lives, ammo, wins, bubble, l: -1, a: -1, w: -1, sc: null, alive: null, watch: null, named: false, hk: -1 };
    }
    measureTop();
  }

  /** How tall the top bar is now (the chips may take two rows): the scoreboard sits under it. */
  function measureTop() {
    const hgt = topbar.offsetHeight;
    if (hgt > 0) el.hud.style.setProperty('--top-h', `${hgt}px`);
  }

  // A compact chip's name, shown for a moment after a tap (timed by the frame clock: no timers).
  let nameSeat = -1, nameUntil = 0, hudClock = 0;
  function showName(i) { nameSeat = i; nameUntil = hudClock + NAME_SHOW; }

  // ---- Respawn's scoreboard -------------------------------------------------------------------------
  let boardKey = null;
  /** Side totals for team play: [team A, team B]. */
  const teamTotals = (view, out) => { out[0] = 0; out[1] = 0; for (const p of view.players) if (p.team >= 0) out[p.team] += p.score; return out; };
  const totals = [0, 0];
  /** Rebuilds the scoreboard when a score, a name, a colour or your seat changed. */
  function updateBoard(view, ui) {
    const show = !modeOf(view.rules).lives && view.players.length > 0;
    setClass(el.board, 'hidden', !show);
    if (!show) { boardKey = null; return; }
    let key = view.players.length * 7919 + ui.mySeat * 31;
    for (const p of view.players) key = (Math.imul(key, 31) + p.score * 13 + p.team + 2) | 0;
    if (boardKey && boardKey.k === key && boardKey.names === ui.namesKey && boardKey.colors === ui.colorsKey) return;
    boardKey = { k: key, names: ui.namesKey, colors: ui.colorsKey };
    fillScores(el.board, view, ui.names, ui.mySeat, true);
  }

  /**
   * A table of scores: team totals first in team play, then each player by score (ties by seat):
   * place, colour, team mark, name, score. `small`: the in-match scoreboard (short names).
   */
  function fillScores(node, view, names, mySeat, small) {
    node.textContent = '';
    if (view.rules.teams) {
      teamTotals(view, totals);
      const lead = totals[0] === totals[1] ? -1 : totals[0] > totals[1] ? 0 : 1;
      for (const t of [0, 1]) {
        node.append(h('div', { class: `sb-row sb-team${lead === t ? ' lead' : ''}` }, teamMark(t), h('span', { class: 'sb-name' }, t ? 'TEAM B' : 'TEAM A'), h('span', { class: 'sb-n' }, String(totals[t]))));
      }
    }
    const order = view.players.slice().sort((a, b) => b.score - a.score || a.seat - b.seat);
    let place = 0, prev = null;
    order.forEach((pl, k) => {
      if (prev === null || pl.score !== prev) place = k + 1;
      prev = pl.score;
      const row = h('div', { class: `sb-row${pl.seat === mySeat ? ' me' : ''}` },
        h('span', { class: 'sb-place' }, String(place)),
        h('span', { class: 'swatch' }),
        pl.team >= 0 ? teamMark(pl.team) : null,
        h('span', { class: 'sb-name' }, shortName(nameOf(names, pl.seat, mySeat), small ? 9 : 14)),
        h('span', { class: 'sb-n' }, String(pl.score)));
      row.style.setProperty('--c', SEAT_CSS[pl.seat]);
      node.append(row);
    });
  }

  /** Lights `n` of a row of marks. */
  const light = (marks, n) => { for (let k = 0; k < marks.length; k++) setClass(marks[k], 'on', k < n); };

  /** Restarts a CSS animation class on an element. */
  function pulse(node, name) {
    node.classList.remove(name);
    void node.offsetWidth; // restart the animation
    node.classList.add(name);
  }

  /** A tally of round wins: one line per seat (team-mates together), its colour, team mark and wins. */
  function fillTally(node, view, highlight) {
    node.textContent = '';
    for (const seat of seatOrder(view)) {
      const pl = view.players[seat];
      const marks = [];
      for (let k = 0; k < Math.max(view.rules.roundWins, pl.wins); k++) marks.push(h('b', { class: k < pl.wins ? 'on' : '' }));
      const line = h('div', { class: `t-row${highlight.includes(pl.seat) ? ' win' : ''}` },
        h('span', { class: 'swatch' }), pl.team >= 0 ? teamMark(pl.team) : null, h('span', { class: 'wins' }, marks), h('span', { class: 't-n' }, String(pl.wins)));
      line.style.setProperty('--c', SEAT_CSS[pl.seat]);
      node.append(line);
    }
  }

  // ---- Per-frame update ----------------------------------------------------------------------------
  const cache = { flying: -1, secs: -1, low: null, gauge: '', gOutcome: '', gLive: -1, gRing: null, fill: -1, status: '', count: '', round: '', match: '', rtt: -2, rttBand: '', online: null };

  /**
   * ui: { mySeat, followSeat, paused, helpOpen, demo, showRtt, input (from createInput),
   *       aim: { speed } | null (the aim drawn), outcome, clock, hurt,
   *       online (a room, not solo), owner (this player hosts it), names, namesKey, colorsKey,
   *       seatFree (a computer player's seat a watcher will take next round) }
   */
  function update(view, ui) {
    if (!view.ready) return;
    hudClock = ui.clock || 0;
    buildChips(view, ui.mySeat, ui.names, ui.namesKey, ui.colorsKey);
    updateBoard(view, ui);
    const lifeMode = modeOf(view.rules).lives;
    if (cache.online !== ui.online) {
      cache.online = ui.online;
      // A room's clock is everyone's: nobody can pause or restart it.
      setClass(el.restart, 'hidden', ui.online);
      setClass(el.pause, 'hidden', ui.online);
    }
    for (let i = 0; i < chips.length; i++) {
      const cv = chips[i], pl = view.players[i];
      if (!pl || !cv) continue;
      if (cv.l !== pl.lives) { cv.l = pl.lives; light(cv.lives, pl.lives); }
      if (cv.a !== pl.carried) { cv.a = pl.carried; light(cv.ammo, pl.carried); }
      // Each rock mark has its rock's shape (the first is thrown first).
      const hand = pl.hand;
      const hk = hand ? (hand.length > 0 ? hand[0] + 1 : 0) * 8 + (hand.length > 1 ? hand[1] + 1 : 0) : 0;
      if (cv.hk !== hk) {
        cv.hk = hk;
        for (let k = 0; k < cv.ammo.length; k++) cv.ammo[k].className = `${k < pl.carried ? 'on ' : ''}${hand && k < hand.length ? KIND_CLASS[hand[k]] || '' : ''}`;
        cv.a = -1;
      }
      if (cv.w !== pl.wins) { cv.w = pl.wins; light(cv.wins, pl.wins); }
      // The number a chip shows: lives in Last One Standing, the score in Respawn.
      const sc = lifeMode ? pl.lives : pl.score;
      if (cv.num && cv.sc !== sc) { cv.sc = sc; setText(cv.num, sc); }
      if (cv.alive !== pl.alive) { cv.alive = pl.alive; setClass(cv.chip, 'out', !pl.alive); }
      const watch = i === ui.followSeat && i !== ui.mySeat;
      if (cv.watch !== watch) { cv.watch = watch; setClass(cv.chip, 'watch', watch); }
      const named = i === nameSeat && hudClock < nameUntil;
      if (cv.bubble && cv.named !== named) { cv.named = named; setClass(cv.chip, 'show-name', named); }
    }
    let flying = 0;
    for (const r of view.rocks) if (r.mode === 'flying') flying++;
    if (cache.flying !== flying) { cache.flying = flying; setText(el.flyingN, flying); }
    // The clock: a round's in Last One Standing, the match's in Respawn ("SD" in sudden death).
    const remain = view.roundLeft;
    const secs = view.sudden ? -1 : Math.ceil(remain);
    if (cache.secs !== secs) {
      cache.secs = secs;
      const period = lifeMode ? view.rules.roundTime : view.rules.matchTime;
      setText(el.timerN, view.sudden ? 'SD' : fmtTime(remain));
      el.timerArc.style.strokeDashoffset = String(view.sudden ? 94.25 : 94.25 * (1 - remain / period));
      el.timer.title = view.sudden ? 'sudden death: the next point wins' : lifeMode ? 'round time' : 'match time';
    }
    const low = (remain < 20 || view.sudden) && view.phase === 'play';
    if (cache.low !== low) { cache.low = low; setClass(el.timer, 'low', low); }
    // Round trip readout.
    setClass(el.rtt, 'hidden', !ui.showRtt);
    if (ui.showRtt) {
      const t = view.rtt > 0 ? Math.round(view.rtt) : -1;
      if (cache.rtt !== t) {
        cache.rtt = t;
        setText(el.rttN, t >= 0 ? t : '--');
        const band = t < 0 ? '' : t < RTT_GOOD ? 'good' : t < RTT_FAIR ? 'fair' : 'poor';
        if (band !== cache.rttBand) { cache.rttBand = band; el.rtt.className = `chip stat ${band}`; }
      }
    }

    // Gauge.
    const input = ui.input;
    // (Compared as numbers and short names first, so nothing is built unless it changed.)
    let live = 0, outcome = '', ring = false, pct = 0, speed = -1;
    if (ui.aim) {
      live = 2;
      outcome = ui.outcome;
      const sp = ui.speeds || STD_SPEEDS;
      ring = ui.demo || input.ptr.id === null ? Math.abs(ui.aim.speed - sp.ring) < 0.01 : input.aim.detent;
      speed = Math.round(ui.aim.speed * 100);
      // Your own aim: the marker follows the finger's travel exactly.
      pct = input.aim.active ? 100 * Math.max(0, Math.min(1, (input.aim.len - 26) / input.power.usable)) : 100 * input.gaugeFrac(ui.aim.speed / sp.scale);
    } else if (input.aim.active) { live = 1; outcome = 'cancel'; }
    if (cache.gLive !== live || cache.gOutcome !== outcome || cache.gRing !== ring) {
      cache.gLive = live; cache.gOutcome = outcome; cache.gRing = ring;
      const shaking = el.gauge.classList.contains('empty');
      el.gauge.className = `panel${live ? ` live ${outcome}` : ''}${ring ? ' detent' : ''}${shaking ? ' empty' : ''}`;
      el.gMarker.style.background = live === 2 ? OUTCOME_CSS[outcome] : '';
    }
    if (cache.speed !== speed) { cache.speed = speed; setText(el.gSpeed, speed < 0 ? '--' : (speed / 100).toFixed(2)); }
    const fill = Math.round(pct * 10);
    if (cache.fill !== fill) {
      cache.fill = fill;
      const fillStr = `${(fill / 10).toFixed(1)}%`;
      el.gFill.style.height = fillStr;
      el.gMarker.style.bottom = `calc(${fillStr} - 1px)`;
    }

    // Slingshot line on screen.
    if (input.aim.active && input.ptr.id !== null) {
      setClass(el.drag, 'hidden', false);
      const p = input.ptr;
      el.dragLine.setAttribute('x1', p.x0); el.dragLine.setAttribute('y1', p.y0);
      el.dragLine.setAttribute('x2', p.x); el.dragLine.setAttribute('y2', p.y);
      el.dragOrigin.setAttribute('cx', p.x0); el.dragOrigin.setAttribute('cy', p.y0);
      el.dragTip.setAttribute('cx', p.x); el.dragTip.setAttribute('cy', p.y);
      el.dragOrigin.setAttribute('r', input.aim.valid ? 7 : 26);
    } else setClass(el.drag, 'hidden', true);

    // Status chip.
    const me = view.players[ui.mySeat];
    let status = '';
    // Help and settings cover the middle of the screen: no label peeks out from behind them.
    if (ui.helpOpen || ui.settingsOpen) status = '';
    else if (ui.paused) status = 'PAUSED';
    else if (ui.demo) status = view.sudden ? 'DEMO · SUDDEN DEATH' : 'DEMO';
    else if (ui.mySeat < 0) status = ui.online && ui.seatFree ? (lifeMode ? 'WATCHING · YOU PLAY NEXT ROUND' : 'WATCHING · YOU PLAY IN A MOMENT') : 'WATCHING';
    else if (me && !me.alive && me.respawnT > 0 && view.phase === 'play') status = BACK_IN[Math.min(BACK_IN.length - 1, Math.max(1, Math.ceil(me.respawnT)))];
    else if (me && !me.alive && view.phase === 'play') status = 'OUT · WATCHING';
    else if (view.sudden && view.phase === 'play') status = 'SUDDEN DEATH · NEXT POINT WINS';
    if (cache.status !== status) {
      cache.status = status;
      setText(el.status, status);
      setClass(el.status, 'hidden', !status);
    }

    // Countdown, then GO for a moment.
    // A new host's hold (0.0.08) counts down the same way, under NEW HOST.
    let count = '';
    const held = view.hold > 0;
    if (held) count = String(Math.max(1, Math.ceil(view.hold)));
    else if (view.phase === 'countdown') count = String(Math.max(1, Math.ceil(view.phaseLeft)));
    else if (view.phase === 'play' && (view.time - view.playStartTick * C.DT < 0.6 || (view.resumeT >= 0 && view.time - view.resumeT < 0.6))) count = 'GO';
    const countKey = held ? `h${count}` : count;
    if (cache.count !== countKey) {
      cache.count = countKey;
      setClass(el.count, 'hidden', !count);
      setText(el.countN, count);
      setText(el.countLabel, held ? 'NEW HOST' : lifeMode ? `ROUND ${view.round}` : view.rules.teams ? 'RESPAWN · TEAMS' : 'RESPAWN');
    }

    // Round end panel.
    const roundKey = view.phase === 'roundEnd' ? `${view.round}` : '';
    if (cache.round !== roundKey) {
      cache.round = roundKey;
      setClass(el.roundPanel, 'hidden', !roundKey);
      if (roundKey) {
        const won = view.winners.includes(ui.mySeat);
        el.roundTitle.className = 'end-title';
        if (ui.mySeat >= 0) {
          setText(el.roundTitle, won ? (view.winners.length > 1 ? 'TIE' : 'WIN') : 'LOST');
          el.roundTitle.classList.add(won ? 'win' : 'lose');
        } else setText(el.roundTitle, `ROUND ${view.round}`);
        setText(el.roundSub, `ROUND ${view.round}${view.endReason === 'time' ? '  ·  TIME' : ''}`);
        fillTally(el.roundTally, view, view.winners);
      }
    }

    // Match end panel.
    const matchKey = view.phase === 'matchEnd' ? `${view.round}/${view.matchWinners.join()}` : '';
    if (cache.match !== matchKey) {
      cache.match = matchKey;
      setClass(el.matchPanel, 'hidden', !matchKey);
      if (matchKey) {
        const won = view.matchWinners.includes(ui.mySeat);
        el.matchTitle.className = 'end-title';
        if (ui.mySeat >= 0) {
          setText(el.matchTitle, won ? 'MATCH WON' : 'MATCH LOST');
          el.matchTitle.classList.add(won ? 'win' : 'lose');
          const pl = view.players[ui.mySeat];
          setText(el.matchSub, lifeMode ? `${ordinal(pl.place || 1)} in round ${view.round}  ·  ${pl.hits} HITS`
            : `${ordinal(pl.place || 1)}  ·  ${pl.score} POINTS  ·  ${pl.hits} HITS`);
        } else {
          setText(el.matchTitle, 'MATCH');
          setText(el.matchSub, lifeMode ? `${view.round} ROUNDS` : view.endReason === 'target' ? 'SCORE REACHED' : view.endReason === 'sudden' ? 'SUDDEN DEATH' : 'TIME');
        }
        if (lifeMode) { el.matchTally.className = 'tally'; fillTally(el.matchTally, view, view.matchWinners); } else { el.matchTally.className = 'tally scores'; fillScores(el.matchTally, view, ui.names, ui.mySeat, false); }
        setClass(el.again, 'hidden', !!ui.demo || !on.canAgain());
        // In a room: the host may take everyone back now; it happens by itself a moment later.
        setClass(el.lobbyBtn, 'hidden', !ui.online || !ui.owner);
        setClass(el.matchNote, 'hidden', !ui.online || ui.owner);
      }
    }

    // The moves' buttons: Jump fills while charging and dims when it cannot start; Catch shows its
    // lockout as a sweep and dims while rooted.
    if (ui.moves) {
      const mv = ui.moves;
      const charge = mv.charge >= 0 ? Math.round(mv.charge * 100) : -1;
      if (cache.jCharge !== charge) { cache.jCharge = charge; el.jumpFill.style.height = charge >= 0 ? `${charge}%` : '0%'; setClass(el.jumpBtn, 'charging', charge >= 0); }
      if (cache.jCan !== mv.canJump) { cache.jCan = mv.canJump; setClass(el.jumpBtn, 'off', !mv.canJump); }
      const lock = mv.lockTotal > 0 ? Math.round(100 * mv.lockLeft / mv.lockTotal) : 0;
      if (cache.cLock !== lock) { cache.cLock = lock; el.catchSweep.style.setProperty('--lock', `${lock}%`); setClass(el.catchBtn, 'locked', lock > 0); }
      if (cache.cOpen !== mv.catchOpen) { cache.cOpen = mv.catchOpen; setClass(el.catchBtn, 'open', mv.catchOpen); }
      const offC = mv.rooted || !mv.canAct;
      if (cache.cOff !== offC) { cache.cOff = offC; setClass(el.catchBtn, 'off', offC); }
      if (cache.res !== mv.result) { cache.res = mv.result; setClass(el.catchBtn, 'caught', mv.result === 'caught'); setClass(el.catchBtn, 'missed', mv.result === 'miss'); }
    }
    setClass(el.helpPanel, 'hidden', !ui.helpOpen);
    setClass(el.pauseIco, 'hidden', ui.paused);
    setClass(el.playIco, 'hidden', !ui.paused);
    setClass(el.hud, 'hurt', ui.hurt);
    setClass(el.hud, 'spectating', ui.mySeat < 0 || (me && !me.alive));
  }

  /** Places the gauge's zones and labels from the orbital speeds (call on resize). */
  function layoutGauge(gaugeFrac, sp = STD_SPEEDS) {
    measureTop();
    const pct = (v) => 100 * gaugeFrac(v / sp.scale);
    const pLand = pct(sp.landLimit), pLost = pct(sp.lost);
    el.zDrop.style.cssText = `bottom:0;height:${pLand}%`;
    el.zOrbit.style.cssText = `bottom:${pLand}%;height:${pLost - pLand}%`;
    el.zEsc.style.cssText = `bottom:${pLost}%;height:${100 - pLost}%`;
    setStyle(el.gCirc, 'bottom', `${pct(sp.ring)}%`);
    setStyle(el.lDrop, 'bottom', `${pLand / 2}%`);
    setStyle(el.lOrbit, 'bottom', `${(pLand + pLost) / 2}%`);
    setStyle(el.lEsc, 'bottom', `${(pLost + 100) / 2}%`);
    // A rock that cannot escape (a heavy one) has no escape zone: no label for it either.
    setClass(el.lEsc, 'hidden', pLost > 99);
  }

  let ctlKey = '';
  /** The control scheme ('stick' | 'tap') and the joystick's side ('right' | 'left'): the layout follows. */
  function setControls(scheme, side) {
    const k = `${scheme}/${side}`;
    if (k === ctlKey) return;
    ctlKey = k;
    el.hud.className = `ctl-${scheme === 'stick' ? 'stick' : 'tap'} side-${side === 'left' ? 'left' : 'right'}`;
    el.helpPanel.className = `panel modal${el.helpPanel.classList.contains('hidden') ? ' hidden' : ''} help-${scheme === 'stick' ? 'stick' : 'tap'}`;
  }

  return {
    update,
    layoutGauge,
    setControls,
    jumpBtn: el.jumpBtn,
    catchBtn: el.catchBtn,
    stick: el.stick,
    stickKnob: el.stickKnob,
    /** A catch was pressed: the button flashes. */
    flashCatch() { pulse(el.catchBtn, 'flash'); },
    radarCanvas: el.radarCanvas,
    turnLeft: el.left,
    turnRight: el.right,
    chatSlot: el.chatSlot,
    setMenu,
    menuOpen: () => menuOpen,
    /** Shows the sound's state on the mute button. */
    setMuted(muted) {
      setClass(el.soundIco, 'hidden', !!muted);
      setClass(el.mutedIco, 'hidden', !muted);
      setClass(el.mute, 'is-muted', !!muted);
      el.mute.setAttribute('aria-pressed', String(!!muted));
      el.mute.setAttribute('aria-label', muted ? 'sound off: tap to turn it on' : 'sound on: tap to mute');
    },
    /** Forgets the chips, so the next update builds them afresh (a new room or match). */
    resetChips() { chipKey = null; },
    /** A player was hit: their chip flashes. */
    flashHit(seat) { if (chips[seat]) pulse(chips[seat].chip, 'flash'); },
    /** No rock to throw: your rock marks blink and the gauge shakes. */
    flashNoRock(seat) {
      if (chips[seat]) pulse(chips[seat].chip, 'noammo');
      pulse(el.gauge, 'empty');
    },
  };
}
