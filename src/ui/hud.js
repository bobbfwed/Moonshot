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
// Feel and feedback (0.0.09): the hit feed near the scoreboard (thrower's colour mark, a picture of
// how, the victim's mark; newest on top, at most four lines, each fading after 5 s), a red flash at
// the screen's edge when you are hit, a mark at the centre when your rock hits someone, "+1" or
// "+2" (a ring shot) rising from the thrower's chip in Respawn, an eye on the chip of the player you
// watch while out, the moves' controls dimmed while out, and the awards under the end panel's table.
// 0.0.11: a key cap in the corner of every button that has a key (shown only with a keyboard: body.kbd),
// the view-turn buttons drawn as the planet under a curved arrow, every key in one table in help, the
// skip to the end of a round beside the status label (the host's button; a guest's mark), "watch the
// next player" there while watching, and the layer for the names over other players (src/ui/names.js).
// ui.skip: 'host' | 'guest' | '' (whether the skip shows, and as what); ui.skipAgo: s since the last skip ended.
import { h, setText, setClass, setStyle } from './dom.js';
import { SEAT_CSS, OUTCOME_CSS } from '../render/render.js';
import { C, LAND_LIMIT_SPEED, LOST_SPEED, CIRCULAR_SPEED, modeOf } from '../sim/index.js';
import { versionText } from '../version.js';
import { SETTINGS_ICONS } from './settings.js';
import { pickAwards } from './awards.js';

const ICONS = {
  flying: '<svg viewBox="0 0 24 24" class="ico"><ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-20 12 12)"></ellipse><circle cx="12" cy="12" r="3.2" class="fill"></circle></svg>',
  timer: '<svg viewBox="0 0 36 36" class="ring"><circle cx="18" cy="18" r="15" class="track"></circle><circle cx="18" cy="18" r="15" class="arc"></circle></svg>',
  restart: '<svg viewBox="0 0 24 24" class="ico"><path d="M19 12a7 7 0 1 1-2.05-4.95"></path><path d="M19 4.5v4h-4" class="join"></path></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico ico-pause"><path d="M9 6v12M15 6v12"></path></svg><svg viewBox="0 0 24 24" class="ico ico-play hidden"><path d="M8 5.5l11 6.5-11 6.5z" class="join"></path></svg>',
  // 0.0.11: turning the view is the planet with a curved arrow over it (the restart's round arrow is
  // a different picture), the arrow's head on the side the view turns to.
  left: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="15.5" r="4.4"></circle><path d="M9.6 14.2h4.8" class="thin"></path><path d="M19.6 11A8.6 8.6 0 0 0 4.4 11"></path><path d="M3.4 7.4l1 3.6 3.6-1.1" class="join"></path></svg>',
  right: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="15.5" r="4.4"></circle><path d="M9.6 14.2h4.8" class="thin"></path><path d="M4.4 11A8.6 8.6 0 0 1 19.6 11"></path><path d="M20.6 7.4l-1 3.6-3.6-1.1" class="join"></path></svg>',
  // 0.0.11: the skip to the end of a round (fast forward to a bar), and "watch the next player".
  skip: '<svg viewBox="0 0 24 24" class="ico"><path d="M3.5 6.5l7 5.5-7 5.5zM11 6.5l7 5.5-7 5.5z" class="fill"></path><path d="M20.2 6.5v11"></path></svg>',
  watchNext: '<svg viewBox="0 0 24 24" class="ico"><path d="M1.5 12C3.8 8.2 6.6 6.6 10 6.6S16.2 8.2 18.5 12C16.2 15.8 13.4 17.4 10 17.4S3.8 15.8 1.5 12z" class="join"></path><circle cx="10" cy="12" r="2.4" class="fill"></circle><path d="M19.6 8.6l3 3.4-3 3.4" class="join"></path></svg>',
  rotate: '<svg viewBox="0 0 48 48" class="ico big"><rect x="15" y="6" width="18" height="30" rx="3"></rect><path d="M8 40a18 18 0 0 0 26 2"></path><path d="M30 38l4 4-5 2" class="join"></path></svg>',
  menu: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 7h14M5 12h14M5 17h14"></path></svg>',
  drag: '<svg id="drag" class="hidden" aria-hidden="true"><line id="drag-line" x1="0" y1="0" x2="0" y2="0"></line><circle id="drag-origin" cx="0" cy="0" r="7"></circle><circle id="drag-tip" cx="0" cy="0" r="4"></circle></svg>',
  jump: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 19c2-9 12-9 14 0"></path><path d="M12 13V4M8.5 7.5L12 4l3.5 3.5" class="join"></path></svg>',
  catch: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="7.5"></circle><circle cx="12" cy="12" r="2.6" class="fill"></circle><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"></path></svg>',
  // 0.0.09: the eye on the chip of the player you watch, and the mark at the centre when your rock hits.
  eye: '<svg viewBox="0 0 16 16" class="ico eye"><path d="M1.5 8C3.5 4.6 5.6 3.3 8 3.3S12.5 4.6 14.5 8C12.5 11.4 10.4 12.7 8 12.7S3.5 11.4 1.5 8z" class="join"></path><circle cx="8" cy="8" r="2.2" class="fill"></circle></svg>',
  hitmark: '<svg viewBox="0 0 40 40" class="hm"><path d="M9 9l7 7M31 9l-7 7M9 31l7-7M31 31l-7-7"></path></svg>',
};

/**
 * The hit feed's and the awards' little pictures (0.0.09), 16 units square: how a hit was made (the
 * rock kinds as on the chips' rock marks: plain a diamond, heavy an amber square, a splitter a teal
 * triangle and its parts three small ones, a mine a disc with a red light; a meteor; lava), and the
 * awards' (best aim, longest shot). A ring shot is the rock's picture inside a circle.
 */
const PICS = {
  plain: '<path d="M8 3.2l4.6 4.8L8 12.8 3.4 8z" class="i-plain"></path>',
  heavy: '<rect x="4" y="4" width="8" height="8" rx="1" class="i-heavy"></rect>',
  split: '<path d="M8 3.5l5 8.5H3z" class="i-split"></path>',
  part: '<path d="M5 3.5l2.6 4.3H2.4zM11 3.5l2.6 4.3H8.4zM8 8.7l2.6 4.3H5.4z" class="i-split"></path>',
  mine: '<circle cx="8" cy="8" r="4.6" class="i-mine"></circle><circle cx="8" cy="8" r="1.6" class="i-mine-l"></circle>',
  meteor: '<path d="M7.6 7.6L2.8 2.8M9.6 6.4L6.6 2.4M6.4 9.6L2.4 6.6" class="i-trail"></path><circle cx="10.2" cy="10.2" r="3.4" class="i-meteor"></circle>',
  lava: '<path d="M2 13c1.6-2.6 2.6-.6 3.8-3.2C7 7 7.6 3.2 9.4 6.4c.9 1.6 2.6.8 2.9 3.2.3 1.6 1.2 2.2 1.7 3.4z" class="i-lava"></path>',
  aim: '<circle cx="8" cy="8" r="4.8" class="i-line"></circle><circle cx="8" cy="8" r="1.3" class="i-dot"></circle><path d="M8 1v3M8 12v3M1 8h3M12 8h3" class="i-line"></path>',
  long: '<path d="M1.8 13.2Q8 -1.6 14.2 13.2" class="i-line"></path><path d="M14.2 13.2l-3-0.9M14.2 13.2l.4-3.1" class="i-line"></path>',
  catch: '<path d="M2.2 7.6a5.8 5.8 0 0 0 11.6 0" class="i-line"></path><path d="M8 1.6l2.6 2.8L8 7.2 5.4 4.4z" class="i-plain"></path>',
};
/** A picture as markup; `ring`: inside a circle (a ring shot). */
const pic = (name, ring = false) => `<svg viewBox="0 0 16 16" class="fico">${ring
  ? `<circle cx="8" cy="8" r="7" class="i-ring"></circle><g transform="translate(8 8) scale(0.62) translate(-8 -8)">${PICS[name]}</g>`
  : PICS[name]}</svg>`;
/** The hit feed's tuning: lines shown at most, how long each stays, and its fade at the end (s). */
const FEED = Object.freeze({ MAX: 4, LIFE: 5, FADE: 0.8 });

/** How a hit was made, as a picture's name (src/sim/rocks.js kinds: 0 plain, 1 heavy, 2 splitter, 3 mine). */
export function hitHow(ev) {
  if (ev.cause === 'lava') return 'lava';
  if (ev.cause === 'mine') return 'mine';
  if (ev.meteor) return 'meteor';
  if (ev.kind === 1) return 'heavy';
  if (ev.kind === 2) return ev.frag ? 'part' : 'split';
  if (ev.kind === 3) return 'mine';
  return 'plain';
}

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
/** s the "skipped to the end" mark shows after a skip (0.0.11). */
const SKIP_MARK_S = 2.5;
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
 * and (0.0.07) swap() (the rocks in hand), with the moves' elements jumpBtn, catchBtn, stick, stickKnob;
 * (0.0.11) skip() (the host skips to the end of a round only computer players are left in) and
 * watchNext() (while watching: the next player still in).
 * Returns { update(view, ui), layoutGauge(gaugeFrac), flashHit(seat), flashNoRock(seat), flashCatch(),
 *   radarCanvas, turnLeft, turnRight, chatSlot, setMenu(open), menuOpen(), setMuted(on), setControls(scheme, side) }.
 */
export function createHud(root, on) {
  const el = {};
  // A button's key cap (0.0.11): the key that does the same, in the button's corner; shown only on a
  // device with a keyboard (style.css: body.kbd). The text is this file's own (never a player's).
  const kc = (key) => (key ? `<span class="kc" aria-hidden="true">${key}</span>` : '');
  const btn = (id, title, icon, fn, key = '') => h('button', { class: 'btn', id, title, 'aria-label': title, html: icon + kc(key), onclick: fn });

  el.dragLayer = h('div', { class: 'drag-layer', html: ICONS.drag });
  el.players = h('div', { id: 'players' });
  el.rtt = h('div', { class: 'chip stat hidden', id: 'rtt', title: 'round trip to the host' }, el.rttN = h('span', null, '--'), h('small', null, 'ms'));
  el.flying = h('div', { class: 'chip stat', id: 'flying', title: 'rocks in flight', html: ICONS.flying });
  el.flying.append(el.flyingN = h('span', null, '0'));
  el.timer = h('div', { class: 'chip stat', id: 'timer', title: 'round time', html: ICONS.timer });
  el.timer.append(el.timerN = h('span', { id: 'timer-n' }, '3:00'));
  el.timerArc = el.timer.querySelector('.arc');
  el.pause = btn('btn-pause', 'pause (P)', ICONS.pause, () => on.pause(), 'P');
  el.restart = btn('btn-restart', 'restart (R)', ICONS.restart, () => on.restart(), 'R');
  el.help = h('button', { class: 'btn', id: 'btn-help', title: 'help (H)', 'aria-label': 'help', onclick: () => on.help(), html: `<span class="q">?</span>${kc('H')}` });
  el.chatSlot = h('span', { class: 'chat-slot' });
  el.menuBtn = btn('btn-menu', 'menu', ICONS.menu, () => setMenu(!menuOpen));
  // Mute: its own sound would be muted by the tap that turns it off, so it plays none of the clicks.
  el.mute = btn('btn-mute', 'mute (M)', SETTINGS_ICONS.sound + SETTINGS_ICONS.muted, () => on.mute(), 'M');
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
  // The first-game coach's ghost fill (src/ui/coach.js), shown only while it shows the throw.
  el.gGhost = h('div', { class: 'g-ghost' });
  el.lEsc = h('span', { class: 'z-esc' }, 'ESCAPE'); el.lOrbit = h('span', { class: 'z-orbit' }, 'ORBIT'); el.lDrop = h('span', { class: 'z-drop' }, 'DROP');
  el.gauge = h('div', { id: 'gauge', class: 'panel' },
    h('div', { class: 'g-head' }, 'PWR'),
    h('div', { class: 'g-body' },
      h('div', { class: 'g-labels' }, el.lEsc, el.lOrbit, el.lDrop),
      h('div', { class: 'g-bar' }, el.zDrop, el.zOrbit, el.zEsc, el.gCirc, el.gGhost, el.gFill, el.gMarker)),
    h('div', { class: 'g-num' }, el.gSpeed = h('span', null, '--'), h('small', null, 'u/s')));

  el.left = btn('btn-left', 'turn the view left (Z or ,)', ICONS.left, null, 'Z');
  el.right = btn('btn-right', 'turn the view right (X or .)', ICONS.right, null, 'X');
  // Held to turn, many times a minute: no click sound each time.
  el.left.dataset.sound = 'none';
  el.right.dataset.sound = 'none';
  const turn = h('div', { id: 'turn' }, el.left, el.right);
  // The moves: Jump (hold) and Catch (a press), each with its own finger (src/ui/input.js), so they
  // make their own sounds, not the button click.
  el.jumpFill = h('span', { class: 'act-fill' });
  el.jumpBtn = h('button', { class: 'btn act touch-own', id: 'btn-jump', title: 'jump: hold to charge (Space)', 'aria-label': 'jump: hold to charge, let go to jump', 'data-sound': 'none', html: ICONS.jump + kc('SPACE') });
  el.jumpBtn.prepend(el.jumpFill);
  el.catchSweep = h('span', { class: 'act-sweep' });
  el.catchBtn = h('button', { class: 'btn act touch-own', id: 'btn-catch', title: 'catch (E)', 'aria-label': 'catch an incoming rock', 'data-sound': 'none', html: ICONS.catch + kc('E') });
  el.catchBtn.prepend(el.catchSweep);
  el.pad = h('div', { id: 'pad' }, el.catchBtn, el.jumpBtn);
  // The joystick (the joystick scheme only): a base and a knob that follows the thumb.
  el.stickKnob = h('div', { class: 'stick-knob' });
  el.stick = h('div', { id: 'stick', class: 'touch-own', role: 'application', 'aria-label': 'walk: push the stick the way to go' }, h('div', { class: 'stick-ring' }), h('div', { class: 'stick-ghost' }), el.stickKnob);

  // The hit feed (0.0.09): FEED.MAX lines made once, each [thrower's mark] [how] [victim's mark].
  el.feed = h('div', { id: 'feed', 'aria-hidden': 'true' });
  const feedMark = () => {
    const tm = h('b', { class: 'tm a' });
    const node = h('span', { class: 'fm' }, h('i'), tm);
    return { node, tm };
  };
  const feedLines = [];
  for (let i = 0; i < FEED.MAX; i++) {
    const a = feedMark(), b = feedMark(), how = h('span', { class: 'fd-how' });
    const line = h('div', { class: 'fd hidden' }, a.node, how, b.node);
    el.feed.append(line);
    feedLines.push({ line, a, b, how, op: -1 });
  }
  /** The feed's entries, newest first: { by, seat, how, ring, t0 } (the last FEED.MAX hits). */
  const feedData = [];
  // A red flash at the screen's edge when you are hit; the mark at the centre when your rock hits.
  el.edge = h('div', { id: 'edge' });
  el.hitMark = h('div', { id: 'hitmark', html: ICONS.hitmark });

  // The status label, and beside it (0.0.11): "watch the next player" while you watch, and once only
  // computer players are left in a Last One Standing round the skip to its end (the host's button;
  // a guest sees a small mark that the host can skip).
  el.statusIco = h('span', { class: 'st-ico hidden', html: ICONS.skip });
  el.statusText = h('span', { class: 'st-text' });
  el.status = h('div', { id: 'status', class: 'chip hidden' }, el.statusIco, el.statusText);
  el.watchNext = btn('btn-watch', 'watch the next player (V)', ICONS.watchNext, () => on.watchNext && on.watchNext(), 'V');
  el.skipBtn = h('button', { class: 'btn', id: 'btn-skip', title: 'skip to the end of the round (Enter)', 'aria-label': 'skip to the end of the round',
    html: `${ICONS.skip}<span class="sk-t">SKIP</span>${kc('ENTER')}`, onclick: () => on.skip && on.skip() });
  el.skipNote = h('span', { class: 'chip skip-note', id: 'skip-note', title: 'only computer players are left: the host can skip to the end of the round', 'aria-label': 'the host can skip to the end of the round', html: ICONS.skip });
  el.statusRow = h('div', { id: 'status-row' }, el.status, el.watchNext, el.skipBtn, el.skipNote);
  for (const e of [el.watchNext, el.skipBtn, el.skipNote]) e.classList.add('hidden');
  // Respawn's scoreboard: team totals (team play), then everyone by score, yours marked.
  el.board = h('div', { id: 'board', class: 'panel hidden', 'aria-label': 'scores' });
  el.countLabel = h('div', { class: 'count-label' });
  el.countN = h('div', { class: 'count-n' });
  el.count = h('div', { id: 'count', class: 'hidden' }, el.countLabel, el.countN);

  const row = (key, text, cls = '') => h('div', { class: `row${cls ? ` ${cls}` : ''}` }, typeof key === 'string' ? h('span', { class: 'key' }, key) : key, h('span', null, text));
  const iconKey = (icon) => h('span', { class: 'key key-ico', html: icon });
  const kindMarks = h('span', { class: 'key key-kinds' }, h('i', { class: 'k-heavy' }), h('i', { class: 'k-split' }), h('i', { class: 'k-mine' }));
  // Every key in one compact table (0.0.11), beside how to play by touch and mouse.
  const keyRow = (keys, text) => [h('span', { class: 'kk' }, ...keys.map((k) => h('b', null, k))), h('span', { class: 'kt' }, text)];
  el.keyTable = h('div', { class: 'key-table', 'aria-label': 'keys' },
    h('div', { class: 'kh' }, 'KEYS'),
    ...keyRow(['W', 'A', 'S', 'D'], 'walk (or the arrows)'),
    ...keyRow(['SPACE'], 'hold, let go: jump'),
    ...keyRow(['E', 'F'], 'catch'),
    ...keyRow(['Q'], 'swap the rocks in hand'),
    ...keyRow(['Z', ','], 'turn the view left'),
    ...keyRow(['X', '.'], 'turn the view right'),
    ...keyRow(['ESC'], 'cancel a throw'),
    ...keyRow(['V'], 'when out: watch the next (Shift: back)'),
    ...keyRow(['ENTER'], 'chat · host: skip (only CPUs left)'),
    ...keyRow(['P', 'R'], 'pause, restart (solo)'),
    ...keyRow(['H', '?'], 'help'),
    ...keyRow(['M'], 'sound on / off'));
  el.helpPanel = h('div', { id: 'help', class: 'panel modal hidden' },
    h('div', { class: 'help-cols' },
      h('div', { class: 'help-how' },
        row('STICK', 'push: walk that way', 'only-stick'),
        row('TAP', 'walk there', 'only-tap'),
        row('DRAG', 'pull back, release: throw'),
        row('LEN', 'drag length = power'),
        row(iconKey(ICONS.jump), 'hold, let go: jump'),
        row(iconKey(ICONS.catch), 'as it arrives: catch'),
        row(kindMarks, 'heavy · splitter · mine'),
        row(iconKey(ICONS.left), 'turn the view'),
        row('CHIP', 'when out: watch another player')),
      el.keyTable),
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
  // The awards (0.0.09): at most three, each a picture, a colour mark and one number (src/ui/awards.js).
  el.awards = h('div', { class: 'awards hidden', 'aria-label': 'awards' });
  el.matchPanel = h('div', { id: 'match-end', class: 'panel modal hidden' }, el.matchTitle, el.matchSub, el.matchTally, el.awards,
    h('div', { class: 'end-buttons' }, el.again, el.lobbyBtn), el.matchNote);

  // The names over other players (0.0.11, src/ui/names.js) live in their own layer, under everything else.
  el.names = h('div', { id: 'names', 'aria-hidden': 'true' });
  el.hud = h('div', { id: 'hud', class: 'ctl-tap side-right' }, el.names, el.edge, topbar, el.board, el.feed, radar, el.gauge, el.stick, el.pad, turn, el.statusRow, el.count, el.hitMark, el.helpPanel, el.roundPanel, el.matchPanel, el.menuPanel);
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
      let pop = null;
      // The name sits beside the marks on a wide screen and above them on a small one (style.css).
      // Your own rock marks swap the two rocks in hand when tapped (not the chip's own tap).
      const ammoBox = ammo.length ? h('div', { class: `ammo${i === mySeat ? ' swap' : ''}`, title: i === mySeat ? 'swap the rocks in hand (Q)' : null,
        onclick: i === mySeat ? (e) => { e.stopPropagation(); if (on.swap) on.swap(); } : null }, ammo, i === mySeat ? h('span', { class: 'kc kc-swap', 'aria-hidden': 'true' }, 'Q') : null) : null;
      const chip = h('div', { class: `chip pchip${compact ? ' compact' : ''}${i === mySeat ? ' me' : ''}${name ? ' named' : ''}`, onclick: () => { on.chip(i); showName(i); }, title: nameOf(names, i, mySeat) },
        pl.team >= 0 ? teamMark(pl.team) : null,
        name ? h('span', { class: 'pname' }, shortName(name, maxName)) : null,
        h('div', { class: 'prow' },
          num,
          lives.length ? h('div', { class: 'pips' }, lives) : null,
          ammoBox,
          wins.length ? h('div', { class: 'wins', title: 'rounds won' }, wins) : null),
        !compact && i === mySeat && !name ? h('span', { class: 'tag' }, 'YOU') : null,
        bubble,
        // The eye while you watch this player (0.0.09), and the points a hit just gave him (Respawn).
        h('span', { class: 'peye', html: ICONS.eye }),
        pop = h('span', { class: 'ppop' }));
      chip.style.setProperty('--c', SEAT_CSS[i]);
      if (view.rules.teams && lastTeam !== null && pl.team !== lastTeam) el.players.append(h('span', { class: 'team-gap' }));
      lastTeam = pl.team;
      el.players.append(chip);
      chips[i] = { chip, num, lives, ammo, wins, bubble, pop, l: -1, a: -1, w: -1, sc: null, alive: null, watch: null, named: false, hk: -1 };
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
    // The hit feed sits beside the scoreboard when there is one, else where it would be (style.css).
    setClass(el.hud, 'has-board', show);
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

  // ---- The hit feed and the awards (0.0.09) ---------------------------------------------------------
  /** A feed line's colour mark for seat s (with his team mark, as on the chips); none for -1. */
  function setMark(m, view, s) {
    const pl = s >= 0 ? view.players[s] : null;
    m.node.style.visibility = pl ? '' : 'hidden';
    if (!pl) return;
    m.node.style.setProperty('--c', SEAT_CSS[s]);
    m.tm.className = pl.team === 1 ? 'tm b' : pl.team === 0 ? 'tm a' : 'tm hidden';
  }

  /** Rewrites the feed's lines from its entries (on a hit only: rare). */
  function drawFeed(view) {
    for (let i = 0; i < FEED.MAX; i++) {
      const L = feedLines[i], d = feedData[i];
      if (!d) { setClass(L.line, 'hidden', true); continue; }
      setMark(L.a, view, d.by);
      setMark(L.b, view, d.seat);
      L.how.innerHTML = pic(d.how, d.ring);
      setClass(L.line, 'fd-ring', d.ring);
      setClass(L.line, 'self', d.by === d.seat);
      setClass(L.line, 'hidden', false);
      L.op = -1;
    }
  }

  /** A hit for the feed: the thrower (none for a meteor or lava), how, the victim; newest on top. */
  function feedHit(ev, view) {
    const by = ev.by >= 0 && !ev.meteor && ev.cause !== 'lava' ? ev.by : -1;
    feedData.unshift({ by, seat: ev.seat, how: hitHow(ev), ring: !!ev.ring, t0: hudClock });
    if (feedData.length > FEED.MAX) feedData.length = FEED.MAX;
    drawFeed(view);
  }

  /** Each frame: the feed's lines fade out at the end of their FEED.LIFE (the oldest go first). */
  function ageFeed() {
    for (let i = 0; i < feedData.length; i++) {
      const age = hudClock - feedData[i].t0;
      if (age >= FEED.LIFE) {
        for (let k = i; k < feedData.length; k++) setClass(feedLines[k].line, 'hidden', true);
        feedData.length = i;
        return;
      }
      const L = feedLines[i];
      const op = age > FEED.LIFE - FEED.FADE ? Math.max(0, Math.round(10 * (FEED.LIFE - age) / FEED.FADE)) : 10;
      if (L.op !== op) { L.op = op; L.line.style.opacity = op === 10 ? '' : String(op / 10); }
    }
  }

  /** Each award's picture (a ring shot's is the rock in a circle). */
  const AWARD_PIC = { ring: ['plain', true], aim: ['aim', false], catch: ['catch', false], long: ['long', false] };
  const AWARD_TIP = { ring: 'ring shots', aim: 'best aim (hits per throw)', catch: 'most catches', long: 'longest shot (s)' };
  /** The awards under the end panel's table: a picture, the player's colour (and team) mark, one number. */
  function fillAwards(view) {
    const list = pickAwards(view.stats);
    el.awards.textContent = '';
    setClass(el.awards, 'hidden', !list.length);
    for (const a of list) {
      const pl = view.players[a.seat];
      const [name, ring] = AWARD_PIC[a.kind];
      const item = h('div', { class: `aw aw-${a.kind}`, title: AWARD_TIP[a.kind], 'data-seat': String(a.seat) },
        h('span', { class: 'aw-pic', html: pic(name, ring) }),
        h('span', { class: 'swatch' }),
        pl && pl.team >= 0 ? teamMark(pl.team) : null,
        h('span', { class: 'aw-n' }, a.text));
      item.style.setProperty('--c', SEAT_CSS[a.seat]);
      el.awards.append(item);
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
    ageFeed();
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
    // The skip (0.0.11): under way, then "skipped" for a moment on every page.
    const skipMark = view.skipping ? 'SKIPPING TO THE END' : ui.skipAgo >= 0 && ui.skipAgo < SKIP_MARK_S ? 'SKIPPED TO THE END' : '';
    // Help and settings cover the middle of the screen: no label peeks out from behind them.
    if (ui.helpOpen || ui.settingsOpen) status = '';
    else if (skipMark) status = skipMark;
    else if (ui.paused) status = 'PAUSED';
    else if (ui.demo) status = view.sudden ? 'DEMO · SUDDEN DEATH' : 'DEMO';
    else if (ui.mySeat < 0) status = ui.online && ui.seatFree ? (lifeMode ? 'WATCHING · YOU PLAY NEXT ROUND' : 'WATCHING · YOU PLAY IN A MOMENT') : 'WATCHING';
    else if (me && !me.alive && me.respawnT > 0 && view.phase === 'play') status = BACK_IN[Math.min(BACK_IN.length - 1, Math.max(1, Math.ceil(me.respawnT)))];
    else if (me && !me.alive && view.phase === 'play') status = 'OUT · WATCHING';
    else if (view.sudden && view.phase === 'play') status = 'SUDDEN DEATH · NEXT POINT WINS';
    if (cache.status !== status) {
      cache.status = status;
      setText(el.statusText, status);
      setClass(el.status, 'hidden', !status);
      setClass(el.statusIco, 'hidden', !skipMark || status !== skipMark);
      setClass(el.status, 'skip-mark', !!skipMark && status === skipMark);
    }
    // Beside it (0.0.11): watch the next player while watching in play; the skip (the host's button, a
    // guest's mark). Nothing while help or the settings are open.
    const covered = ui.helpOpen || ui.settingsOpen;
    const watchOn = !covered && !ui.demo && view.phase === 'play' && !view.skipping && (ui.mySeat < 0 || (me && !me.alive));
    const skipOn = !covered && ui.skip === 'host', noteOn = !covered && ui.skip === 'guest';
    if (cache.watchOn !== watchOn) { cache.watchOn = watchOn; setClass(el.watchNext, 'hidden', !watchOn); }
    if (cache.skipOn !== skipOn) { cache.skipOn = skipOn; setClass(el.skipBtn, 'hidden', !skipOn); }
    if (cache.noteOn !== noteOn) { cache.noteOn = noteOn; setClass(el.skipNote, 'hidden', !noteOn); }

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
    const matchKey = view.phase === 'matchEnd' ? `${view.round}/${view.matchWinners.join()}/${view.stats ? view.stats.length : 0}` : '';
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
        if (lifeMode) { el.matchTally.className = 'tally'; fillTally(el.matchTally, view, view.matchWinners); } else { el.matchTally.className = `tally scores${view.players.length > 4 ? ' many' : ''}${view.rules.teams ? ' teams' : ''}`; fillScores(el.matchTally, view, ui.names, ui.mySeat, false); }
        fillAwards(view);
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
    /** Forgets the chips, so the next update builds them afresh (a new room or match); the hit feed empties. */
    resetChips() {
      chipKey = null;
      feedData.length = 0;
      for (const L of feedLines) setClass(L.line, 'hidden', true);
    },
    /** A hit for the feed (0.0.09). */
    feedHit,
    /** You were hit: the screen's edge flashes red (`out`: knocked out, longer and stronger). */
    edgeFlash(out = false) { setClass(el.edge, 'out', !!out); pulse(el.edge, 'on'); },
    /** Your rock hit someone: a mark at the centre (`ring`: a ring shot's, golden). */
    hitMark(ring = false) { setClass(el.hitMark, 'ring', !!ring); pulse(el.hitMark, 'on'); },
    /** The points a hit gave seat `seat` rise from his chip ("+1", "+2" for a ring shot, "-1"). */
    scorePop(seat, n) {
      const cv = chips[seat];
      if (!cv || !cv.pop || !n) return;
      setText(cv.pop, n > 0 ? `+${n}` : `−${-n}`);
      setClass(cv.pop, 'neg', n < 0);
      setClass(cv.pop, 'two', n > 1);
      pulse(cv.pop, 'on');
    },
    /** The HUD's moves elements the first-game coach animates (src/ui/coach.js). */
    gauge: el.gauge,
    /** The HUD's root, for layers that live with it (the coach). */
    root: el.hud,
    /** The layer the names over other players go in (0.0.11, src/ui/names.js). */
    namesLayer: el.names,
    /** A player was hit: their chip flashes. */
    flashHit(seat) { if (chips[seat]) pulse(chips[seat].chip, 'flash'); },
    /** No rock to throw: your rock marks blink and the gauge shakes. */
    flashNoRock(seat) {
      if (chips[seat]) pulse(chips[seat].chip, 'noammo');
      pulse(el.gauge, 'empty');
    },
  };
}
