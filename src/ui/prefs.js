// The player's own choices about the screen: the render scale (phones differ: some draw a sharp
// picture slowly, others need fewer pixels to keep 60 frames a second), whether the screen is
// kept awake during a match, and the controls (0.0.07): a joystick on the screen or a tap on the
// planet to walk, and which side the joystick is on; and (0.0.09) whether a phone vibrates when you
// are hit or your rock hits, and whether the camera shakes when you are hit ('auto': not when the
// system asks for reduced motion); and (0.0.11) whether names float over the other players; and (0.1.00)
// whether the highlights play at the end of a round (off: from the winner straight to the standings). Kept in the player's browser (localStorage, key `moonshot.prefs`,
// quietly forgotten where storage is blocked), never in the game state: each player chooses for
// himself. Pure apart from the storage it is handed, so the tests run it in Node with a stand-in.
// Ported from "No Receipt No Mercy" src/ui/prefs.js (readPrefs, createPrefs, the shared prefs()).

export const PREFS_KEY = 'moonshot.prefs';

/** The render scales: let the game decide from the frame rate, always the sharpest, always the fewest pixels. */
export const RENDER_SCALES = ['auto', 'full', 'half'];

/** The control schemes: 'auto' picks the joystick on a touch screen and tap to walk otherwise. */
export const CONTROL_SCHEMES = ['auto', 'stick', 'tap'];
/** The joystick's side (the jump and catch buttons go on the other). */
export const STICK_SIDES = ['right', 'left'];
/** Screen shake: 'auto' shakes unless the system asks for reduced motion (0.0.09). */
export const SHAKE_CHOICES = ['auto', 'on', 'off'];

/** How the game comes. */
export const PREF_DEFAULTS = Object.freeze({
  renderScale: 'auto',
  wakeLock: true, // keep the screen awake during a match
  controls: 'auto',
  stickSide: 'right',
  vibrate: true,  // a short vibration when you are hit or your rock hits (where the browser can)
  shake: 'auto',  // the camera shakes when you are hit
  names: true,    // names over the other players (0.0.11)
  highlights: true, // the highlights at the end of a round (0.1.00)
});

/** Reads the saved choices, falling back to the defaults for anything missing or odd. */
export function readPrefs(store) {
  let raw = null;
  try { raw = JSON.parse((store && store.getItem(PREFS_KEY)) || 'null'); } catch { raw = null; }
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    renderScale: RENDER_SCALES.includes(o.renderScale) ? o.renderScale : PREF_DEFAULTS.renderScale,
    wakeLock: typeof o.wakeLock === 'boolean' ? o.wakeLock : PREF_DEFAULTS.wakeLock,
    controls: CONTROL_SCHEMES.includes(o.controls) ? o.controls : PREF_DEFAULTS.controls,
    stickSide: STICK_SIDES.includes(o.stickSide) ? o.stickSide : PREF_DEFAULTS.stickSide,
    vibrate: typeof o.vibrate === 'boolean' ? o.vibrate : PREF_DEFAULTS.vibrate,
    shake: SHAKE_CHOICES.includes(o.shake) ? o.shake : PREF_DEFAULTS.shake,
    names: typeof o.names === 'boolean' ? o.names : PREF_DEFAULTS.names,
    highlights: typeof o.highlights === 'boolean' ? o.highlights : PREF_DEFAULTS.highlights,
  };
}

/** Whether `v` is an allowed value for `key`. */
function allowed(key, v) {
  if (key === 'renderScale') return RENDER_SCALES.includes(v);
  if (key === 'wakeLock') return typeof v === 'boolean';
  if (key === 'controls') return CONTROL_SCHEMES.includes(v);
  if (key === 'stickSide') return STICK_SIDES.includes(v);
  if (key === 'vibrate') return typeof v === 'boolean';
  if (key === 'shake') return SHAKE_CHOICES.includes(v);
  if (key === 'names') return typeof v === 'boolean';
  if (key === 'highlights') return typeof v === 'boolean';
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

/**
 * The control scheme in use: the player's choice, or for 'auto' the joystick when the screen's
 * main input is touch (a coarse pointer that cannot hover), tap to walk otherwise.
 */
export function controlScheme(choice, touchFirst) {
  if (choice === 'stick' || choice === 'tap') return choice;
  return touchFirst ? 'stick' : 'tap';
}

/** True when the page's main input is a finger (a coarse pointer with no hover). */
export function touchFirst() {
  try { return matchMedia('(pointer: coarse) and (hover: none)').matches; } catch { return false; }
}

/** Whether the camera shakes: the choice, or for 'auto' yes unless the system asks for reduced motion. */
export function shakeOn(choice, reduced) {
  if (choice === 'on' || choice === 'off') return choice === 'on';
  return !reduced;
}

/** True when the system asks for reduced motion. */
export function reducedMotion() {
  try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

/** True when this browser can vibrate (a phone's, mostly). */
export function canVibrate() {
  try { return typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'; } catch { return false; }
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
