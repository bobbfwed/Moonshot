// The connection overlay: one plain sentence and one or two buttons, over everything, for the
// states a player cannot play through: connecting, could not connect, reconnecting, the
// connection to the host lost, removed from the room, the room closed. One overlay at a time; a
// new one replaces the last.
// The structure follows "No Receipt No Mercy" src/ui/overlays.js (overlay, closedScreen).
import { h } from './dom.js';

/**
 * @param {HTMLElement} root
 * @returns {{ show(o), hide(), shown: () => string }}
 *   show({ id, text, sub, spin, buttons: [{ label, onClick, primary }] })
 */
export function createOverlay(root) {
  let current = '';
  const el = h('div', { class: 'overlay hidden', role: 'dialog', 'aria-modal': 'true' });
  root.append(el);

  function show({ id = 'overlay', text = '', sub = '', spin = false, buttons = [] }) {
    current = id;
    const btns = buttons.map((b) => h('button', {
      type: 'button', class: `btn wide${b.primary ? ' primary' : ''}`, 'data-id': b.id || null, onclick: b.onClick,
    }, b.label));
    el.replaceChildren(h('div', { class: 'ov-card panel', 'data-overlay': id },
      spin ? h('div', { class: 'ov-spin', 'aria-hidden': 'true' }) : null,
      h('p', { class: 'ov-text' }, text),
      sub ? h('p', { class: 'ov-sub' }, sub) : null,
      btns.length ? h('div', { class: 'ov-buttons' }, btns) : null));
    el.classList.remove('hidden');
    const first = btns.find((b) => b.classList.contains('primary')) || btns[0];
    if (first) setTimeout(() => { if (el.contains(first)) first.focus({ preventScroll: true }); }, 30);
  }

  function hide() {
    current = '';
    el.classList.add('hidden');
    el.replaceChildren();
  }

  return { el, show, hide, shown: () => current };
}
