// Names over the other players (0.0.11, the owner's request: "show players' names over other players,
// only when most of the rest of that player is visible to the camera; I don't want it giving away
// the player's position if they're off screen, but I want players to know who they are playing
// with"). A small label floats above each other player: his colour, his team mark when teams are
// on, his name (a computer player's seat label, dimmer) and, in Last One Standing, his lives as pips.
//   - It never gives away a hidden player: a label shows only while most of the body is truly in
//     sight (src/render/sightline.js: on screen, and the line from the camera to at least two of
//     feet, middle and head clear of the world's horizon, terrain and cover). That test runs at most
//     every NAMES.TEST_EVERY s per player and makes nothing. Nobody gets a label off screen, nor any
//     arrow or edge mark; a knocked-out player has none; neither has your own player, nor the player
//     the camera follows while you watch (he is in the middle of the screen).
//   - It fades in over NAMES.FADE s once the player has been in sight NAMES.DELAY s, and goes at
//     once when he is not, so a label never flickers at the horizon or lingers after he has gone.
//   - Labels never cover a control, the middle of the screen, your own player or any other player in
//     sight: a label goes above its player, or below his feet where above is not free (a phone's top
//     bar); two close labels stack; one moves sideways off the middle; one that would still cover
//     something is not shown.
// Names come from players: textContent only. The setting "Player names" turns them off.
//   const names = createNames(layer, hudRoot)
//   names.update(view, o)   each frame, after the camera moved: o = { W, cam: {x, y, z}, project(p, out),
//                           width, height, mySeat, followSeat, names, enabled, now (s), moon: {x, y, z, r} | null }
//   names.info(seat)        for checks: { inSight, shown, opacity, box: [l, t, r, b] }
import { h, setText, setClass } from './dom.js';
import { SEAT_CSS } from '../render/render.js';
import { C, heightXYZ } from '../sim/index.js';
import { bodyInSight } from '../render/sightline.js';
import { lifeArcCount, livesLeft } from '../render/lives.js';

/** Tuning (times in s, distances in units unless named px). */
export const NAMES = Object.freeze({
  TEST_EVERY: 0.1,      // a player's sight test at most this often (10 a second)
  DELAY: 0.2,           // in sight this long before the label starts to show...
  FADE: 0.3,            // ...and it fades in over this long
  LIFT: 0.4,            // the label's foot this far above the head
  GAP_PX: 2,            // between stacked labels
  BELOW_PX: 3,          // a label below a player (when above him is not free) starts this far under his feet
  PUSH_PX: 30,          // a label moved further than this from its place (stacking) would seem another's: not shown
  RECTS_EVERY: 0.5,     // the controls' places are looked up this often (they rarely move)
  CENTRE_PX: 30,        // half the box kept clear round the middle of the screen
  BODY_W: 0.5,          // a player's box on the screen is this share of his height either side
  MAX: 8,
});

/** The HUD's parts a label must never cover (whatever of them shows). */
const CONTROLS = '#topbar, #pad, #turn, #stick, #gauge, #radar-wrap, #board, #feed, #status-row, #count, #help, #standings, #winner, #btn-seq-skip, #game-menu, #coach-x, .chat-feed';

export function createNames(layer, hudRoot) {
  const seats = [];
  const P = [0, 0, 0], out = { x: 0, y: 0, z: 0 };
  // The frame's camera and screen, for the on-screen test (made once: the test makes nothing).
  const cur = { project: null, width: 1, height: 1 };
  const onScreen = (x, y, z) => {
    P[0] = x; P[1] = y; P[2] = z;
    cur.project(P, out);
    return out.z < 1 && out.z > -1 && out.x >= 0 && out.x <= cur.width && out.y >= 0 && out.y <= cur.height;
  };
  // Places to keep clear: the controls (looked up now and then), then each frame the middle of the
  // screen, your player and every player in sight. Flat [left, top, right, bottom] quads.
  const rects = new Float64Array(4 * 32);
  let nRects = 0, rectsAt = -1e9, nFixed = 0;
  const bodies = new Float64Array(4 * (NAMES.MAX + 1));
  let nBodies = 0;
  const order = new Int8Array(NAMES.MAX);
  const placed = new Float64Array(4 * NAMES.MAX);
  const stats = { tests: 0 };

  /** One seat's label, made once. */
  function seat(i) {
    if (seats[i]) return seats[i];
    const sw = h('i', { class: 'nm-sw' });
    const tm = h('b', { class: 'tm a hidden' });
    const name = h('span', { class: 'nm-n' });
    const pips = h('span', { class: 'nm-pips' });
    const el = h('div', { class: 'nm' }, sw, tm, name, pips);
    layer.append(el);
    seats[i] = { el, sw, tm, name, pips, pipEls: [], key: '', lives: -1, inSight: false, since: -1, tested: -1e9 + i * 0.013, shown: false,
      op: -1, x: -1e4, y: -1e4, w: 0, h: 0, ax: 0, ay: 0, measured: false, left: 0, top: 0 };
    return seats[i];
  }

  function hide(s) {
    if (!s.shown) return;
    s.shown = false;
    setClass(s.el, 'on', false);
  }

  /** The controls' boxes, refreshed now and then. */
  function lookUpControls(now) {
    if (now - rectsAt < NAMES.RECTS_EVERY && now >= rectsAt) return;
    rectsAt = now;
    nFixed = 0;
    for (const e of hudRoot.querySelectorAll(CONTROLS)) {
      if (nFixed >= 28) break;
      if (e.classList.contains('hidden') || e.offsetParent === null) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      rects[nFixed * 4] = r.left; rects[nFixed * 4 + 1] = r.top; rects[nFixed * 4 + 2] = r.right; rects[nFixed * 4 + 3] = r.bottom;
      nFixed++;
    }
  }

  const hits = (a, i, l, t, r, b) => l < a[i + 2] && a[i] < r && t < a[i + 3] && a[i + 1] < b;
  /** The box kept clear round the middle of the screen (labels move sideways off it). */
  const centre = new Float64Array(4);
  /** Where place() put a label. */
  const pos = { left: 0, top: 0 };

  /**
   * Places a label w x hh centred on x with its top at top0, moving it the way `dir` goes (-1 up,
   * 1 down) past labels already placed and players in sight, and sideways off the middle of the
   * screen. False if it would then cover a control or leave the screen. Makes nothing.
   */
  function place(np, x, top0, w, hh, dir, o) {
    let left = Math.round(x - w / 2), top = Math.round(top0);
    let clear = false;
    for (let guard = 0; guard < 24; guard++) {
      let moved = false;
      for (let k = 0; k < np && !moved; k++) if (hits(placed, k * 4, left, top, left + w, top + hh)) { top = dir < 0 ? Math.floor(placed[k * 4 + 1] - hh - NAMES.GAP_PX) : Math.ceil(placed[k * 4 + 3] + NAMES.GAP_PX); moved = true; }
      for (let k = 0; k < nBodies && !moved; k++) if (hits(bodies, k * 4, left, top, left + w, top + hh)) { top = dir < 0 ? Math.floor(bodies[k * 4 + 1] - hh - NAMES.GAP_PX) : Math.ceil(bodies[k * 4 + 3] + NAMES.GAP_PX); moved = true; }
      if (!moved && hits(centre, 0, left, top, left + w, top + hh)) {
        const toL = centre[0] - NAMES.GAP_PX - (left + w), toR = centre[2] + NAMES.GAP_PX - left;
        left += Math.round(-toL <= toR ? toL : toR);
        moved = true;
      }
      if (!moved) { clear = true; break; }
    }
    if (!clear || left < 0 || top < 0 || left + w > o.width || top + hh > o.height) return false;
    if (Math.abs(top - top0) > NAMES.PUSH_PX || Math.abs(left + w / 2 - x) > w * 0.75) return false;
    for (let k = 0; k < nRects; k++) if (hits(rects, k * 4, left, top, left + w, top + hh)) return false;
    pos.left = left; pos.top = top;
    return true;
  }

  /** A player's box on the screen (feet to head, as wide as BODY_W of his height either side), into `bodies`; false if not on screen. */
  function bodyBox(W, pl) {
    const g = W.radius + heightXYZ(W, pl.u[0], pl.u[1], pl.u[2]) + (pl.alt > 0 ? pl.alt : 0);
    P[0] = pl.u[0] * g; P[1] = pl.u[1] * g; P[2] = pl.u[2] * g;
    cur.project(P, out);
    if (out.z >= 1) return false;
    const fx = out.x, fy = out.y;
    const gh = g + C.PLAYER_HEIGHT;
    P[0] = pl.u[0] * gh; P[1] = pl.u[1] * gh; P[2] = pl.u[2] * gh;
    cur.project(P, out);
    const size = Math.max(6, fy - out.y), half = size * NAMES.BODY_W;
    const k = nBodies * 4;
    bodies[k] = Math.min(fx, out.x) - half; bodies[k + 1] = out.y; bodies[k + 2] = Math.max(fx, out.x) + half; bodies[k + 3] = fy;
    nBodies++;
    return true;
  }

  /** The label's text, colour, team mark and pips, when any of them changed. */
  function fill(s, i, pl, o, lifeN) {
    const bot = pl.kind === 'bot';
    const nm = bot ? `CPU ${i + 1}` : (o.names && o.names[i]) || `PLAYER ${i + 1}`;
    const key = `${nm}|${bot ? 1 : 0}|${pl.team}|${SEAT_CSS[i]}|${lifeN}`;
    if (s.key === key) return;
    s.key = key;
    setText(s.name, nm);
    setClass(s.el, 'bot', bot);
    s.sw.style.background = SEAT_CSS[i];
    s.tm.className = pl.team === 1 ? 'tm b' : pl.team === 0 ? 'tm a' : 'tm hidden';
    s.pips.textContent = '';
    s.pipEls.length = 0;
    for (let k = 0; k < lifeN; k++) { const p = h('i'); s.pips.append(p); s.pipEls.push(p); }
    s.pips.style.setProperty('--c', SEAT_CSS[i]);
    setClass(s.pips, 'hidden', !lifeN);
    s.lives = -1;
    s.measured = false;
  }

  function update(view, o) {
    const n = Math.min(NAMES.MAX, view.players.length);
    if (!o.enabled || !view.ready || !o.W || view.skipping) {
      for (const s of seats) if (s) { hide(s); s.inSight = false; s.since = -1; }
      return;
    }
    const W = o.W, now = o.now;
    cur.project = o.project; cur.width = o.width; cur.height = o.height;
    lookUpControls(now);
    // The middle of the screen, kept clear.
    nRects = nFixed;
    const cx = o.width / 2, cy = o.height / 2, cc = NAMES.CENTRE_PX;
    centre[0] = cx - cc; centre[1] = cy - cc; centre[2] = cx + cc; centre[3] = cy + cc;
    nBodies = 0;
    const me = view.players[o.mySeat];
    if (me && !(me.respawnT > 0)) bodyBox(W, me);
    const lifeN = lifeArcCount(view.rules);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const s = seat(i), pl = view.players[i];
      const may = pl && pl.alive && !(pl.respawnT > 0) && i !== o.mySeat && i !== o.followSeat;
      if (!may) { s.inSight = false; s.since = -1; hide(s); continue; }
      // The sight test, at most every TEST_EVERY s for each player (staggered by seat).
      if (now - s.tested >= NAMES.TEST_EVERY || now < s.tested) {
        s.tested = now;
        stats.tests++;
        s.inSight = bodyInSight(W, o.cam.x, o.cam.y, o.cam.z, pl.u, pl.alt || 0, onScreen, o.moon);
        if (!s.inSight) s.since = -1; else if (s.since < 0) s.since = now;
      }
      if (!s.inSight) { hide(s); continue; }
      // Its body is kept clear of every label (its own included: the label goes above or below it).
      if (!bodyBox(W, pl)) { hide(s); continue; }
      s.fy = bodies[(nBodies - 1) * 4 + 3];
      const op = Math.max(0, Math.min(1, (now - s.since - NAMES.DELAY) / NAMES.FADE));
      if (op <= 0) { hide(s); continue; }
      // Where its foot goes: above the head.
      const g = W.radius + heightXYZ(W, pl.u[0], pl.u[1], pl.u[2]) + (pl.alt > 0 ? pl.alt : 0) + C.PLAYER_HEIGHT + NAMES.LIFT;
      P[0] = pl.u[0] * g; P[1] = pl.u[1] * g; P[2] = pl.u[2] * g;
      cur.project(P, out);
      if (out.z >= 1) { hide(s); continue; }
      s.ax = out.x; s.ay = out.y;
      fill(s, i, pl, o, lifeN);
      if (lifeN) {
        const left = livesLeft(pl, lifeN);
        if (s.lives !== left) { s.lives = left; for (let k = 0; k < s.pipEls.length; k++) setClass(s.pipEls[k], 'on', k < left); }
      }
      s.op = op;
      order[m++] = i;
    }
    // Lowest on the screen first (nearer players, mostly): each label goes above its player, and up
    // above any label or player already there.
    for (let a = 1; a < m; a++) {
      const v = order[a];
      let b = a - 1;
      while (b >= 0 && seats[order[b]].ay < seats[v].ay) { order[b + 1] = order[b]; b--; }
      order[b + 1] = v;
    }
    let np = 0;
    for (let a = 0; a < m; a++) {
      const i = order[a], s = seats[i];
      if (!s.measured) {
        // Measured once per change of what it says (it is laid out, unseen, to be measured).
        s.el.style.transform = 'translate3d(-9999px, 0, 0)';
        setClass(s.el, 'on', true);
        s.w = s.el.offsetWidth; s.h = s.el.offsetHeight;
        s.measured = true;
        s.shown = true;
        s.left = -1e9; // (so it is moved into place below)
      }
      const w = s.w, hh = s.h;
      // Above the head; where that would cover a control or leave the screen (a player near the top
      // of a phone's screen, under the top bar), below the feet.
      if (!place(np, s.ax, s.ay - hh, w, hh, -1, o) && !place(np, s.ax, s.fy + NAMES.BELOW_PX, w, hh, 1, o)) { hide(s); continue; }
      const left = pos.left, top = pos.top;
      placed[np * 4] = left; placed[np * 4 + 1] = top; placed[np * 4 + 2] = left + w; placed[np * 4 + 3] = top + hh;
      np++;
      if (s.left !== left || s.top !== top || !s.shown) { s.left = left; s.top = top; s.el.style.transform = `translate3d(${left}px, ${top}px, 0)`; }
      const opq = Math.round(s.op * 20) / 20;
      if (s.opq !== opq) { s.opq = opq; s.el.style.opacity = String(opq); }
      if (!s.shown) { s.shown = true; setClass(s.el, 'on', true); }
    }
  }

  /** For checks: one seat's label now. */
  function info(i) {
    const s = seats[i];
    if (!s) return { inSight: false, shown: false, opacity: 0, box: null };
    return { inSight: s.inSight, shown: s.shown, opacity: s.shown ? s.opq : 0, box: s.shown ? [s.left, s.top, s.left + s.w, s.top + s.h] : null };
  }

  return { update, info, stats };
}
