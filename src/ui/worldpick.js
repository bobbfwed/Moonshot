// The world choice, for the lobby and the solo panel. The host (or the solo player) sees a grid of
// small cards: each world's map (src/ui/worldmap.js), its name and the number of players it suits,
// plus "random"; a world that suits fewer players than the seats filled carries a small warning
// mark (a hint, not a block). Under the grid, the seed of the layout, small, and a button for a new
// one. Everyone else sees the chosen world read-only, larger, with its one-line description.
import { h, setText, setClass } from './dom.js';
import { WORLD_INFO } from '../sim/index.js';
import { showWorldMap, showRandomMap } from './worldmap.js';

const RANDOM = 'random';
const CARD_PX = 64;
const BIG_PX = 112;

const ICONS = {
  dice: '<svg viewBox="0 0 24 24" class="ico"><rect x="4.5" y="4.5" width="15" height="15" rx="3"></rect><circle cx="9" cy="9" r="1.1" class="fill"></circle><circle cx="15" cy="15" r="1.1" class="fill"></circle><circle cx="15" cy="9" r="1.1" class="fill"></circle><circle cx="9" cy="15" r="1.1" class="fill"></circle><circle cx="12" cy="12" r="1.1" class="fill"></circle></svg>',
  warn: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 4l9 16H3z" class="join"></path><path d="M12 10v4.5M12 17v.5"></path></svg>',
};

/** The info line of a world: its players range, as a number range. */
const rangeText = (w) => (w ? `${w.players[0]}-${w.players[1]}` : 'any');

/**
 * @param {Object} o
 * @param {(id: string) => void} o.onPick   a card was chosen
 * @param {() => void} o.onSeed             "new seed" was pressed
 * @param {string} [o.label]                the group's label for screen readers
 * @returns {{ el, update({ world, seed, seats, editable }) }}
 */
export function createWorldPicker({ onPick, onSeed, label = 'World' }) {
  const info = [...WORLD_INFO, null];
  const cards = info.map((w) => {
    const id = w ? w.id : RANDOM;
    const canvas = h('canvas', { class: 'wmap', width: CARD_PX, height: CARD_PX, 'aria-hidden': 'true' });
    const warn = h('span', { class: 'wwarn hidden', title: 'more players than this world suits', html: ICONS.warn });
    const btn = h('button', { type: 'button', class: 'wcard', 'data-world': id, 'data-sound': 'toggle', 'aria-pressed': 'false',
      'aria-label': w ? `${w.name}, ${rangeText(w)} players` : 'Random world', onclick: () => onPick(id) },
    canvas, h('span', { class: 'wname' }, w ? w.name : 'Random'), h('span', { class: 'wrange' }, warn, rangeText(w)));
    if (!w) showRandomMap(canvas, CARD_PX);
    return { id, w, btn, canvas, warn };
  });
  const grid = h('div', { class: 'wgrid', role: 'group', 'aria-label': label }, cards.map((c) => c.btn));
  const seedText = h('span', { class: 'wseed-n' });
  const seedBtn = h('button', { type: 'button', class: 'btn sm wseed-btn', id: 'world-seed', title: 'New layout', 'aria-label': 'New layout of this world', html: ICONS.dice, onclick: () => onSeed() });
  const seedRow = h('div', { class: 'wseed' }, h('small', null, 'LAYOUT'), seedText, seedBtn);

  // Read-only: the chosen world, larger.
  const bigCanvas = h('canvas', { class: 'wmap big', width: BIG_PX, height: BIG_PX, 'aria-hidden': 'true' });
  const bigName = h('div', { class: 'wbig-name' });
  const bigBlurb = h('div', { class: 'wbig-blurb' });
  const bigWarn = h('span', { class: 'wwarn hidden', title: 'more players than this world suits', html: ICONS.warn });
  const bigRange = h('span', { class: 'wbig-range' });
  const bigSeed = h('span', { class: 'wbig-seed' });
  const big = h('div', { class: 'wbig hidden' }, bigCanvas,
    h('div', { class: 'wbig-text' }, bigName, bigBlurb, h('div', { class: 'wbig-meta' }, bigWarn, bigRange, bigSeed)));

  const el = h('div', { class: 'worldpick' }, grid, seedRow, big);
  let lastPics = '';

  /** Shows the current choice: world id (or 'random'), its seed, the seats filled, and whether it may be changed here. */
  function update({ world, seed, seats, editable }) {
    setClass(grid, 'hidden', !editable);
    setClass(seedRow, 'hidden', !editable || world === RANDOM);
    setClass(big, 'hidden', editable);
    setText(seedText, String(seed));
    for (const c of cards) {
      const on = c.id === world;
      setClass(c.btn, 'on', on);
      c.btn.setAttribute('aria-pressed', String(on));
      c.btn.disabled = !editable;
      setClass(c.warn, 'hidden', !c.w || seats <= c.w.players[1]);
    }
    const w = WORLD_INFO.find((x) => x.id === world) || null;
    setText(bigName, w ? w.name : 'Random world');
    setText(bigBlurb, w ? w.blurb : 'picked when the match starts');
    setText(bigRange, w ? `${rangeText(w)} players` : '');
    setText(bigSeed, w ? `layout ${seed}` : '');
    setClass(bigWarn, 'hidden', !w || seats <= w.players[1]);
    // The pictures: only redrawn when the world or the layout changes.
    const key = `${world}:${seed}:${editable}`;
    if (key === lastPics) return;
    lastPics = key;
    if (editable) { for (const c of cards) if (c.w) showWorldMap(c.canvas, c.id, seed, CARD_PX); }
    else if (w) showWorldMap(bigCanvas, w.id, seed, BIG_PX);
    else showRandomMap(bigCanvas, BIG_PX);
  }

  return { el, update };
}
