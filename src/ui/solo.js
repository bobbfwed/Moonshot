// The solo panel: what Solo in the menu opens before a match against computer players. The world
// (src/ui/worldpick.js, with "random" and a new layout), how many computer players, how strong
// they are (one level for all), the mode, and whether some rocks are special (heavy, splitters,
// mines); then Start. The last choice is kept in this browser
// (moonshot.solo). Until a first match has been played to its end (moonshot.played), the strength
// starts at easy; after that at normal, unless the player picked one himself.
import { h, setText, setClass } from './dom.js';
import { C, MODES, MODE_IDS, LEVEL_IDS, WORLD_IDS } from '../sim/index.js';
import { createWorldPicker } from './worldpick.js';
import { LEVEL_TEXT, levelMark } from './lobby.js';

const KEY = 'moonshot.solo';
const PLAYED_KEY = 'moonshot.played';
const WORLDS = [...WORLD_IDS, 'random'];

/** True once this browser has played a match to its end. */
export function hasPlayed() {
  try { return localStorage.getItem(PLAYED_KEY) === '1'; } catch { return false; }
}
/** Notes that a match was played to its end (the solo strength then starts at normal). */
export function markPlayed() {
  try { localStorage.setItem(PLAYED_KEY, '1'); } catch { /* storage refused: nothing to keep */ }
}

/**
 * The solo choice to start from: the saved one (each field checked), else the defaults. The
 * strength is the saved one only if the player picked it; otherwise easy until the first match is
 * over, then normal.
 */
export function loadSoloChoice() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { saved = null; }
  const s = saved && typeof saved === 'object' ? saved : {};
  const levelPicked = s.levelPicked === true && LEVEL_IDS.includes(s.level);
  return {
    world: WORLDS.includes(s.world) ? s.world : 'standard',
    worldSeed: Number.isInteger(s.worldSeed) && s.worldSeed >= 0 && s.worldSeed <= 4294967295 ? s.worldSeed : 1 + Math.floor(Math.random() * 9999),
    bots: Number.isInteger(s.bots) && s.bots >= 1 && s.bots <= C.MAX_SEATS - 1 ? s.bots : 3,
    level: levelPicked ? s.level : hasPlayed() ? 'normal' : 'easy',
    levelPicked,
    mode: MODE_IDS.includes(s.mode) ? s.mode : 'lms',
    specialRocks: s.specialRocks !== false,
  };
}
/** Keeps the solo choice for next time. */
export function saveSoloChoice(c) {
  try { localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* storage refused */ }
}

const ICONS = {
  back: '<svg viewBox="0 0 24 24" class="ico"><path d="M15 5l-7 7 7 7" class="join"></path></svg>',
  plus: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 6v12M6 12h12"></path></svg>',
  minus: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 12h12"></path></svg>',
};

/**
 * Builds the solo panel in `root`.
 * @param {Object} o { choice (loadSoloChoice()), onStart(choice), onBack() }
 * @returns {{ el, choice }}
 */
export function createSoloPanel(root, { choice, onStart, onBack }) {
  const c = { ...choice };
  const world = createWorldPicker({
    label: 'World',
    onPick: (id) => { c.world = id; refresh(); },
    onSeed: () => { c.worldSeed = 1 + Math.floor(Math.random() * 99999); refresh(); },
  });
  const seg = (values, label, fmt, key, id, extra) => {
    const buttons = values.map((v) => h('button', { type: 'button', class: 'seg-btn', 'data-v': String(v), 'data-sound': 'toggle',
      onclick: () => { c[key] = v; if (extra) extra(); refresh(); } }, fmt(v)));
    return { key, values, buttons, row: h('div', { class: 'set-row', id }, h('small', null, label), h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons)) };
  };
  const levelSeg = seg(LEVEL_IDS, 'STRENGTH', (v) => h('span', { class: 'seg-lvl' }, levelMark(v), LEVEL_TEXT[v]), 'level', 'solo-level', () => { c.levelPicked = true; });
  const modeSeg = seg(MODE_IDS, 'MODE', (m) => MODES[m].short, 'mode', 'solo-mode');
  const rocksSeg = seg([true, false], 'SPECIAL ROCKS', (v) => (v ? 'ON' : 'OFF'), 'specialRocks', 'solo-rocks');
  const botsN = h('span', { class: 'step-n', id: 'solo-bots-n', 'aria-live': 'polite' });
  const down = h('button', { type: 'button', class: 'btn step', id: 'solo-bots-down', title: 'Fewer computer players', 'aria-label': 'Fewer computer players', html: ICONS.minus, onclick: () => { c.bots = Math.max(1, c.bots - 1); refresh(); } });
  const up = h('button', { type: 'button', class: 'btn step', id: 'solo-bots-up', title: 'More computer players', 'aria-label': 'More computer players', html: ICONS.plus, onclick: () => { c.bots = Math.min(C.MAX_SEATS - 1, c.bots + 1); refresh(); } });
  const botsRow = h('div', { class: 'set-row', id: 'solo-bots' }, h('small', null, 'COMPUTER PLAYERS'), h('div', { class: 'stepper' }, down, botsN, up));
  const start = h('button', { type: 'button', class: 'btn wide big-action primary', id: 'solo-start', onclick: () => { saveSoloChoice(c); onStart({ ...c }); } }, 'START');
  const back = h('button', { type: 'button', class: 'btn sm solo-back', id: 'solo-back', title: 'Back', 'aria-label': 'Back to the menu', html: ICONS.back, onclick: () => onBack() });
  const el = h('div', { class: 'menu screen solo' },
    h('div', { class: 'solo-card panel' },
      h('div', { class: 'solo-head' }, back, h('h2', { class: 'solo-title' }, 'SOLO')),
      h('div', { class: 'solo-body' },
        h('div', { class: 'solo-world' }, h('small', { class: 'solo-label' }, 'WORLD'), world.el),
        h('div', { class: 'solo-side settings' }, botsRow, levelSeg.row, modeSeg.row, rocksSeg.row, start))));
  root.replaceChildren(el);

  function refresh() {
    world.update({ world: c.world, seed: c.worldSeed, seats: c.bots + 1, editable: true });
    setText(botsN, String(c.bots));
    down.disabled = c.bots <= 1;
    up.disabled = c.bots >= C.MAX_SEATS - 1;
    for (const s of [levelSeg, modeSeg, rocksSeg]) {
      s.buttons.forEach((b, k) => {
        const on = s.values[k] === c[s.key];
        setClass(b, 'on', on);
        b.setAttribute('aria-pressed', String(on));
      });
    }
  }
  refresh();
  return { el, choice: c };
}
