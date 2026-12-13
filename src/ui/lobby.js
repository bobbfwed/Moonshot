// The lobby: what players see between joining a room and the match starting, and again after
// each match. The room code (large) with Copy link and Share; the seats (colour, name, you, host,
// ready, computer player and its level, team, connection); your colour; the settings (the host
// changes them, the others see them): the world (src/ui/worldpick.js), the mode and its numbers,
// free-for-all or two teams (with "even out"), the seat count, computer fill; Ready for guests and
// Start for the host (with the reason it cannot start yet); Leave; and the chat beside it
// (src/ui/chat.js puts its panel in the slot made here). Everything players typed goes in with
// textContent.
// The structure follows "No Receipt No Mercy" src/ui/lobby.js (seat list, ready, the waiting
// line) with the seat controls of "Factory Spaghetti" (computer players and their level, kick,
// colours, teams).
import { h, setText, setClass } from './dom.js';
import { PALETTE_CSS } from '../render/render.js';
import { C, MODES, LEVEL_IDS } from '../sim/index.js';
import { CFG_CHOICES } from '../net/protocol.js';
import { SETTINGS_ICONS } from './settings.js';
import { createWorldPicker } from './worldpick.js';

const ICONS = {
  copy: '<svg viewBox="0 0 24 24" class="ico"><rect x="8" y="8" width="11" height="12" rx="2"></rect><path d="M5 16V5a1 1 0 0 1 1-1h9"></path></svg>',
  share: '<svg viewBox="0 0 24 24" class="ico"><circle cx="6" cy="12" r="2.5"></circle><circle cx="18" cy="6" r="2.5"></circle><circle cx="18" cy="18" r="2.5"></circle><path d="M8.2 10.9l7.6-3.8M8.2 13.1l7.6 3.8"></path></svg>',
  leave: '<svg viewBox="0 0 24 24" class="ico"><path d="M10 5H5v14h5"></path><path d="M14 8l4 4-4 4M18 12H9" class="join"></path></svg>',
  cpu: '<svg viewBox="0 0 24 24" class="ico"><rect x="7" y="7" width="10" height="10" rx="1.5"></rect><path d="M10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3"></path></svg>',
  check: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 12.5l4.5 4.5L19 7.5" class="join"></path></svg>',
  wait: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="6"></circle></svg>',
  off: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 9a12 12 0 0 1 16 0M7.5 12.5a7 7 0 0 1 9 0M11 16a2 2 0 0 1 2 0"></path><path d="M4 4l16 16"></path></svg>',
  kick: '<svg viewBox="0 0 24 24" class="ico"><path d="M7 7l10 10M17 7L7 17"></path></svg>',
  plus: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 6v12M6 12h12"></path></svg>',
  minus: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 12h12"></path></svg>',
  even: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 9h7M4 15h7M13 9h7M13 15h7"></path><path d="M12 4v16" class="join"></path></svg>',
};

/** Text for a level, and its marks (one to three bars). */
export const LEVEL_TEXT = Object.freeze({ easy: 'EASY', normal: 'NORMAL', hard: 'HARD' });
/** A level's mark: bars filled up to its strength. */
export function levelMark(level) {
  const n = Math.max(1, LEVEL_IDS.indexOf(level) + 1);
  return h('span', { class: 'lvl', 'aria-hidden': 'true' }, [1, 2, 3].map((k) => h('i', { class: k <= n ? 'on' : '' })));
}
/** A team's mark (a ring for A, a diamond for B) and letter. */
const teamBadge = (team) => h('span', { class: 'tbadge' }, h('span', { class: `tm ${team === 1 ? 'b' : 'a'}` }), team === 1 ? 'B' : 'A');

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * @param {HTMLElement} root
 * @param {Object} o
 * @param {string} o.code        the room code
 * @param {Object} o.on          { leave, copy, share, ready(on), color(c), cfg(obj), seat(i, kind), kick(i), start(),
 *                                 settings(), team(i, v), level(i, v), even(), newSeed() }
 * @returns {{ el, chatSlot, update(lobby, you, owner) }}
 */
export function createLobby(root, { code, on }) {
  const btn = (cls, title, icon, fn, label) => h('button', { type: 'button', class: `btn ${cls}`, title, 'aria-label': title, html: icon, onclick: fn }, label ? h('span', null, label) : null);

  // ---- The room ---------------------------------------------------------------------------------
  const codeEl = h('div', { class: 'room-code', 'aria-label': `Room code ${code.split('').join(' ')}` }, code);
  const head = h('div', { class: 'lobby-head' },
    h('div', { class: 'room' }, h('small', null, 'ROOM'), codeEl),
    h('div', { class: 'room-btns' },
      btn('wide', 'Copy the invite link', ICONS.copy, () => on.copy(), 'Copy link'),
      btn('wide', 'Share the invite link', ICONS.share, () => on.share(), 'Share'),
      btn('lobby-gear', 'Settings', SETTINGS_ICONS.gear, () => { if (on.settings) on.settings(); }),
      btn('leave', 'Leave the room', ICONS.leave, () => on.leave(), 'Leave')));

  // ---- Seats --------------------------------------------------------------------------------------
  const seatList = h('ol', { class: 'seats', 'aria-label': 'Seats' });
  const watchers = h('p', { class: 'watchers hidden' });
  const evenBtn = h('button', { type: 'button', class: 'btn wide even-btn', id: 'lobby-even', html: ICONS.even, onclick: () => on.even() }, h('span', null, 'EVEN OUT'));
  const teamBar = h('div', { class: 'team-bar hidden' }, evenBtn);

  // ---- Your colour ---------------------------------------------------------------------------------
  const swatches = PALETTE_CSS.map((css, c) => {
    const b = h('button', { type: 'button', class: 'swatch', title: 'colour', 'aria-label': `colour ${c + 1}`, 'data-sound': 'toggle', onclick: () => on.color(c) });
    b.style.setProperty('--c', css);
    return b;
  });
  const colorRow = h('div', { class: 'color-row' }, h('small', null, 'COLOUR'), h('div', { class: 'swatches' }, swatches));

  // ---- Settings -------------------------------------------------------------------------------------
  const seg = (key, values, label, fmt, id) => {
    const buttons = values.map((v) => h('button', { type: 'button', class: 'seg-btn', 'data-v': String(v), 'data-sound': 'toggle', onclick: () => on.cfg({ [key]: v }) }, fmt(v)));
    return { key, values, buttons, row: h('div', { class: 'set-row', id }, h('small', null, label), h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons)) };
  };
  const world = createWorldPicker({ onPick: (id) => on.cfg({ world: id }), onSeed: () => on.newSeed() });
  const worldRow = h('div', { class: 'set-row world-row' }, h('small', null, 'WORLD'), world.el);
  const modeSeg = seg('mode', CFG_CHOICES.mode, 'MODE', (m) => MODES[m].short, 'set-mode');
  const lmsSegs = [
    seg('roundWins', CFG_CHOICES.roundWins, 'ROUNDS TO WIN', String, 'set-rounds'),
    seg('roundTime', CFG_CHOICES.roundTime, 'ROUND', fmtTime, 'set-round'),
  ];
  const respawnSegs = [
    seg('matchTime', CFG_CHOICES.matchTime, 'MATCH', fmtTime, 'set-match'),
    seg('scoreTarget', CFG_CHOICES.scoreTarget, 'FIRST TO', (v) => (v ? String(v) : 'NONE'), 'set-target'),
  ];
  const teamsSeg = seg('teams', [false, true], 'TEAMS', (v) => (v ? '2 TEAMS' : 'FREE-FOR-ALL'), 'set-teams');
  const fillSeg = seg('botsFill', [true, false], 'FILL WITH COMPUTER', (v) => (v ? 'ON' : 'OFF'), 'set-fill');
  // Special rocks (0.0.07): some rocks heavy, splitters or mines; off, every rock is plain.
  const rocksSeg = seg('specialRocks', [true, false], 'SPECIAL ROCKS', (v) => (v ? 'ON' : 'OFF'), 'set-rocks');
  // The seat count: a stepper (seven buttons would not fit a phone held upright).
  const seatsN = h('span', { class: 'step-n', id: 'seats-n', 'aria-live': 'polite' }, '4');
  let seatCount = 4;
  const seatsDown = btn('step', 'Fewer seats', ICONS.minus, () => on.cfg({ seats: seatCount - 1 }));
  const seatsUp = btn('step', 'More seats', ICONS.plus, () => on.cfg({ seats: seatCount + 1 }));
  seatsDown.id = 'seats-down'; seatsUp.id = 'seats-up';
  const seatsRow = h('div', { class: 'set-row', id: 'set-seats' }, h('small', null, 'SEATS'), h('div', { class: 'stepper' }, seatsDown, seatsN, seatsUp));
  const segs = [modeSeg, ...lmsSegs, ...respawnSegs, teamsSeg, fillSeg, rocksSeg];
  const setBox = h('div', { class: 'settings' }, worldRow, modeSeg.row, lmsSegs.map((s) => s.row), respawnSegs.map((s) => s.row), teamsSeg.row, rocksSeg.row, seatsRow, fillSeg.row);

  // ---- Ready / Start ------------------------------------------------------------------------------
  // (Its sound is the game's: 'ready' when you ready, a toggle when you take it back.)
  const action = h('button', { type: 'button', class: 'btn wide big-action', id: 'lobby-action', 'data-sound': 'none' });
  const why = h('p', { class: 'lobby-why', role: 'status' });
  let actionFn = null;
  action.addEventListener('click', () => { if (actionFn) actionFn(); });

  const chatSlot = h('div', { class: 'lobby-chat' });
  // On a wide screen the settings stand in a column beside the seats (style.css); otherwise below.
  const body = h('div', { class: 'lobby-body' }, h('div', { class: 'seats-block' }, seatList, teamBar, watchers), colorRow, setBox, h('div', { class: 'lobby-go' }, action, why));
  const main = h('div', { class: 'lobby-main panel' }, head, body);
  const el = h('div', { class: 'lobby screen' }, main, chatSlot);
  root.replaceChildren(el);

  /** One seat's row. */
  function seatRow(s, i, you, owner, cfg) {
    const me = i === you;
    const chip = h('span', { class: 'sw' });
    if (s.color >= 0) chip.style.setProperty('--c', PALETTE_CSS[s.color]);
    const marks = h('span', { class: 'marks' });
    let name;
    if (s.kind === 'open') {
      name = h('span', { class: 'nm muted' }, cfg.botsFill ? 'computer' : 'open');
    } else if (s.kind === 'bot') {
      name = h('span', { class: 'nm' }, s.hold ? s.name : 'Computer');
      marks.append(h('span', { class: 'mark cpu', title: 'computer player', html: ICONS.cpu }));
    } else {
      name = h('span', { class: 'nm' }, s.name);
      if (s.host) marks.append(h('span', { class: 'tag' }, 'HOST'));
      if (!s.conn) marks.append(h('span', { class: 'mark off', title: 'connection lost', html: ICONS.off }));
      marks.append(s.ready ? h('span', { class: 'mark ready', title: 'ready', html: ICONS.check }) : h('span', { class: 'mark wait', title: 'not ready', html: ICONS.wait }));
    }
    const acts = h('span', { class: 'acts' });
    // Team: the owner moves any seat; you your own while not ready. Others just see it.
    if (cfg.teams) {
      const mayMove = owner || (me && s.kind === 'human' && !s.ready);
      const tb = h('button', { type: 'button', class: `btn sm team-btn t${s.team}`, 'data-sound': 'toggle', title: mayMove ? 'Switch team' : `Team ${s.team ? 'B' : 'A'}`,
        'aria-label': `Team ${s.team ? 'B' : 'A'}${mayMove ? ': switch' : ''}`, onclick: () => on.team(i, 1 - s.team) }, teamBadge(s.team));
      tb.disabled = !mayMove;
      acts.append(tb);
    }
    // A computer player's level (also an open seat's, when fill will put one there).
    const cpu = s.kind === 'bot' || (s.kind === 'open' && cfg.botsFill);
    if (cpu) {
      const next = LEVEL_IDS[(LEVEL_IDS.indexOf(s.level) + 1) % LEVEL_IDS.length];
      const lb = h('button', { type: 'button', class: 'btn sm level-btn', 'data-sound': 'toggle', title: owner ? `${LEVEL_TEXT[s.level]}: tap for ${LEVEL_TEXT[next]}` : LEVEL_TEXT[s.level],
        'aria-label': `Computer player ${LEVEL_TEXT[s.level]}${owner ? `: change to ${LEVEL_TEXT[next]}` : ''}`, onclick: () => on.level(i, next) }, levelMark(s.level), h('span', { class: 'lvl-t' }, LEVEL_TEXT[s.level][0]));
      lb.disabled = !owner;
      acts.append(lb);
    }
    if (owner) {
      if (s.kind === 'human' && !s.host) acts.append(btn('sm danger', `Remove ${s.name}`, ICONS.kick, () => on.kick(i)));
      else if (s.kind === 'open') acts.append(btn('sm', 'Add a computer player', ICONS.plus, () => on.seat(i, 'bot')));
      else if (s.kind === 'bot' && !s.hold) acts.append(btn('sm', 'Remove the computer player', ICONS.minus, () => on.seat(i, 'open')));
    }
    return h('li', { class: `seat ${s.kind}${me ? ' me' : ''}${cfg.teams ? ` team-${s.team ? 'b' : 'a'}` : ''}` },
      h('span', { class: 'n' }, String(i + 1)), chip, name, me ? h('span', { class: 'you' }, 'YOU') : null, marks, acts);
  }

  /** Brings everything up to date with a lobby from the host. */
  function update(lobby, you, owner) {
    if (!lobby) return;
    const cfg = lobby.cfg;
    // Team-mates together: team A's seats first, then team B's (seat numbers stay their own).
    const order = lobby.seats.map((s, i) => i);
    if (cfg.teams) order.sort((a, b) => lobby.seats[a].team - lobby.seats[b].team || a - b);
    seatList.replaceChildren(...order.map((i) => seatRow(lobby.seats[i], i, you, owner, cfg)));
    setClass(seatList, 'teams', cfg.teams);
    setClass(teamBar, 'hidden', !cfg.teams || !owner);
    setText(watchers, lobby.watchers ? `+${lobby.watchers} watching` : '');
    setClass(watchers, 'hidden', !lobby.watchers);
    // Colours: yours marked, those of other seats taken.
    const mine = lobby.seats[you];
    const taken = new Set(lobby.seats.filter((s, i) => i !== you && s.kind !== 'open').map((s) => s.color));
    setClass(colorRow, 'hidden', !mine || mine.kind !== 'human');
    swatches.forEach((b, c) => {
      const isMine = !!mine && mine.color === c;
      setClass(b, 'on', isMine);
      setClass(b, 'taken', taken.has(c));
      b.disabled = taken.has(c);
      b.setAttribute('aria-pressed', String(isMine));
    });
    // Settings: the host's to change, everyone's to see.
    const filled = lobby.seats.filter((s) => s.kind !== 'open' || cfg.botsFill).length;
    world.update({ world: cfg.world, seed: cfg.worldSeed, seats: filled, editable: owner });
    for (const s of segs) {
      const cur = cfg[s.key];
      s.buttons.forEach((b, k) => {
        setClass(b, 'on', s.values[k] === cur);
        b.disabled = !owner;
        b.setAttribute('aria-pressed', String(s.values[k] === cur));
      });
    }
    const lms = MODES[cfg.mode] ? MODES[cfg.mode].rounds : true;
    for (const s of lmsSegs) setClass(s.row, 'hidden', !lms);
    for (const s of respawnSegs) setClass(s.row, 'hidden', lms);
    seatCount = cfg.seats;
    setText(seatsN, String(cfg.seats));
    seatsDown.disabled = !owner || cfg.seats <= C.MIN_SEATS;
    seatsUp.disabled = !owner || cfg.seats >= C.MAX_SEATS;
    setClass(seatsRow, 'readonly', !owner);
    setClass(setBox, 'readonly', !owner);
    // Ready or Start.
    if (owner) {
      setText(action, 'START');
      action.disabled = !lobby.can;
      setClass(action, 'primary', lobby.can);
      actionFn = () => on.start();
      const waiting = lobby.seats.filter((s) => s.kind === 'human' && s.conn && !s.ready).map((s) => s.name);
      setText(why, lobby.can ? '' : lobby.why === 'players' ? 'Need 2 players: add a computer player or turn on fill.'
        : lobby.why === 'teams' ? 'Each team needs a player: switch a seat or even out.'
          : lobby.why === 'ready' ? `Waiting for ${waiting.join(', ')}` : '');
    } else {
      const ready = !!mine && mine.ready;
      setText(action, ready ? 'READY ✓' : 'READY');
      action.disabled = !mine || mine.kind !== 'human';
      setClass(action, 'primary', !ready);
      setClass(action, 'is-ready', ready);
      actionFn = () => on.ready(!ready);
      setText(why, ready ? 'Waiting for the host to start' : !mine ? 'Watching' : cfg.teams ? 'Pick your team, then press Ready' : 'Press Ready');
    }
  }

  return { el, chatSlot, update };
}
