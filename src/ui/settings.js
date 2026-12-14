// The settings panel, over everything: sound (master, game and interface volumes, each slider
// playing a short sample when let go, and the mute), the controls (a joystick or a tap on the
// planet to walk, and the joystick's side), feedback (0.0.09: vibration where the browser can,
// the camera's shake when you are hit, and bringing back the first-game coach), graphics (the render
// scale; 0.0.11: the names over other players; 0.1.00: the highlights at a round's end), the screen kept awake during a match, and the game's version with a link to the project page. Opened from the
// gear on the menu, in the lobby and in the game menu; closed by its own button, Escape, or a tap
// outside it. Every change takes effect at once and is kept in this browser (src/audio/groups.js,
// src/ui/prefs.js).
// The sliders follow "No Receipt No Mercy" src/ui/hud.js createSoundMenu (the row of label, slider
// and value; set while dragging, a sample on release); the panel itself is Moonshot's own.
// Only this file's own icons go in as markup; every other text with textContent.
import { h, setText, setClass } from './dom.js';
import { GROUPS } from '../audio/groups.js';
import { RENDER_SCALES, controlScheme, touchFirst, shakeOn, reducedMotion, canVibrate } from './prefs.js';
import { versionText } from '../version.js';

export const PROJECT_URL = 'https://github.com/bobbfwed/Moonshot';

/** Icons other screens use for the gear and the mute button. */
export const SETTINGS_ICONS = {
  gear: '<svg viewBox="0 0 24 24" class="ico"><path class="join" d="M18.4 10.6L20.9 10.8L20.9 13.2L18.4 13.4L17.6 15.6L19.2 17.4L17.4 19.2L15.6 17.6L13.4 18.4L13.2 20.9L10.8 20.9L10.6 18.4L8.4 17.6L6.6 19.2L4.8 17.4L6.4 15.6L5.6 13.4L3.1 13.2L3.1 10.8L5.6 10.6L6.4 8.4L4.8 6.6L6.6 4.8L8.4 6.4L10.6 5.6L10.8 3.1L13.2 3.1L13.4 5.6L15.6 6.4L17.4 4.8L19.2 6.6L17.6 8.4Z"></path><circle cx="12" cy="12" r="3"></circle></svg>',
  sound: '<svg viewBox="0 0 24 24" class="ico ico-sound"><path class="join" d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"></path><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4"></path></svg>',
  muted: '<svg viewBox="0 0 24 24" class="ico ico-muted"><path class="join" d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"></path><path d="M15.5 9.5l5 5M20.5 9.5l-5 5"></path></svg>',
  close: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
  out: '<svg viewBox="0 0 24 24" class="ico"><path d="M14 5h5v5M19 5l-8 8" class="join"></path><path d="M17 14v5H5V7h5"></path></svg>',
};

const SCALE_WORDS = { auto: 'AUTO', full: 'FULL', half: 'HALF' };
const SCALE_TIPS = {
  auto: 'Sharper when the frame rate allows, fewer pixels when it drops',
  full: 'Always the sharpest picture this screen can show',
  half: 'Fewer pixels on a sharp phone screen: smoother on a slow phone',
};

/**
 * @param {HTMLElement} root
 * @param {Object} o
 * @param {Object|null} o.sound      src/audio/sound.js, or null if sound could not start
 * @param {Object} o.prefs           src/ui/prefs.js prefs()
 * @param {boolean} o.wakeAvailable  the browser can keep the screen on
 * @param {Function} [o.coachAgain] brings back the first-game coach (0.0.09)
 * @returns {{ el, open(), close(), refresh(), isOpen: boolean }}
 */
export function createSettings(root, { sound, prefs, wakeAvailable, coachAgain = null }) {
  let isOpen = false;
  let opener = null;

  // ---- Sound -----------------------------------------------------------------------------------
  const sync = [];
  const seg = (label, values, words, onPick, tips = null) => {
    const buttons = values.map((v) => h('button', {
      type: 'button', class: 'seg-btn', 'data-sound': 'toggle', title: tips ? tips[v] : null, onclick: () => onPick(v),
    }, words[String(v)]));
    const row = h('div', { class: 'set-line' }, h('span', { class: 'set-name' }, label), h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons));
    const show = (cur) => buttons.forEach((b, i) => {
      setClass(b, 'on', values[i] === cur);
      b.setAttribute('aria-pressed', String(values[i] === cur));
    });
    return { row, show };
  };

  let soundBox = null;
  if (sound) {
    const mute = seg('SOUND', [false, true], { false: 'ON', true: 'MUTED' }, (m) => {
      sound.setMuted(m);
      if (!m) sound.preview('master');
    });
    sync.push(() => mute.show(!!sound.get('muted')));
    const sliderRow = ({ key, label }) => {
      const id = `set-vol-${key}`;
      const slider = h('input', { type: 'range', id, class: 'set-slider', min: '0', max: '100', step: '5', 'aria-label': `${label} volume` });
      const val = h('span', { class: 'set-val', 'aria-hidden': 'true' });
      slider.addEventListener('input', () => { sound.unlock(); sound.set(key, Number(slider.value) / 100); });
      // Let go (or a key press): one short sample, at the new level.
      slider.addEventListener('change', () => sound.preview(key));
      const row = h('div', { class: 'set-line set-vol' }, h('label', { class: 'set-name', for: id }, label), slider, val);
      sync.push(() => {
        const n = Math.round((Number(sound.get(key)) || 0) * 100);
        if (slider.value !== String(n)) slider.value = String(n);
        slider.setAttribute('aria-valuetext', `${n}%`);
        setText(val, `${n}%`);
        slider.style.setProperty('--v', `${n}%`);
        setClass(row, 'is-off', !!sound.get('muted'));
      });
      return row;
    };
    soundBox = h('div', { class: 'set-group', id: 'set-audio' }, h('small', null, 'AUDIO'), mute.row,
      sliderRow({ key: 'master', label: 'MASTER' }), GROUPS.map(sliderRow));
  }

  // ---- Graphics and screen -------------------------------------------------------------------------
  const scale = seg('RENDER SCALE', RENDER_SCALES, SCALE_WORDS, (v) => prefs.set('renderScale', v), SCALE_TIPS);
  sync.push(() => scale.show(prefs.get('renderScale')));
  const wake = seg('KEEP AWAKE', [true, false], { true: 'ON', false: 'OFF' }, (v) => prefs.set('wakeLock', v));
  sync.push(() => wake.show(prefs.get('wakeLock')));
  // Controls: the scheme in use is shown chosen (the default follows the screen: see prefs.js).
  const controls = seg('CONTROLS', ['stick', 'tap'], { stick: 'JOYSTICK', tap: 'TAP TO WALK' }, (v) => prefs.set('controls', v),
    { stick: 'Walk with a stick on the screen; drag anywhere else to throw', tap: 'Tap the planet to walk there; drag to throw' });
  sync.push(() => controls.show(controlScheme(prefs.get('controls'), touchFirst())));
  const side = seg('STICK SIDE', ['left', 'right'], { left: 'LEFT', right: 'RIGHT' }, (v) => prefs.set('stickSide', v),
    { left: 'For the left hand: the joystick on the left, jump and catch on the right (with tap to walk, jump and catch on the left)', right: 'The joystick on the right, jump and catch on the left (with tap to walk, jump and catch on the right)' });
  sync.push(() => side.show(prefs.get('stickSide')));
  // Feedback (0.0.09): vibration only where the browser can; the shake's default follows the system's reduced motion.
  const vib = canVibrate() ? seg('VIBRATION', [true, false], { true: 'ON', false: 'OFF' }, (v) => prefs.set('vibrate', v), { true: 'A short buzz when you are hit or your rock hits', false: 'No vibration' }) : null;
  if (vib) sync.push(() => vib.show(prefs.get('vibrate')));
  // Names over the other players (0.0.11): shown only while a player is truly in sight (src/ui/names.js).
  const names = seg('PLAYER NAMES', [true, false], { true: 'ON', false: 'OFF' }, (v) => prefs.set('names', v),
    { true: 'A name over each other player you can see', false: 'No names over players' });
  sync.push(() => names.show(prefs.get('names')));
  // The highlights at the end of a round (0.1.00): off goes from the winner straight to the standings.
  const highlights = seg('HIGHLIGHTS', [true, false], { true: 'ON', false: 'OFF' }, (v) => prefs.set('highlights', v),
    { true: 'The best moments of the round, replayed at its end', false: 'From the winner straight to the standings' });
  sync.push(() => highlights.show(prefs.get('highlights')));
  const shake = seg('SCREEN SHAKE', ['on', 'off'], { on: 'ON', off: 'OFF' }, (v) => prefs.set('shake', v), { on: 'The view jolts when you are hit', off: 'The view stays still' });
  sync.push(() => shake.show(shakeOn(prefs.get('shake'), reducedMotion()) ? 'on' : 'off'));
  let coachNote = null;
  const coachBtn = h('button', { type: 'button', class: 'btn wide set-coach', id: 'set-coach', title: 'The moving pictures of the first game, once more', onclick: () => { if (coachAgain) coachAgain(); setText(coachNote, 'ON'); } }, 'SHOW THE COACH AGAIN');
  coachNote = h('span', { class: 'set-val' });
  const coachRow = h('div', { class: 'set-line' }, coachBtn, coachNote);
  const wakeNote = h('p', { class: 'set-note' }, wakeAvailable ? 'The screen stays on during a match.' : 'The screen stays on during a match where the browser allows it (this one does not).');

  // ---- The panel ------------------------------------------------------------------------------------
  const closeBtn = h('button', { type: 'button', class: 'btn sm set-close', id: 'settings-close', title: 'Close (Esc)', 'aria-label': 'Close the settings', html: SETTINGS_ICONS.close });
  const link = h('a', { class: 'set-link', href: PROJECT_URL, target: '_blank', rel: 'noopener noreferrer', html: SETTINGS_ICONS.out });
  link.prepend(h('span', null, 'PROJECT PAGE'));
  const card = h('section', { class: 'settings-card panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' },
    h('header', { class: 'set-head' }, h('span', { class: 'set-title' }, 'SETTINGS'), closeBtn),
    h('div', { class: 'set-body' },
      soundBox,
      h('div', { class: 'set-group', id: 'set-controls' }, h('small', null, 'CONTROLS'), controls.row, side.row),
      h('div', { class: 'set-group', id: 'set-feel' }, h('small', null, 'FEEDBACK'), vib ? vib.row : null, shake.row, coachRow),
      h('div', { class: 'set-group', id: 'set-graphics' }, h('small', null, 'GRAPHICS'), scale.row, names.row, highlights.row),
      h('div', { class: 'set-group', id: 'set-screen' }, h('small', null, 'SCREEN'), wake.row, wakeNote)),
    h('footer', { class: 'set-foot' }, h('span', { class: 'set-version' }, `v${versionText()}`), link));
  const el = h('div', { class: 'settings-shade hidden', id: 'settings' }, card);
  root.append(el);

  function refresh() { for (const f of sync) f(); }

  function open() {
    if (isOpen) return;
    isOpen = true;
    opener = document.activeElement;
    refresh();
    setClass(el, 'hidden', false);
    // Keys go to the panel (so the game's keys do not walk the player behind it).
    closeBtn.focus({ preventScroll: true });
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    setClass(el, 'hidden', true);
    if (card.contains(document.activeElement)) document.activeElement.blur();
    if (opener && opener.isConnected && typeof opener.focus === 'function' && !matchMedia('(pointer: coarse)').matches) opener.focus({ preventScroll: true });
    opener = null;
  }

  closeBtn.addEventListener('click', close);
  // A tap outside the card closes it (the shade covers the whole screen).
  el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); });
  // Keys and taps inside stay inside: the game behind never sees them.
  card.addEventListener('keydown', (e) => e.stopPropagation());
  card.addEventListener('keyup', (e) => e.stopPropagation());
  // Escape closes it wherever the focus is, and goes no further (it would cancel a throw or close
  // the game menu too).
  addEventListener('keydown', (e) => {
    if (!isOpen || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }, true);
  if (sound) sound.onChange(() => { if (isOpen) refresh(); });
  prefs.on(() => { if (isOpen) refresh(); });

  return { el, open, close, refresh, get isOpen() { return isOpen; } };
}
