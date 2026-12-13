// Pointer and keyboard input, turned into the player's commands. Two control schemes (0.0.07, the
// owner's request; chosen in the settings, src/ui/prefs.js):
//   Joystick (the default on a touch screen): a stick fixed in a bottom corner walks the player the
//     way it is pushed, relative to the camera (up: away from the camera, toward the horizon); a
//     press-drag-release anywhere else aims and throws; tapping the planet does nothing.
//   Tap to walk (the default with a mouse): tap the planet to walk there; drag to throw.
// In both:
//   drag         pull back like a slingshot; release to throw (length = power)
//   WASD/arrows  walk (the same "walk to a point ahead" as the stick);  Z/X (or comma and full stop,
//                0.0.11) turn the view
//   Space or the Jump button   hold to charge, let go to jump;  E or F or the Catch button: catch
//   Q or a tap on your rock marks: swap the rocks in hand;  Esc cancels a throw
// The details here were hard won in the toy and are kept: tap versus drag is decided from the
// total distance moved, both while moving and again on release (a release with no move event in
// between, from a busy frame, is still a drag); move/up/cancel are listened for on the window,
// so they are never lost when the pointer crosses the HUD. On the planet a second finger is
// ignored; the stick and the buttons each follow their own finger (captured, so a thumb may slide
// off them), so two thumbs work at once: one walking (or holding Jump), one aiming and throwing.
// A quick press that never got as far as a throw can go (DRAG_CANCEL) is a tap too: a hurried
// thumb often slides a few pixels, and that used to be taken as a cancelled throw, so the walk was
// lost (and, holding a rock, the walk under way stopped). A drag starts aiming, and stops a walk,
// only once it is long enough to throw. Aiming stops the stick's walk (the rules allow no walking
// while aiming); it walks on after the throw if the stick is still held.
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
  WALK_AHEAD: 2.5,          // units ahead the stick and the walking keys walk to...
  WALK_EVERY: 0.1,          // ...refreshed this often (s) while held...
  WALK_TURN: 5 * Math.PI / 180, // ...and whenever the way changes by more than this
  STICK_DEAD: 0.2,          // share of the stick's radius that does nothing
  STICK_KNOB: 0.55,         // the knob travels this share of the base's radius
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
 *   worldRadius()       the world's radius (the walk-ahead point is so many units ahead)
 *   carried()           rocks in your hand
 *   walk(target) / stop() / aim(dir) / throwRock(dir, speed) / cancelAim()
 *   jump(charge) / canJump() / catchPress() / swap()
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
  /** The walk the stick or the keys are making: the way (world), when it was last sent. */
  const kb = { walking: false, nextSend: 0, dir: [0, 0, 0], target: [0, 0, 0] };
  /** The stick: its finger, its centre and radius on the screen, how far it is pushed (-1..1 each way). */
  const stick = { id: null, el: null, knob: null, cx: 0, cy: 0, r: 56, x: 0, y: 0, held: false };
  /** The jump being charged: by which finger (or the Space key: 'key'), since when (ms). */
  const jump = { id: null, t0: 0 };
  const listeners = [];
  let turnButton = 0;
  let scheme = 'tap';
  /** True while a tap-walk's marker should show. */
  const state = { ptr, aim, power, stick, showMarker: false, gaugeFrac, turn };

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

  /** Tap: walk to the surface point under the finger (tap to walk only). */
  function tapWalk(x, y) {
    if (scheme !== 'tap' || !actions.canAct()) return;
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
  listen(document, 'touchmove', (e) => { if (e.target === canvas || (e.target && e.target.closest && e.target.closest('.touch-own'))) e.preventDefault(); }, { passive: false });

  // ---- The stick -----------------------------------------------------------------------------------
  /** Where the stick's finger is now, as a share of its radius each way (clamped to the circle). */
  function stickMove(x, y) {
    let dx = (x - stick.cx) / stick.r, dy = (y - stick.cy) / stick.r;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    stick.x = dx; stick.y = dy;
    stick.held = Math.hypot(dx, dy) > INPUT.STICK_DEAD;
    if (stick.knob) stick.knob.style.transform = `translate(${(dx * stick.r * INPUT.STICK_KNOB).toFixed(1)}px, ${(dy * stick.r * INPUT.STICK_KNOB).toFixed(1)}px)`;
  }
  function stickRelease(e) {
    if (e && e.pointerId !== stick.id) return;
    stick.id = null;
    stickMove(stick.cx, stick.cy);
  }
  /** Makes an element the stick (its child `knob` follows the finger). */
  function attachStick(el, knob) {
    stick.el = el; stick.knob = knob;
    listen(el, 'pointerdown', (e) => {
      if (stick.id !== null && stick.id !== e.pointerId) return;
      const r = el.getBoundingClientRect();
      stick.cx = r.left + r.width / 2; stick.cy = r.top + r.height / 2; stick.r = r.width / 2;
      stick.id = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch { /* the window listener below covers it */ }
      stickMove(e.clientX, e.clientY);
      e.preventDefault();
      e.stopPropagation();
    });
    listen(window, 'pointermove', (e) => { if (e.pointerId === stick.id) stickMove(e.clientX, e.clientY); });
    listen(window, 'pointerup', stickRelease);
    listen(window, 'pointercancel', stickRelease);
    listen(el, 'lostpointercapture', stickRelease);
  }

  // ---- Jump and catch buttons --------------------------------------------------------------------------
  /** How charged the jump being held is (0..1), or -1 when none is. */
  function jumpCharge(nowMs = performance.now()) {
    if (jump.id === null) return -1;
    return Math.max(0, Math.min(1, (nowMs - jump.t0) / (C.JUMP_CHARGE_TIME * 1000)));
  }
  /** True when the jump has a way to go: tap to walk always; with the stick, a pushed stick or a walking key. */
  const directed = () => scheme !== 'stick' || stick.held || kb.walking;
  function jumpStart(id, t0) {
    if (jump.id !== null || !actions.canJump()) return false;
    jump.id = id; jump.t0 = t0;
    return true;
  }
  function jumpEnd(id, nowMs) {
    if (jump.id === null || jump.id !== id) return;
    const charge = directed() ? jumpCharge(nowMs) : 0;
    jump.id = null;
    actions.jump(charge);
  }
  /** Makes an element the Jump button: hold to charge, let go to jump (its own finger). */
  function attachJump(el) {
    listen(el, 'pointerdown', (e) => {
      if (jumpStart(e.pointerId, performance.now())) { try { el.setPointerCapture(e.pointerId); } catch { /* window covers it */ } }
      e.preventDefault(); e.stopPropagation();
    });
    const end = (e) => { if (e.pointerId === jump.id) jumpEnd(e.pointerId, performance.now()); };
    listen(window, 'pointerup', end);
    listen(window, 'pointercancel', end);
  }
  /** Makes an element the Catch button: a press opens a catch window at once. */
  function attachCatch(el) {
    listen(el, 'pointerdown', (e) => { actions.catchPress(); e.preventDefault(); e.stopPropagation(); });
  }

  listen(window, 'keydown', (e) => {
    // Typing in a text field (the chat, the menu) is not playing.
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
    keys[e.code] = true;
    if (e.code === 'Escape') cancelAim();
    if (!e.repeat) {
      if (e.code === 'Space') jumpStart('key', performance.now());
      else if (e.code === 'KeyE' || e.code === 'KeyF') actions.catchPress();
      else if (e.code === 'KeyQ') actions.swap();
    }
    actions.key(e.code, e);
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  });
  listen(window, 'keyup', (e) => {
    keys[e.code] = false;
    if (e.code === 'Space') jumpEnd('key', performance.now());
  });
  listen(window, 'blur', () => { for (const k in keys) keys[k] = false; turnButton = 0; jump.id = null; stickRelease(null); });

  /** Camera turn this frame: -1, 0 or 1 (keys and the on-screen buttons). */
  function turn() {
    let t = turnButton;
    // Z or comma turns left, X or full stop right (0.0.11: comma and full stop added; the arrow keys
    // walk, as WASD do, so they stay walking keys). Both of a pair held count once.
    if (keys.KeyZ || keys.Comma) t += 1;
    if (keys.KeyX || keys.Period) t -= 1;
    return Math.max(-1, Math.min(1, t));
  }

  /** Makes a button turn the view while held. */
  function holdTurn(btn, dir) {
    const off = () => { if (turnButton === dir) turnButton = 0; };
    listen(btn, 'pointerdown', (e) => { turnButton = dir; e.preventDefault(); });
    listen(btn, 'pointerup', off);
    listen(btn, 'pointerleave', off);
    listen(btn, 'pointercancel', off);
  }

  /**
   * Walking by the stick or the keys: toward a point WALK_AHEAD units ahead, the way pushed relative
   * to the camera, refreshed every WALK_EVERY s and whenever the way turns by more than WALK_TURN;
   * stopped once when let go. Nothing while aiming (it walks on after the throw).
   */
  function update(timeS) {
    let f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
    let r = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
    if (f === 0 && r === 0 && stick.held) { f = -stick.y; r = stick.x; }
    const u = actions.myU();
    if ((f === 0 && r === 0) || aim.active || !u || !actions.canAct()) {
      if (kb.walking) { kb.walking = false; actions.stop(); }
      return;
    }
    const fw = render.cam.fwd, up = render.cam.up;
    // Right = forward x up.
    const rx = fw.y * up.z - fw.z * up.y, ry = fw.z * up.x - fw.x * up.z, rz = fw.x * up.y - fw.y * up.x;
    let dx = fw.x * f + rx * r, dy = fw.y * f + ry * r, dz = fw.z * f + rz * r;
    // Along the ground at the feet.
    const d = dx * u[0] + dy * u[1] + dz * u[2];
    dx -= u[0] * d; dy -= u[1] * d; dz -= u[2] * d;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-6) return;
    dx /= l; dy /= l; dz /= l;
    const turned = dx * kb.dir[0] + dy * kb.dir[1] + dz * kb.dir[2] < Math.cos(INPUT.WALK_TURN);
    if (!kb.walking || turned || timeS >= kb.nextSend) {
      kb.dir[0] = dx; kb.dir[1] = dy; kb.dir[2] = dz;
      const a = INPUT.WALK_AHEAD / (actions.worldRadius ? actions.worldRadius() : C.R);
      kb.target[0] = u[0] * Math.cos(a) + dx * Math.sin(a);
      kb.target[1] = u[1] * Math.cos(a) + dy * Math.sin(a);
      kb.target[2] = u[2] * Math.cos(a) + dz * Math.sin(a);
      actions.walk(kb.target);
      state.showMarker = false;
      kb.walking = true;
      kb.nextSend = timeS + INPUT.WALK_EVERY;
    }
  }

  /** The control scheme in use: 'stick' (joystick) or 'tap' (tap to walk). */
  function setScheme(s) {
    scheme = s === 'stick' ? 'stick' : 'tap';
    if (scheme !== 'stick') stickRelease(null);
  }

  /** Forgets every held key and the pointer (leaving the game screen, or a text field taking focus). */
  function releaseAll() {
    for (const k in keys) keys[k] = false;
    turnButton = 0;
    cancelAim();
    ptr.id = null; ptr.dragging = false; ptr.cancelled = false;
    jump.id = null;
    stickRelease(null);
    kb.walking = false;
  }

  /** Removes every listener this module added. */
  function dispose() {
    for (const [target, type, fn, opts] of listeners) target.removeEventListener(type, fn, opts);
    listeners.length = 0;
  }

  Object.assign(state, { layout, cancelAim, computeAim, holdTurn, update, dispose, speedFromDrag, releaseAll, attachStick, attachJump, attachCatch,
    jumpCharge, setScheme, directed, steering: () => kb.walking });
  Object.defineProperty(state, 'scheme', { get: () => scheme });
  return state;
}
