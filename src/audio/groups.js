// The sound settings a player can change: the master volume, a level for each of the two groups of
// effects (game and interface), and a mute. How they are read from and written to the player's
// own browser (localStorage, key `moonshot.sound`). No audio code here, so the tests run it in Node
// and the settings panel can load it without starting any sound.
// Ported from "No Receipt No Mercy" src/audio/groups.js (clampLevel, readSettings, settingsToSave,
// setLevel, isOn), with Moonshot's two groups and a mute of its own instead of six groups.

export const SOUND_KEY = 'moonshot.sound';

/** The groups, in the order the settings panel lists them, with the words the player sees. */
export const GROUPS = [
  { key: 'game', label: 'GAME' },
  { key: 'interface', label: 'INTERFACE' },
];
export const GROUP_KEYS = GROUPS.map((g) => g.key);

/** The settings out of the box (the owner's numbers): quiet by default, nothing muted. */
export const DEFAULTS = Object.freeze({ master: 0.7, game: 1, interface: 0.6, muted: false });
/** Every key a level can be set for. */
export const LEVEL_KEYS = ['master', ...GROUP_KEYS];

/** A level from anything: a number clamped to 0..1, or null if it is not a number at all. */
export function clampLevel(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1, n));
}

/**
 * The settings from what was saved (the parsed JSON, or anything else, which gives the defaults).
 * Anything that is not a level or a true/false for the mute is ignored, key by key.
 */
export function readSettings(saved) {
  const s = { ...DEFAULTS };
  if (!saved || typeof saved !== 'object') return s;
  for (const k of LEVEL_KEYS) {
    const n = clampLevel(saved[k]);
    if (n !== null) s[k] = n;
  }
  if (typeof saved.muted === 'boolean') s.muted = saved.muted;
  return s;
}

/** What is written to the browser. */
export function settingsToSave(s) {
  const out = {};
  for (const k of LEVEL_KEYS) out[k] = s[k];
  out.muted = !!s.muted;
  return out;
}

/** Sets one level (clamped); returns false if the key or value is not one. */
export function setLevel(s, key, value) {
  if (!LEVEL_KEYS.includes(key)) return false;
  const n = clampLevel(value);
  if (n === null) return false;
  s[key] = n;
  return true;
}

/** True if this group can be heard at all: not muted, and its level and the master above 0. */
export function isOn(s, group) {
  if (s.muted || !(s.master > 0)) return false;
  return s[group] > 0;
}

/** The browser's storage, or null where it is blocked (a private window, a sandboxed frame). */
export function defaultStore() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

/** The settings saved in this browser, or the defaults if there are none or they cannot be read. */
export function loadSettings(store = defaultStore()) {
  try {
    const raw = store ? store.getItem(SOUND_KEY) : null;
    return readSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return readSettings(null); // storage blocked or corrupt: use the defaults
  }
}

/** Keeps the settings in this browser; quietly does nothing where storage is blocked. */
export function saveSettings(s, store = defaultStore()) {
  try { if (store) store.setItem(SOUND_KEY, JSON.stringify(settingsToSave(s))); } catch { /* not remembered, no harm */ }
}
