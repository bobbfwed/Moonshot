// Pointer and keyboard input, turned into the player's commands. One finger or a mouse:
//   tap          walk there
//   drag         pull back like a slingshot; release to throw (length = power)
//   WASD/arrows  walk;  Q/E turn the view;  Esc cancels a throw
// The details here were hard won in the toy and are kept: tap versus drag is decided from the
// total distance moved, both while moving and again on release (a release with no move event in
// between, from a busy frame, is still a drag); move/up/cancel are listened for on the window,
// so they are never lost when the pointer crosses the HUD; and a second finger is ignored.
// A quick press that never got as far as a throw can go (DRAG_CANCEL) is a tap too: a hurried
// thumb often slides a few pixels, and that used to be taken as a cancelled throw, so the walk was
// lost (and, holding a rock, the walk under way stopped). A drag starts aiming, and stops a walk,
// only once it is long enough to throw.
// The drag-to-power mapping is non-linear with a sticky detent at ring speed.
import { C, CIRCULAR_SPEED } from '../sim/index.js';

/** Input tuning (pixels are CSS pixels). */
export const INPUT = Object.freeze({
  TAP_SLOP: 8,              // px: more movement than this makes a drag...
  TAP_MAX_MS: 280,          // ...unless the press was this short and never reached DRAG_CANCEL: a tap
  DRAG_CANCEL: 26,          // px: shorter drags cancel the throw
  DRAG_FULL_FRAC: 0.5,      // drag length for full power, as a fraction of min(w, h)
  DRAG_FULL_MIN: 130,
  DRAG_FULL_MAX: 340,
  // Power curve: share of the usable drag given to each speed band. 2.5-6.5 u/s gets 30%, the
  // interesting 6.5-8.5 band 40%, 8.5-12 the last 30%.
  POWER_KNOTS: [[0, 2.5], [0.3, 6.5], [0.7, 8.5], [1, 12]],
  DETENT_PX: 7,             // half-width (px of drag) of the sticky zone at ring speed
  KEY_WALK_AHEAD: 2.5,      // units ahead a held walking key aims at
  KEY_WALK_EVERY: 0.15,     // s between walk commands while a key is held
});

const KN = INPUT.POWER_KNOTS;

/** Position along the power curve (0..1) to speed. */
function speedFromU(u) {
  u = Math.max(0, Math.min(1, u));
  for (let i = 1; i < KN.length; i++) {
    if (u <= KN[i][0]) {
      const a = KN[i - 1], b = KN[i];
      return a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0]);
    }
  }
  return KN[KN.length - 1][1];
}

/** Speed to position along the power curve (0..1). */
function uFromSpeed(v) {
  v = Math.max(KN[0][1], Math.min(KN[KN.length - 1][1], v));
  for (let i = 1; i < KN.length; i++) {
    if (v <= KN[i][1]) {
      const a = KN[i - 1], b = KN[i];
      return a[0] + (b[0] - a[0]) * (v - a[1]) / (b[1] - a[1]);
    }
  }
  return 1;
}

/**
 * Wires input to a canvas. `actions` is what the game does with it:
 *   canAct()            true while you may walk and throw
 *   myU()               your feet (unit vector), or null
 *   carried()           rocks in your hand
 *   walk(target) / stop() / aim(dir) / throwRock(dir, speed) / cancelAim()
 *   noRock()            a drag with nothing to throw (show why)
 *   key(code, event)    any other key press (pause, help, restart)
 * `render` gives the screen geometry (dragToDir, pickSurface, cam).
 * Returns the input state the HUD draws, and dispose() to remove every listener.
 */
export function createInput({ canvas, render, actions }) {
  const ptr = { id: null, x0: 0, y0: 0, x: 0, y: 0, dragging: false, cancelled: false, t0: 0, maxLen: 0, noRock: false, flashed: false };
  const aim = { active: false, dir: [0, 0, 1], speed: 0, len: 0, valid: false, detent: false };
  const power = { usable: 200, curve: 186, ringPx: 0, detent: INPUT.DETENT_PX };
  const keys = Object.create(null);
  const kb = { walking: false, nextSend: 0, dir: [0, 0, 0], target: [0, 0, 0] };
  const listeners = [];
  let turnButton = 0;
  /** True while a tap-walk's marker should show. */
  const state = { ptr, aim, power, showMarker: false, gaugeFrac, turn };

  /** Adds a listener and remembers it for dispose(). */
  const listen = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); listeners.push([target, type, fn, opts]); };

  /** Lays out the power curve for a screen size (drag length for full power). */
  function layout(w, h) {
    const full = Math.max(INPUT.DRAG_FULL_MIN, Math.min(INPUT.DRAG_FULL_MAX, INPUT.DRAG_FULL_FRAC * Math.min(w, h)));
    power.usable = full - INPUT.DRAG_CANCEL;
    power.curve = power.usable - 2 * power.detent;
    power.ringPx = uFromSpeed(CIRCULAR_SPEED) * power.curve;
  }

  /** Drag length (px) to throw speed; sets aim.detent when inside the ring detent. */
  function speedFromDrag(len) {
    const px = Math.max(0, Math.min(power.usable, len - INPUT.DRAG_CANCEL));
    aim.detent = false;
    if (px < power.ringPx) return speedFromU(px / power.curve);
    if (px <= power.ringPx + 2 * power.detent) { aim.detent = true; return CIRCULAR_SPEED; }
    return speedFromU((px - 2 * power.detent) / power.curve);
  }

  /** Speed to position along the gauge (0..1), in drag space so the gauge shows the thumb's travel. */
  function gaugeFrac(v) {
    const px = uFromSpeed(v) * power.curve + (v > CIRCULAR_SPEED ? 2 * power.detent : (v === CIRCULAR_SPEED ? power.detent : 0));
    return px / power.usable;
  }

  /** Works out the aim (direction and speed) from the drag so far. */
  function computeAim() {
    const u = actions.myU();
    const dx = ptr.x - ptr.x0, dy = ptr.y - ptr.y0;
    aim.len = Math.hypot(dx, dy);
    aim.speed = speedFromDrag(aim.len);
    aim.valid = aim.len >= INPUT.DRAG_CANCEL && !!u;
    if (aim.valid) render.dragToDir(u, dx, dy, aim.dir);
  }

  /**
   * A drag has begun: aim if you hold a rock (the aim is sent, and stops any walk, once the drag is
   * long enough to throw); with no rock, say why not once the drag is that long.
   */
  function startAim() {
    if (!actions.canAct()) return;
    if (actions.carried() <= 0) { ptr.noRock = true; noRockOnce(); return; }
    aim.active = true;
    state.showMarker = false;
    computeAim();
    if (aim.valid) actions.aim(aim.dir);
  }

  /** The 'no rock' signal, once per press, when the drag has got as long as a throw. */
  function noRockOnce() {
    if (ptr.noRock && !ptr.flashed && Math.hypot(ptr.x - ptr.x0, ptr.y - ptr.y0) >= INPUT.DRAG_CANCEL) {
      ptr.flashed = true;
      actions.noRock();
    }
  }

  /** Drops the current aim (Esc, a lost pointer, pause). */
  function cancelAim() {
    if (aim.active) actions.cancelAim();
    aim.active = false;
    aim.valid = false;
    if (ptr.id !== null) ptr.cancelled = true;
  }

  /** Release: throw if the drag was long enough, else cancel. */
  function releaseThrow() {
    computeAim();
    if (aim.valid && actions.canAct()) actions.throwRock(aim.dir, aim.speed);
    else actions.cancelAim();
  }

  /** Tap: walk to the surface point under the finger. */
  function tapWalk(x, y) {
    if (!actions.canAct()) return;
    const t = [0, 0, 0];
    if (render.pickSurface(x, y, t)) {
      actions.walk(t);
      state.showMarker = true;
    }
  }

  // Pointer handling. A press starts on the canvas (HUD buttons sit above it and keep their own
  // events). Move/up/cancel are listened for on the window, so they are never lost if capture
  // fails or the pointer crosses the HUD.
  function onPointerDown(e) {
    if (ptr.id !== null) {
      // A second finger is ignored; the same pointer pressing again means its release was lost
      // (window blur, etc.): start over instead of sticking.
      if (e.pointerId !== ptr.id && e.pointerType !== 'mouse') return;
      cancelAim();
    }
    ptr.id = e.pointerId;
    ptr.x0 = ptr.x = e.clientX; ptr.y0 = ptr.y = e.clientY;
    ptr.dragging = false; ptr.cancelled = false;
    ptr.t0 = e.timeStamp; ptr.maxLen = 0; ptr.noRock = false; ptr.flashed = false;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* window listeners cover it */ }
    e.preventDefault();
  }
  /** Tracks the pointer; becomes a drag past TAP_SLOP. */
  function trackDrag(x, y) {
    ptr.x = x; ptr.y = y;
    ptr.maxLen = Math.max(ptr.maxLen, Math.hypot(ptr.x - ptr.x0, ptr.y - ptr.y0));
    if (!ptr.dragging && Math.hypot(ptr.x - ptr.x0, ptr.y - ptr.y0) > INPUT.TAP_SLOP) {
      ptr.dragging = true;
      startAim();
    }
  }
  function onPointerMove(e) {
    if (e.pointerId !== ptr.id) return;
    trackDrag(e.clientX, e.clientY);
    if (aim.active) { computeAim(); if (aim.valid) actions.aim(aim.dir); }
    else if (ptr.noRock) noRockOnce();
    if (e.cancelable) e.preventDefault();
  }
  function onPointerUp(e) {
    if (e.pointerId !== ptr.id) return;
    trackDrag(e.clientX, e.clientY);   // decides drag vs tap from the release point too
    const quick = e.timeStamp - ptr.t0 < INPUT.TAP_MAX_MS && ptr.maxLen < INPUT.DRAG_CANCEL;
    if (!ptr.dragging || (quick && !ptr.cancelled)) {
      // A tap (or a quick slip that never reached a throw): an aim it began never went out, so
      // there is nothing to take back; the walk replaces it.
      if (aim.active && aim.valid) actions.cancelAim();
      aim.active = false;
      tapWalk(ptr.x0, ptr.y0);
    } else if (aim.active && !ptr.cancelled) releaseThrow();
    else if (ptr.noRock) noRockOnce();
    aim.active = false; aim.valid = false;
    endPointer(e);
  }
  function onPointerCancel(e) {
    if (e.pointerId !== ptr.id) return;
    cancelAim();
    endPointer(e);
  }
  function endPointer(e) {
    try { if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    ptr.id = null; ptr.dragging = false; ptr.cancelled = false;
  }
  listen(canvas, 'pointerdown', onPointerDown);
  listen(window, 'pointermove', onPointerMove, { passive: false });
  listen(window, 'pointerup', onPointerUp);
  listen(window, 'pointercancel', onPointerCancel);
  listen(canvas, 'contextmenu', (e) => e.preventDefault());
  // Block pinch/scroll gestures that some browsers still start on the page.
  listen(document, 'gesturestart', (e) => e.preventDefault());
  listen(document, 'touchmove', (e) => { if (e.target === canvas) e.preventDefault(); }, { passive: false });

  listen(window, 'keydown', (e) => {
    // Typing in a text field (the chat, the menu) is not playing.
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    keys[e.code] = true;
    if (e.code === 'Escape') cancelAim();
    actions.key(e.code, e);
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  });
  listen(window, 'keyup', (e) => { keys[e.code] = false; });
  listen(window, 'blur', () => { for (const k in keys) keys[k] = false; turnButton = 0; });

  /** Camera turn this frame: -1, 0 or 1 (keys and the on-screen buttons). */
  function turn() {
    let t = turnButton;
    if (keys.KeyQ) t += 1;
    if (keys.KeyE) t -= 1;
    return t;
  }

  /** Makes a button turn the view while held. */
  function holdTurn(btn, dir) {
    const off = () => { if (turnButton === dir) turnButton = 0; };
    listen(btn, 'pointerdown', (e) => { turnButton = dir; e.preventDefault(); });
    listen(btn, 'pointerup', off);
    listen(btn, 'pointerleave', off);
    listen(btn, 'pointercancel', off);
  }

  /** Keyboard walking: a held key walks toward a point a little ahead, refreshed while held. */
  function update(timeS) {
    const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
    const r = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
    const u = actions.myU();
    if ((f === 0 && r === 0) || aim.active || !u || !actions.canAct()) {
      if (kb.walking) { kb.walking = false; actions.stop(); }
      return;
    }
    const fw = render.cam.fwd, up = render.cam.up;
    // Right = forward x up.
    const rx = fw.y * up.z - fw.z * up.y, ry = fw.z * up.x - fw.x * up.z, rz = fw.x * up.y - fw.y * up.x;
    const dx = fw.x * f + rx * r, dy = fw.y * f + ry * r, dz = fw.z * f + rz * r;
    const changed = Math.abs(dx - kb.dir[0]) + Math.abs(dy - kb.dir[1]) + Math.abs(dz - kb.dir[2]) > 1e-3;
    if (!kb.walking || changed || timeS >= kb.nextSend) {
      kb.dir[0] = dx; kb.dir[1] = dy; kb.dir[2] = dz;
      // A point KEY_WALK_AHEAD units ahead along that direction.
      const d = dx * u[0] + dy * u[1] + dz * u[2];
      const tx = dx - u[0] * d, ty = dy - u[1] * d, tz = dz - u[2] * d;
      const tl = Math.hypot(tx, ty, tz) || 1;
      const a = INPUT.KEY_WALK_AHEAD / C.R;
      kb.target[0] = u[0] * Math.cos(a) + tx / tl * Math.sin(a);
      kb.target[1] = u[1] * Math.cos(a) + ty / tl * Math.sin(a);
      kb.target[2] = u[2] * Math.cos(a) + tz / tl * Math.sin(a);
      actions.walk(kb.target);
      state.showMarker = false;
      kb.walking = true;
      kb.nextSend = timeS + INPUT.KEY_WALK_EVERY;
    }
  }

  /** Forgets every held key and the pointer (leaving the game screen, or a text field taking focus). */
  function releaseAll() {
    for (const k in keys) keys[k] = false;
    turnButton = 0;
    cancelAim();
    ptr.id = null; ptr.dragging = false; ptr.cancelled = false;
  }

  /** Removes every listener this module added. */
  function dispose() {
    for (const [target, type, fn, opts] of listeners) target.removeEventListener(type, fn, opts);
    listeners.length = 0;
  }

  Object.assign(state, { layout, cancelAim, computeAim, holdTurn, update, dispose, speedFromDrag, releaseAll });
  return state;
}
