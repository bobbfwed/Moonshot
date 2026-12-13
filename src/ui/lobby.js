// The lobby: what players see between joining a room and the match starting, and again after
// each match. The room code (large) with Copy link and Share; the seats (colour, name, you, host,
// ready, computer player, connection); your colour; the settings (the host changes them, the
// others see them); Ready for guests and Start for the host (with the reason it cannot start
// yet); Leave; and the chat beside it (src/ui/chat.js puts its panel in the slot made here).
// Everything players typed goes in with textContent.
// The structure follows "No Receipt No Mercy" src/ui/lobby.js (seat list, ready, the waiting
// line) with the seat controls of "Factory Spaghetti" (computer players, kick, colours).
import { h, setText, setClass } from './dom.js';
import { PALETTE_CSS } from '../render/render.js';
import { C } from '../sim/index.js';
import { CFG_CHOICES } from '../net/protocol.js';
import { SETTINGS_ICONS } from './settings.js';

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
};

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * @param {HTMLElement} root
 * @param {Object} o
 * @param {string} o.code        the room code
 * @param {Object} o.on          { leave, copy, share, ready(on), color(c), cfg(obj), seat(i, kind), kick(i), start(), settings() }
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
      btn('wide', 'Share the invite link', ICONS.share, () => on.share(), 'Share')),
    btn('lobby-gear', 'Settings', SETTINGS_ICONS.gear, () => { if (on.settings) on.settings(); }),
    btn('leave', 'Leave the room', ICONS.leave, () => on.leave(), 'Leave'));

  // ---- Seats --------------------------------------------------------------------------------------
  const seatList = h('ol', { class: 'seats', 'aria-label': 'Seats' });
  const watchers = h('p', { class: 'watchers hidden' });

  // ---- Your colour ---------------------------------------------------------------------------------
  const swatches = PALETTE_CSS.map((css, c) => {
    const b = h('button', { type: 'button', class: 'swatch', title: 'colour', 'aria-label': `colour ${c + 1}`, 'data-sound': 'toggle', onclick: () => on.color(c) });
    b.style.setProperty('--c', css);
    return b;
  });
  const colorRow = h('div', { class: 'color-row' }, h('small', null, 'COLOUR'), h('div', { class: 'swatches' }, swatches));

  // ---- Settings -------------------------------------------------------------------------------------
  const seg = (key, values, label, fmt) => {
    const buttons = values.map((v) => h('button', { type: 'button', class: 'seg-btn', 'data-v': String(v), 'data-sound': 'toggle', onclick: () => on.cfg({ [key]: v }) }, fmt(v)));
    return { key, values, buttons, row: h('div', { class: 'set-row' }, h('small', null, label), h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons)) };
  };
  const seatChoices = [];
  for (let n = C.MIN_SEATS; n <= C.MAX_SEATS; n++) seatChoices.push(n);
  const settings = [
    seg('seats', seatChoices, 'SEATS', String),
    seg('roundWins', CFG_CHOICES.roundWins, 'ROUNDS TO WIN', String),
    seg('roundTime', CFG_CHOICES.roundTime, 'ROUND', fmtTime),
    seg('botsFill', [true, false], 'FILL WITH COMPUTER', (v) => (v ? 'ON' : 'OFF')),
  ];
  const setBox = h('div', { class: 'settings' }, settings.map((s) => s.row));

  // ---- Ready / Start ------------------------------------------------------------------------------
  // (Its sound is the game's: 'ready' when you ready, a toggle when you take it back.)
  const action = h('button', { type: 'button', class: 'btn wide big-action', id: 'lobby-action', 'data-sound': 'none' });
  const why = h('p', { class: 'lobby-why', role: 'status' });
  let actionFn = null;
  action.addEventListener('click', () => { if (actionFn) actionFn(); });

  const chatSlot = h('div', { class: 'lobby-chat' });
  const main = h('div', { class: 'lobby-main panel' }, head, seatList, watchers, colorRow, setBox, h('div', { class: 'lobby-go' }, action, why));
  const el = h('div', { class: 'lobby screen' }, main, chatSlot);
  root.replaceChildren(el);

  /** One seat's row. */
  function seatRow(s, i, you, owner) {
    const me = i === you;
    const chip = h('span', { class: 'sw' });
    if (s.color >= 0) chip.style.setProperty('--c', PALETTE_CSS[s.color]);
    const marks = h('span', { class: 'marks' });
    let name;
    if (s.kind === 'open') {
      name = h('span', { class: 'nm muted' }, 'open');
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
    if (owner) {
      if (s.kind === 'human' && !s.host) acts.append(btn('sm danger', `Remove ${s.name}`, ICONS.kick, () => on.kick(i)));
      else if (s.kind === 'open') acts.append(btn('sm', 'Add a computer player', ICONS.plus, () => on.seat(i, 'bot')));
      else if (s.kind === 'bot' && !s.hold) acts.append(btn('sm', 'Remove the computer player', ICONS.minus, () => on.seat(i, 'open')));
    }
    return h('li', { class: `seat ${s.kind}${me ? ' me' : ''}` },
      h('span', { class: 'n' }, String(i + 1)), chip, name, me ? h('span', { class: 'you' }, 'YOU') : null, marks, acts);
  }

  /** Brings everything up to date with a lobby from the host. */
  function update(lobby, you, owner) {
    if (!lobby) return;
    seatList.replaceChildren(...lobby.seats.map((s, i) => seatRow(s, i, you, owner)));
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
    for (const s of settings) {
      const cur = lobby.cfg[s.key];
      s.buttons.forEach((b, k) => {
        setClass(b, 'on', s.values[k] === cur);
        b.disabled = !owner;
        b.setAttribute('aria-pressed', String(s.values[k] === cur));
      });
    }
    setClass(setBox, 'readonly', !owner);
    // Ready or Start.
    if (owner) {
      setText(action, 'START');
      action.disabled = !lobby.can;
      setClass(action, 'primary', lobby.can);
      actionFn = () => on.start();
      const waiting = lobby.seats.filter((s) => s.kind === 'human' && s.conn && !s.ready).map((s) => s.name);
      setText(why, lobby.can ? '' : lobby.why === 'players' ? 'Need 2 players: add a computer player or turn on fill.' : lobby.why === 'ready' ? `Waiting for ${waiting.join(', ')}` : '');
    } else {
      const ready = !!mine && mine.ready;
      setText(action, ready ? 'READY ✓' : 'READY');
      action.disabled = !mine || mine.kind !== 'human';
      setClass(action, 'primary', !ready);
      setClass(action, 'is-ready', ready);
      actionFn = () => on.ready(!ready);
      setText(why, ready ? 'Waiting for the host to start' : !mine ? 'Watching' : 'Press Ready');
    }
  }

  return { el, chatSlot, update };
}
