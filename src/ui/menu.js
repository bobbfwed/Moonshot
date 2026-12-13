// The front door: the game's name, the version, a name field and three ways in: host a game, join
// one by its code (a pasted invite link works too), or play solo against computer players. A gear
// opens the settings; an Install button shows only while the browser offers to install the game.
// For ten minutes after a room was lost (a reload, a crash), "Rejoin ABCDE" stands above the rest.
// The structure follows "No Receipt No Mercy" src/ui/menu.js (name, buttons, the busy and error
// line), in Moonshot's own look and with fewer words.
import { versionText } from '../version.js';
import { h, setText, setClass } from './dom.js';
import { NAME_LEN } from '../net/chat.js';
import { normalizeCode, CODE_LENGTH } from '../net/roomcode.js';
import { SETTINGS_ICONS } from './settings.js';

const ICONS = {
  host: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="3"></circle><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"></path></svg>',
  join: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 12h12M11 6l6 6-6 6" class="join"></path><path d="M20 4v16"></path></svg>',
  solo: '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="7"></circle><ellipse cx="12" cy="12" rx="11" ry="3.6" transform="rotate(-20 12 12)"></ellipse></svg>',
  install: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 4v11M7.5 10.5L12 15l4.5-4.5" class="join"></path><path d="M5 19h14"></path></svg>',
  rejoin: '<svg viewBox="0 0 24 24" class="ico"><path d="M19 12a7 7 0 1 1-2.05-4.95"></path><path d="M17.5 3.5v4h-4" class="join"></path></svg>',
};

/**
 * Builds the menu in `root`.
 * @param {HTMLElement} root
 * @param {Object} o
 * @param {string} o.name             the saved name
 * @param {string} [o.code]           a room code to join (from ?join=CODE)
 * @param {(name) => void} o.onHost
 * @param {(name, code) => void} o.onJoin
 * @param {(name) => void} o.onSolo
 * @param {() => void} [o.onSettings]  the gear
 * @param {() => void} [o.onInstall]   the Install button (shown with setInstall(true))
 * @param {boolean} [o.canInstall]     the browser offers to install now
 * @param {() => void} [o.onError]     an error was shown (for its sound)
 * @param {string} [o.rejoin]          the code of the room this page was in a moment ago (0.0.08): a
 *                                     "Rejoin" button above the other choices
 * @param {(name, code) => void} [o.onRejoin]
 * @returns {{ el, setStatus(text, kind), setBusy(on), focus(), setInstall(on) }}
 */
export function createMenu(root, { name = '', code = '', onHost, onJoin, onSolo, onSettings = () => {}, onInstall = () => {}, canInstall = false, onError = () => {}, rejoin = '', onRejoin = () => {} }) {
  const nameIn = h('input', {
    id: 'menu-name', type: 'text', class: 'field-in', maxlength: String(NAME_LEN + 6), autocomplete: 'nickname', spellcheck: 'false',
    placeholder: 'Your name', 'aria-label': 'Your name', value: name, enterkeyhint: 'done',
  });
  // No length limit: a pasted invite link is longer than a code, and is turned into its code.
  const codeIn = h('input', {
    id: 'menu-code', type: 'text', class: 'field-in code-in', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters',
    placeholder: 'CODE', 'aria-label': 'Room code', value: code, enterkeyhint: 'go',
  });
  const tidy = () => {
    const v = codeIn.value;
    const fromLink = normalizeCode(v);
    const next = fromLink || v.toUpperCase().replace(/[^A-Z]/g, '').slice(0, CODE_LENGTH);
    if (next !== v) codeIn.value = next;
  };
  codeIn.addEventListener('input', tidy);
  const status = h('p', { class: 'menu-status', role: 'status', 'aria-live': 'polite' });
  const btnHost = h('button', { type: 'button', class: 'btn big', id: 'btn-host', html: ICONS.host }, h('span', null, 'Host a game'));
  const btnJoin = h('button', { type: 'submit', class: 'btn big', id: 'btn-join', html: ICONS.join }, h('span', null, 'Join'));
  const btnSolo = h('button', { type: 'button', class: 'btn big', id: 'btn-solo', html: ICONS.solo }, h('span', null, 'Solo'), h('small', null, 'vs computer'));
  const joinForm = h('form', { class: 'join-row', autocomplete: 'off' }, codeIn, btnJoin);
  const btnGear = h('button', { type: 'button', class: 'btn sm menu-gear', id: 'btn-settings', title: 'Settings', 'aria-label': 'Settings', html: SETTINGS_ICONS.gear, onclick: () => onSettings() });
  const btnInstall = h('button', { type: 'button', class: `btn wide menu-install${canInstall ? '' : ' hidden'}`, id: 'btn-install', title: 'Install Moonshot as an app', html: ICONS.install, onclick: () => onInstall() }, h('span', null, 'Install app'));
  // The room this page was in a moment ago (a reload, a crash): one clear way back, with the seat.
  const btnRejoin = rejoin ? h('button', { type: 'button', class: 'btn big rejoin', id: 'btn-rejoin', title: `Rejoin room ${rejoin}`, html: ICONS.rejoin },
    h('span', null, `Rejoin ${rejoin}`), h('small', null, 'your last room')) : null;
  const all = [nameIn, codeIn, btnHost, btnJoin, btnSolo];
  if (btnRejoin) all.push(btnRejoin);

  const playerName = () => nameIn.value;
  if (btnRejoin) btnRejoin.addEventListener('click', () => onRejoin(playerName(), rejoin));
  btnHost.addEventListener('click', () => onHost(playerName()));
  btnSolo.addEventListener('click', () => onSolo(playerName()));
  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    tidy();
    const c = normalizeCode(codeIn.value);
    if (!c) {
      setStatus('A room code is 5 letters.', 'error');
      codeIn.focus();
      return;
    }
    onJoin(playerName(), c);
  });

  const el = h('div', { class: 'menu screen' },
    h('div', { class: 'menu-card panel' },
      btnGear,
      h('h1', { class: 'menu-title' }, 'MOONSHOT'),
      h('div', { class: 'menu-version', title: 'version' }, `v${versionText()}`),
      btnRejoin,
      h('label', { class: 'field', for: 'menu-name' }, h('span', null, 'NAME'), nameIn),
      h('div', { class: 'menu-actions' },
        btnHost,
        h('div', { class: 'join-box' }, h('label', { for: 'menu-code', class: 'field-label' }, 'JOIN BY CODE'), joinForm),
        btnSolo),
      btnInstall,
      status));
  root.replaceChildren(el);

  function setStatus(text, kind = '') {
    setText(status, text);
    status.className = `menu-status ${kind}`;
    if (kind === 'error' && text) onError();
  }

  /** Shows or hides the Install button (the browser's offer came, or went). */
  function setInstall(on) { setClass(btnInstall, 'hidden', !on); }

  function setBusy(on) {
    for (const x of all) x.disabled = !!on;
    setClass(el, 'busy', !!on);
  }

  function focus() {
    if (code) codeIn.focus({ preventScroll: true });
    else if (!nameIn.value) nameIn.focus({ preventScroll: true });
  }
  if (code) setStatus('Invited: press Join.', 'info');

  return { el, setStatus, setBusy, focus, setInstall, nameIn, codeIn };
}
