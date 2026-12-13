// The chat: one list and one text field, made once per room and moved between two homes.
//   lobby  the panel sits in the lobby, always open
//   game   a small button with an unread count opens it as an overlay (Enter on a PC; Escape
//          closes); while it is closed, each new line from someone else shows on screen for a
//          few seconds and fades
// On a phone the field must stay above the on-screen keyboard: the panel is lifted by however
// much of the page the keyboard hides (visualViewport), as "No Receipt No Mercy" does.
// Text from players goes in with textContent only.
// Ported from "No Receipt No Mercy" src/ui/chat.js (the field, Enter and Escape, the keyboard
// lift), with the unread badge and the fading lines of "Factory Spaghetti" src/ui/chat/chatDock.ts.
import { h, setText, setClass } from './dom.js';
import { PALETTE_CSS } from '../render/render.js';
import { CHAT_LEN } from '../net/chat.js';

const ICON = '<svg viewBox="0 0 24 24" class="ico"><path d="M4 5h16v10H9l-5 4z" class="join"></path></svg>';
/** How long a line stays on screen while the chat is closed (ms), and the most shown at once. */
const FEED_MS = 6000, FEED_MAX = 4;
/** How long a refusal ("too fast") stays under the field (ms). */
const NOTE_MS = 3500;

/**
 * @param {Object} o
 * @param {(text: string) => string} o.send    sends a line: 'sent' | 'empty' | 'closed'
 * @param {(line) => boolean} o.isMine         the line is this player's own
 * @param {HTMLElement} o.overlayRoot          where the panel goes in the game
 * @param {HTMLElement} o.feedRoot             where the fading lines go in the game
 */
export function createChat({ send, isMine, overlayRoot, feedRoot }) {
  let mode = 'off';
  let open = false;
  let unread = 0;
  let noteUntil = 0;
  const feedLines = []; // { el, until }

  const list = h('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'Chat' });
  const empty = h('p', { class: 'chat-empty' }, 'No messages yet.');
  const input = h('input', {
    type: 'text', class: 'chat-input', maxlength: String(CHAT_LEN), autocomplete: 'off', spellcheck: 'true',
    placeholder: 'Message', 'aria-label': 'Chat message', enterkeyhint: 'send',
  });
  const sendBtn = h('button', { type: 'button', class: 'btn chat-send', title: 'Send', 'aria-label': 'Send' },
    h('span', { html: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 12h14M13 6l6 6-6 6" class="join"></path></svg>' }));
  const note = h('div', { class: 'chat-note hidden', role: 'status' });
  const closeBtn = h('button', { type: 'button', class: 'btn chat-close', title: 'Close (Esc)', 'aria-label': 'Close the chat', html: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 6l12 12M18 6L6 18"></path></svg>' });
  const panel = h('section', { class: 'chat-panel', 'aria-label': 'Chat' },
    h('header', { class: 'chat-head' }, h('span', { class: 'chat-title' }, 'CHAT'), closeBtn),
    h('div', { class: 'chat-body' }, empty, list),
    note,
    h('div', { class: 'chat-row' }, input, sendBtn));
  const badge = h('span', { class: 'chat-badge hidden', 'aria-hidden': 'true' });
  const button = h('button', { type: 'button', class: 'btn chat-btn', title: 'Chat (Enter)', 'aria-label': 'Chat', html: ICON });
  button.append(badge);
  const feed = h('div', { class: 'chat-feed', 'aria-hidden': 'true' });
  const shade = h('div', { class: 'chat-overlay hidden' }, panel);
  overlayRoot.append(shade);
  feedRoot.append(feed);

  /** One line as an element: the name in its player's colour, then the text. */
  function lineEl(l) {
    if (l.sys) return h('div', { class: 'cl sys' }, l.text);
    const who = h('b', null, l.name || 'Guest');
    if (l.color >= 0) who.style.color = PALETTE_CSS[l.color];
    return h('div', { class: `cl${isMine(l) ? ' mine' : ''}` }, who, ' ', h('span', null, l.text));
  }

  const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 30;
  const toBottom = () => { list.scrollTop = list.scrollHeight; };

  /** Replaces every line (a welcome, a reconnection). */
  function setLines(lines) {
    list.replaceChildren(...lines.map(lineEl));
    setClass(empty, 'hidden', lines.length > 0);
    unread = 0;
    refreshBadge();
    toBottom();
  }

  /** A new line. */
  function add(l) {
    const stay = atBottom() || isMine(l);
    list.append(lineEl(l));
    while (list.children.length > 60) list.firstChild.remove();
    setClass(empty, 'hidden', true);
    if (stay) toBottom();
    if (mode === 'game' && !open && !isMine(l)) {
      if (!l.sys) unread++;
      refreshBadge();
      const el = lineEl(l);
      el.classList.add('feed-line');
      feed.append(el);
      feedLines.push({ el, until: performance.now() + FEED_MS });
      while (feedLines.length > FEED_MAX) feedLines.shift().el.remove();
    }
  }

  function refreshBadge() {
    setText(badge, unread > 9 ? '9+' : String(unread));
    setClass(badge, 'hidden', unread === 0);
    button.setAttribute('aria-label', unread ? `Chat, ${unread} new` : 'Chat');
  }

  /** A short note under the field ("too fast"), for a few seconds. */
  function showNote(text) {
    setText(note, text);
    setClass(note, 'hidden', false);
    noteUntil = performance.now() + NOTE_MS;
  }

  function doSend() {
    const r = send(input.value);
    if (r === 'sent' || r === 'empty') input.value = '';
    if (r === 'closed') showNote('Not connected.');
    // On a phone keep the keyboard up for the next line.
    input.focus({ preventScroll: true });
  }

  function setOpen(on) {
    if (mode !== 'game') on = false;
    if (on === open) return;
    open = on;
    setClass(shade, 'hidden', !open);
    setClass(button, 'on', open);
    if (open) {
      unread = 0;
      refreshBadge();
      for (const f of feedLines) f.el.remove();
      feedLines.length = 0;
      toBottom();
      // A phone's keyboard opens only when the player taps the field.
      if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
    } else if (panel.contains(document.activeElement)) document.activeElement.blur();
    fitKeyboard();
  }

  /**
   * Where the panel lives: 'lobby' (inside `slot`, always open), 'game' (behind the button), or
   * 'off' (nowhere: solo play and the menu).
   */
  function setMode(next, slot = null) {
    if (next === 'lobby' && slot) {
      if (open) setOpen(false);
      mode = 'lobby';
      slot.append(panel);
      setClass(shade, 'hidden', true);
      setClass(panel, 'docked', true);
      toBottom();
    } else {
      mode = next === 'game' ? 'game' : 'off';
      open = false;
      shade.append(panel);
      setClass(shade, 'hidden', true);
      setClass(panel, 'docked', false);
      setClass(button, 'on', false);
    }
    unread = 0;
    refreshBadge();
    for (const f of feedLines) f.el.remove();
    feedLines.length = 0;
    setClass(feed, 'hidden', mode !== 'game');
    fitKeyboard();
  }

  // A phone's keyboard covers the bottom of the page. Most Android browsers shrink the page for it;
  // Safari does not, and only the visual viewport shrinks. Lift the chat by however much of the
  // page the keyboard is hiding, so the field stays in sight.
  const vv = globalThis.visualViewport;
  function fitKeyboard() {
    const typing = document.activeElement === input;
    const hidden = typing && vv ? Math.max(0, Math.round(innerHeight - (vv.offsetTop + vv.height))) : 0;
    document.documentElement.style.setProperty('--kb', `${hidden}px`);
    setClass(document.body, 'chatting', typing);
  }

  // Keys typed in the chat stay in the chat: the game's keys (WASD, P, R...) never see them.
  const stop = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); if (mode === 'game') setOpen(false); else input.blur(); }
    else if (e.key === 'Enter' && e.target === input && !e.isComposing) { e.preventDefault(); doSend(); }
    e.stopPropagation();
  };
  panel.addEventListener('keydown', stop);
  panel.addEventListener('keyup', (e) => e.stopPropagation());
  for (const type of ['pointerdown', 'pointerup', 'click', 'touchstart', 'wheel']) panel.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  // Pressing Send must not take the focus (and the phone keyboard) away from the field.
  sendBtn.addEventListener('pointerdown', (e) => { if (document.activeElement === input) e.preventDefault(); });
  sendBtn.addEventListener('click', doSend);
  closeBtn.addEventListener('click', () => setOpen(false));
  button.addEventListener('click', () => setOpen(!open));
  shade.addEventListener('pointerdown', (e) => { if (e.target === shade) setOpen(false); });
  input.addEventListener('focus', fitKeyboard);
  input.addEventListener('blur', fitKeyboard);

  // Enter anywhere in the game opens the chat.
  const onKey = (e) => {
    // (0.0.11: not when the game already used the key: Enter skips a round only computer players are left in.)
    if (mode !== 'game' || e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || open || e.defaultPrevented) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
    e.preventDefault();
    setOpen(true);
  };
  addEventListener('keydown', onKey);
  if (vv) { vv.addEventListener('resize', fitKeyboard); vv.addEventListener('scroll', fitKeyboard); }

  /** Once a frame: lines on screen and notes whose time is up go. */
  function tick(now) {
    while (feedLines.length && feedLines[0].until <= now) feedLines.shift().el.remove();
    if (noteUntil && now >= noteUntil) { noteUntil = 0; setClass(note, 'hidden', true); }
  }

  /** Removes everything this chat added to the page, and its listeners. */
  function destroy() {
    removeEventListener('keydown', onKey);
    if (vv) { vv.removeEventListener('resize', fitKeyboard); vv.removeEventListener('scroll', fitKeyboard); }
    shade.remove();
    panel.remove();
    feed.remove();
    button.remove();
    document.documentElement.style.removeProperty('--kb');
    setClass(document.body, 'chatting', false);
  }

  return {
    button, panel, input, setLines, add, setMode, setOpen, tick, destroy, showNote,
    get open() { return open; },
    get unread() { return unread; },
    get mode() { return mode; },
  };
}
