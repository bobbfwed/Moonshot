// The first-game coach (0.0.09): in a player's first solo game the two basic gestures are shown as
// moving pictures, never as text, one at a time:
//   1. throw   a ghost fingertip (a pointer mark with a mouse) beside the player drags back and lets
//              go, with a ghost fill rising on the power gauge; until his first throw.
//   2. walk    the joystick pulses with a ghost thumb pushing it (or, with tap to walk, a ghost
//              fingertip taps the ground beside him); until his first walk.
//   3. orbit   after three throws: the gauge's ORBIT mark pulses once, and a dotted ring runs round
//              the world from him the way he faces (drawn by the renderer); until a throw within 10%
//              of ring speed, or 30 s of it.
// Never during the countdown (only in play, while he is in, nothing open over the game), and never
// over the player: the pictures sit beside him. A small x dismisses the coach for good. Once done
// or dismissed it is remembered in this browser (`moonshot.coached`); the settings can bring it back.
//
//   createCoachLogic({ onDone })   the steps (pure: no page, tested in Node)
//   createCoachView(root, { gauge, stick, onDismiss })   the pictures (the page)
//   coachDone(store) / setCoachDone(store, done)          the remembered flag (every access in try/catch)

export const COACH = Object.freeze({
  KEY: 'moonshot.coached',
  ORBIT_AFTER: 3,           // throws before the orbit step
  ORBIT_FOR: 30,            // s the orbit step shows at most
  RING_NEAR: 0.1,           // a throw within this share of ring speed ends it
  DRAG_PX: 110,             // the ghost's drag, on the screen
  CYCLE: 2.4,               // s of one ghost gesture (drag, let go, rest)
});

/** True if this browser has been coached (or dismissed the coach). */
export function coachDone(store = defaultStore()) {
  try { return !!store && store.getItem(COACH.KEY) === '1'; } catch { return false; }
}
/** Remembers (or forgets) that this browser has been coached. */
export function setCoachDone(store = defaultStore(), done = true) {
  try { if (!store) return; if (done) store.setItem(COACH.KEY, '1'); else store.removeItem(COACH.KEY); } catch { /* not remembered, no harm */ }
}
function defaultStore() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

/**
 * The coach's steps. Tell it each throw (with its speed and the world's ring speed) and the first
 * walk; update(dt, canShow) returns the step to show now ('throw', 'walk', 'orbit' or '').
 */
export function createCoachLogic({ onDone = null } = {}) {
  const s = { step: 'throw', throws: 0, walked: false, orbitT: 0, done: false };
  const finish = () => { if (s.done) return; s.done = true; s.step = 'done'; if (onDone) onDone(); };
  return {
    state: s,
    get done() { return s.done; },
    /** A throw of the player's: `speed` (u/s) against the world's `ring` speed. */
    thrown(speed, ring) {
      if (s.done) return;
      if (s.step === 'orbit' && ring > 0 && Math.abs(speed - ring) <= COACH.RING_NEAR * ring) { finish(); return; }
      s.throws++;
    },
    /** The player walked (the stick, the keys or a tap). */
    walked() { s.walked = true; },
    /** Moves on; `canShow`: in play, in, nothing over the game. Returns the step to show. */
    update(dt, canShow) {
      if (s.done) return '';
      if (s.step === 'throw' && s.throws > 0) s.step = 'walk';
      if (s.step === 'walk' && s.walked) s.step = 'wait';
      if (s.step === 'wait' && s.throws >= COACH.ORBIT_AFTER) s.step = 'orbit';
      if (!canShow) return '';
      if (s.step === 'orbit') {
        s.orbitT += dt;
        if (s.orbitT >= COACH.ORBIT_FOR) { finish(); return ''; }
      }
      return s.step === 'wait' ? '' : s.step;
    },
    /** The x: gone for good. */
    dismiss() { finish(); },
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(SVG_NS, tag); for (const k of Object.keys(attrs)) e.setAttribute(k, attrs[k]); return e; };
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * The coach's pictures inside the HUD `root`: a layer over the view (taking no input but its x),
 * and classes on the power gauge and the joystick (`gauge`, `stick`: the HUD's elements; the gauge
 * has a ghost fill `.g-ghost`, the stick a ghost knob `.stick-ghost`).
 * update(step, f) each frame: f = { x, y (the player's body on the screen), size (his height in
 * px), feet (his feet's y), w, h (the screen), scheme ('stick' | 'tap'), mouse (a pointer mark, not a fingertip),
 * side (1: the ghost to his right, -1: to his left, where the screen is clearer), t }. The x sits above his head.
 */
export function createCoachView(root, { gauge, stick, onDismiss }) {
  const layer = document.createElement('div');
  layer.id = 'coach';
  layer.className = 'hidden';
  layer.setAttribute('aria-hidden', 'true');
  const svg = svgEl('svg', { class: 'coach-svg' });
  const line = svgEl('line', { class: 'c-line', x1: 0, y1: 0, x2: 0, y2: 0 });
  const origin = svgEl('circle', { class: 'c-origin', cx: 0, cy: 0, r: 7 });
  const ripple = svgEl('circle', { class: 'c-ripple', cx: 0, cy: 0, r: 0 });
  const finger = svgEl('g', { class: 'c-finger' });
  finger.append(svgEl('circle', { class: 'c-tip', cx: 0, cy: 0, r: 13 }), svgEl('circle', { class: 'c-core', cx: 0, cy: 0, r: 4 }));
  const pointer = svgEl('path', { class: 'c-pointer', d: 'M0 0 L0 19 L5 14.5 L8.5 22 L11.5 20.6 L8 13.3 L14.5 13.3 Z' });
  svg.append(line, origin, ripple, finger, pointer);
  const x = document.createElement('button');
  x.type = 'button';
  x.id = 'coach-x';
  x.className = 'btn';
  x.title = 'hide the coach';
  x.setAttribute('aria-label', 'hide the coach for good');
  x.innerHTML = '<svg viewBox="0 0 24 24" class="ico"><path d="M7 7l10 10M17 7L7 17"></path></svg>';
  x.addEventListener('click', (e) => { e.stopPropagation(); onDismiss(); });
  x.addEventListener('pointerdown', (e) => e.stopPropagation());
  layer.append(svg, x);
  root.append(layer);
  const ghost = gauge ? gauge.querySelector('.g-ghost') : null;

  let shown = '';
  const last = { fx: NaN, fy: NaN, xx: NaN, xy: NaN, sc: NaN, a: NaN, node: null, g: NaN };
  /** Sets an attribute only when its rounded value changed (the frame loop writes, and makes, nothing otherwise). */
  const put = (el, k, v) => {
    const n = r1(v);
    const c = el.__c || (el.__c = {});
    if (c[k] === n) return;
    c[k] = n;
    el.setAttribute(k, String(n));
  };

  function show(step) {
    if (step === shown) return;
    shown = step;
    layer.className = step ? `step-${step}` : 'hidden';
    if (gauge) { gauge.classList.toggle('coach-throw', step === 'throw'); gauge.classList.toggle('coach-orbit', step === 'orbit'); }
    if (stick) stick.classList.toggle('coach', step === 'walk');
  }

  /**
   * The x just above the player's head (kept on the screen): the one place clear of the scoreboard, the feed
   * and the controls at every size and layout (beside him it met the scoreboard or the feed at 640x360).
   */
  function placeX(f) {
    const xx = Math.min(f.w - 120, Math.max(120, f.x));
    const xy = Math.min(f.h - 140, Math.max(96, f.y - f.size / 2 - 26));
    if (!(Math.abs(xx - last.xx) <= 0.5 && Math.abs(xy - last.xy) <= 0.5)) { last.xx = xx; last.xy = xy; x.style.transform = `translate(${Math.round(xx - 18)}px, ${Math.round(xy - 18)}px)`; }
  }

  function update(step, f) {
    show(step);
    if (!step) return;
    placeX(f);
    const mouse = !!f.mouse;
    finger.style.display = mouse ? 'none' : '';
    pointer.style.display = mouse ? '' : 'none';
    const ph = (f.t % COACH.CYCLE) / COACH.CYCLE;
    const side = f.side < 0 ? -1 : 1;
    if (step === 'throw') {
      // Beside the player, a drag back (down the screen) and a release; the gauge's ghost fill follows.
      const sx = f.x + side * Math.max(56, f.size * 1.3), sy = f.y;
      const pull = Math.min(COACH.DRAG_PX, f.h - 90 - sy);
      const k = ph < 0.12 ? 0 : ph < 0.62 ? (ph - 0.12) / 0.5 : 1;
      const ease = k * k * (3 - 2 * k);
      const cx = sx - side * 8 * ease, cy = sy + pull * ease;
      const on = ph < 0.72;
      put(line, 'x1', sx); put(line, 'y1', sy); put(line, 'x2', cx); put(line, 'y2', cy);
      put(origin, 'cx', sx); put(origin, 'cy', sy);
      line.style.opacity = on && k > 0 ? '0.75' : '0';
      origin.style.opacity = on ? '0.8' : '0';
      moveGhost(cx, cy, on ? (ph < 0.62 ? 1 : 1 - (ph - 0.62) / 0.1) : 0, mouse);
      ripple.style.opacity = '0';
      const g = on ? Math.round(ease * 62) : 0;
      if (ghost && g !== last.g) { last.g = g; ghost.style.height = `${g}%`; }
    } else if (step === 'walk' && f.scheme === 'tap') {
      // A tap on the ground beside him: the fingertip comes down, a ripple, and it lifts.
      const tx = f.x + side * Math.max(70, f.size * 1.7), ty = Math.min(f.h - 80, f.feet + f.size * 0.35);
      const press = ph > 0.35 && ph < 0.5;
      moveGhost(tx, ty - (press ? 0 : 6), ph < 0.75 ? 1 : 0, mouse, press ? 0.85 : 1);
      line.style.opacity = '0'; origin.style.opacity = '0';
      const rk = ph < 0.4 ? -1 : (ph - 0.4) / 0.45;
      put(ripple, 'cx', tx); put(ripple, 'cy', ty);
      put(ripple, 'r', rk < 0 ? 0 : 6 + 26 * rk);
      ripple.style.opacity = rk < 0 || rk > 1 ? '0' : String(r1(0.9 * (1 - rk)));
    } else {
      // The stick pulses (its own class), and the orbit step is the gauge and the renderer's ring.
      finger.style.display = 'none'; pointer.style.display = 'none';
      line.style.opacity = '0'; origin.style.opacity = '0'; ripple.style.opacity = '0';
    }
  }

  function moveGhost(cx, cy, alpha, mouse, scale = 1) {
    const node = mouse ? pointer : finger;
    if (node !== last.node) { last.node = node; last.fx = NaN; last.a = NaN; }
    if (!(Math.abs(cx - last.fx) <= 0.2 && Math.abs(cy - last.fy) <= 0.2) || scale !== last.sc) {
      last.fx = cx; last.fy = cy; last.sc = scale;
      node.setAttribute('transform', `translate(${r1(cx)} ${r1(cy)})${scale !== 1 ? ` scale(${scale})` : ''}`);
    }
    const a = r1(Math.max(0, Math.min(1, alpha)) * 0.85);
    if (a !== last.a) { last.a = a; node.style.opacity = String(a); }
  }

  return { update, el: layer, button: x, get shown() { return shown; } };
}
