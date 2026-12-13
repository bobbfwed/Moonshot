// The player's own choices about the screen: the render scale (phones differ: some draw a sharp
// picture slowly, others need fewer pixels to keep 60 frames a second) and whether the screen is
// kept awake during a match. Kept in the player's browser (localStorage, key `moonshot.prefs`,
// quietly forgotten where storage is blocked), never in the game state: each player chooses for
// himself. Pure apart from the storage it is handed, so the tests run it in Node with a stand-in.
// Ported from "No Receipt No Mercy" src/ui/prefs.js (readPrefs, createPrefs, the shared prefs()).

export const PREFS_KEY = 'moonshot.prefs';

/** The render scales: let the game decide from the frame rate, always the sharpest, always the fewest pixels. */
export const RENDER_SCALES = ['auto', 'full', 'half'];

/** How the game comes. */
export const PREF_DEFAULTS = Object.freeze({
  renderScale: 'auto',
  wakeLock: true, // keep the screen awake during a match
});

/** Reads the saved choices, falling back to the defaults for anything missing or odd. */
export function readPrefs(store) {
  let raw = null;
  try { raw = JSON.parse((store && store.getItem(PREFS_KEY)) || 'null'); } catch { raw = null; }
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    renderScale: RENDER_SCALES.includes(o.renderScale) ? o.renderScale : PREF_DEFAULTS.renderScale,
    wakeLock: typeof o.wakeLock === 'boolean' ? o.wakeLock : PREF_DEFAULTS.wakeLock,
  };
}

/** Whether `v` is an allowed value for `key`. */
function allowed(key, v) {
  if (key === 'renderScale') return RENDER_SCALES.includes(v);
  if (key === 'wakeLock') return typeof v === 'boolean';
  return false;
}

/**
 * The choices, with a way to change them that saves at once and tells whoever is listening.
 * @param {{getItem: Function, setItem: Function}|null} [store] localStorage, or a stand-in
 * @returns {{get(key), set(key, v): boolean, on(fn): () => void, all(): Object}}
 */
export function createPrefs(store = defaultStore()) {
  let p = readPrefs(store);
  const listeners = new Set();
  function save() {
    try { if (store) store.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* not remembered, no harm */ }
    for (const fn of [...listeners]) fn(p);
  }
  return {
    get: (key) => p[key],
    /** Changes one choice; returns false (and changes nothing) for an unknown key or a bad value. */
    set(key, v) {
      if (!allowed(key, v)) return false;
      if (p[key] === v) return true;
      p = { ...p, [key]: v };
      save();
      return true;
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    all: () => p,
  };
}

function defaultStore() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

/** One set of choices for the whole page: the game and its settings panel share it. */
let shared = null;
export function prefs() {
  if (!shared) shared = createPrefs();
  return shared;
}
