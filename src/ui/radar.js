// The radar: an azimuthal equidistant map of the whole planet centred on the player the camera
// follows. That player's antipode is the rim; "up" on the radar is the camera's forward. Shows
// rocks on the ground, meteor targets, flying rocks with short tails, players, the aim path's
// ground track and blinking warnings for rocks predicted to come close. The world's ground shows
// faintly underneath: blocked ground (lava, cover) and high ground, and the moon's direction.
// Special rocks on the ground (0.0.07) have small shapes of their own (heavy: an amber square;
// splitter: a teal triangle; mine: a ring), and an armed mine blinks for everyone.
import { SEAT_CSS, OUTCOME_CSS, VIEW } from '../render/render.js';
import { worldOf, icosphere, height, zoneAt, blockedAt, ZONE, moonAt } from '../sim/index.js';

/** Radar tuning. */
const RADAR = Object.freeze({
  HIGH: 1.2,                // ground at least this high shows as high ground
  LAVA: 'rgba(255,106,42,0.42)',
  COVER: 'rgba(190,198,214,0.55)',
  HIGHC: 'rgba(154,166,192,0.2)',
  MOON: '#B8BECC',
});

/** A world's ground marks for the radar (worked out once per world): flat xyz arrays and kinds. */
function groundMarks(W) {
  if (W.radarMarks) return W.radarMarks;
  const g = icosphere(4);
  const pts = [], kinds = [];
  const u = [0, 0, 0];
  for (let i = 0; i < g.n; i++) {
    u[0] = g.pos[i * 3]; u[1] = g.pos[i * 3 + 1]; u[2] = g.pos[i * 3 + 2];
    const lava = zoneAt(W, u) === ZONE.LAVA;
    const kind = lava ? 1 : blockedAt(W, u) ? 2 : height(W, u) >= RADAR.HIGH ? 3 : 0;
    if (kind) { pts.push(u[0], u[1], u[2]); kinds.push(kind); }
  }
  for (const c of W.cover) {
    const a = c.at || c.from, b = c.to || c.at;
    for (const p of [a, b]) { const l = Math.hypot(p[0], p[1], p[2]); pts.push(p[0] / l, p[1] / l, p[2] / l); kinds.push(2); }
  }
  W.radarMarks = { pts: Float32Array.from(pts), kinds: Uint8Array.from(kinds) };
  return W.radarMarks;
}

/** Builds a radar on a canvas. Returns { resize(), draw(view, seat, cam, threats, aimPath, outcome, trail, clock) }. */
export function createRadar(canvas) {
  const ctx = canvas.getContext('2d');
  let css = 0, dpr = 1;
  let cx = 0, cy = 0, rad = 1;
  const rp = { x: 0, y: 0 };
  const up = [0, 0, 1], fwd = [1, 0, 0], right = [0, 1, 0];
  const moonP = [0, 0, 0];
  const MARK_STYLE = [null, RADAR.LAVA, RADAR.COVER, RADAR.HIGHC];

  /** Map position of the point (x, y, z) into rp. */
  function xy(x, y, z) {
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    const c = Math.acos(Math.max(-1, Math.min(1, x * up[0] + y * up[1] + z * up[2])));
    const px = x * right[0] + y * right[1] + z * right[2];
    const py = x * fwd[0] + y * fwd[1] + z * fwd[2];
    const s = Math.hypot(px, py);
    const rr = c / Math.PI * rad;
    if (s < 1e-9) { rp.x = cx; rp.y = cy - (c > 1 ? rad : 0); return rp; }
    rp.x = cx + rr * px / s;
    rp.y = cy - rr * py / s;
    return rp;
  }

  /** Matches the drawing buffer to the canvas's size on the page. */
  function resize() {
    const rect = canvas.getBoundingClientRect();
    css = Math.max(60, Math.round(rect.width));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.round(css * dpr);
    // Assigning width clears the canvas, so only do it when the size changes.
    if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
  }

  /** Draws the radar for the player in `seat`, oriented by the camera `cam` ({ fwd } THREE vector). */
  function draw(view, seat, cam, threats, path, outcome, trail, clock) {
    const vs = view.players[seat];
    if (!vs) return;
    const size = css;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    cx = size / 2; cy = size / 2; rad = size / 2 - 5;
    up[0] = vs.u[0]; up[1] = vs.u[1]; up[2] = vs.u[2];
    const d = cam.fwd.x * up[0] + cam.fwd.y * up[1] + cam.fwd.z * up[2];
    fwd[0] = cam.fwd.x - up[0] * d; fwd[1] = cam.fwd.y - up[1] * d; fwd[2] = cam.fwd.z - up[2] * d;
    const fl = Math.hypot(fwd[0], fwd[1], fwd[2]) || 1;
    fwd[0] /= fl; fwd[1] /= fl; fwd[2] /= fl;
    right[0] = fwd[1] * up[2] - fwd[2] * up[1]; right[1] = fwd[2] * up[0] - fwd[0] * up[2]; right[2] = fwd[0] * up[1] - fwd[1] * up[0];
    const warn = threats.length > 0;
    const blinkOn = Math.floor(clock * 6) % 2 === 0;

    // Dial.
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(11,16,32,0.75)'; ctx.fill();
    ctx.lineWidth = warn && blinkOn ? 2 : 1;
    ctx.strokeStyle = warn && blinkOn ? '#FF5A5F' : 'rgba(154,166,192,0.45)';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(154,166,192,0.16)';
    for (let k = 1; k <= 3; k++) { ctx.beginPath(); ctx.arc(cx, cy, rad * k / 4, 0, Math.PI * 2); ctx.stroke(); }
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
    ctx.stroke();
    // Horizon ring (90 degrees away) slightly stronger.
    ctx.strokeStyle = 'rgba(154,166,192,0.28)';
    ctx.beginPath(); ctx.arc(cx, cy, rad / 2, 0, Math.PI * 2); ctx.stroke();
    // View direction tick at the top.
    ctx.fillStyle = 'rgba(244,241,234,0.7)';
    ctx.beginPath(); ctx.moveTo(cx, cy - rad + 1); ctx.lineTo(cx - 4, cy - rad + 8); ctx.lineTo(cx + 4, cy - rad + 8); ctx.closePath(); ctx.fill();

    // The ground: high ground, blocked ground (lava, cover), in three passes of one colour each.
    const W = worldOf(view);
    const marks = groundMarks(W);
    for (let kind = 3; kind >= 1; kind--) {
      ctx.fillStyle = MARK_STYLE[kind];
      const s = kind === 3 ? 2 : 2.2;
      for (let i = 0; i < marks.kinds.length; i++) {
        if (marks.kinds[i] !== kind) continue;
        xy(marks.pts[i * 3], marks.pts[i * 3 + 1], marks.pts[i * 3 + 2]);
        ctx.fillRect(rp.x - s / 2, rp.y - s / 2, s, s);
      }
    }
    // The moon: a small open circle in its direction.
    if (W.moon) {
      moonAt(W, view.time != null ? view.time : view.t, moonP);
      xy(moonP[0], moonP[1], moonP[2]);
      ctx.strokeStyle = RADAR.MOON; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 4.5, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = RADAR.MOON;
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 1.6, 0, Math.PI * 2); ctx.fill();
    }

    // Pickups: plain rocks a small square; the special kinds their own shapes.
    ctx.fillStyle = 'rgba(154,166,192,0.75)';
    for (const r of view.rocks) {
      if (r.mode !== 'ground' || r.kind) continue;
      xy(r.p[0], r.p[1], r.p[2]);
      ctx.fillRect(rp.x - 1.5, rp.y - 1.5, 3, 3);
    }
    for (const r of view.rocks) {
      if (!(r.mode === 'ground' && r.kind) && r.mode !== 'mine') continue;
      xy(r.p[0], r.p[1], r.p[2]);
      if (r.mode === 'mine') {
        // A mine where it landed: a ring while it arms; armed, a blinking red dot.
        if (r.armed) { if (blinkOn) { ctx.fillStyle = '#FF5A5F'; ctx.beginPath(); ctx.arc(rp.x, rp.y, 3.2, 0, Math.PI * 2); ctx.fill(); } }
        else { ctx.strokeStyle = 'rgba(255,90,95,0.7)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(rp.x, rp.y, 2.8, 0, Math.PI * 2); ctx.stroke(); }
      } else if (r.kind === 1) {
        ctx.fillStyle = '#FFBF3C'; ctx.fillRect(rp.x - 2.2, rp.y - 2.2, 4.4, 4.4);
      } else if (r.kind === 2) {
        ctx.fillStyle = '#2EC4B6'; ctx.beginPath(); ctx.moveTo(rp.x, rp.y - 3); ctx.lineTo(rp.x + 2.8, rp.y + 2); ctx.lineTo(rp.x - 2.8, rp.y + 2); ctx.closePath(); ctx.fill();
      } else {
        ctx.strokeStyle = '#C9D1E0'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(rp.x, rp.y, 2.6, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // Meteor targets.
    ctx.strokeStyle = '#FF7A3C';
    ctx.lineWidth = 1.5;
    for (const r of view.rocks) {
      if (r.mode !== 'incoming' || !r.mp) continue;
      xy(r.mp[0], r.mp[1], r.mp[2]);
      const s = 4;
      ctx.beginPath(); ctx.moveTo(rp.x - s, rp.y - s); ctx.lineTo(rp.x + s, rp.y + s);
      ctx.moveTo(rp.x + s, rp.y - s); ctx.lineTo(rp.x - s, rp.y + s); ctx.stroke();
    }
    // Predicted path ground track while aiming.
    if (path.count > 0) {
      ctx.strokeStyle = OUTCOME_CSS[outcome];
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1;
      ctx.beginPath();
      let lastX = 0, lastY = 0;
      for (let j = 0; j < path.count; j += 3) {
        xy(path.pos[j * 3], path.pos[j * 3 + 1], path.pos[j * 3 + 2]);
        if (j === 0 || Math.hypot(rp.x - lastX, rp.y - lastY) > rad) ctx.moveTo(rp.x, rp.y); else ctx.lineTo(rp.x, rp.y);
        lastX = rp.x; lastY = rp.y;
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // Flying rocks with short tails.
    const n = VIEW.TRAIL_POINTS;
    for (let k = 0; k < view.rocks.length; k++) {
      const r = view.rocks[k];
      if (r.mode !== 'flying') continue;
      const rv = trail(k);
      const color = r.meteor ? '#FF7A3C' : (r.owner >= 0 ? SEAT_CSS[r.owner] : '#ffffff');
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      const tail = rv ? Math.min(rv.count, 14) : 0;
      let lastX = 0, lastY = 0;
      for (let j = 0; j < tail; j++) {
        const idx = (rv.head - tail + j + n) % n;
        xy(rv.hist[idx * 3], rv.hist[idx * 3 + 1], rv.hist[idx * 3 + 2]);
        if (j === 0 || Math.hypot(rp.x - lastX, rp.y - lastY) > rad * 0.5) ctx.moveTo(rp.x, rp.y); else ctx.lineTo(rp.x, rp.y);
        lastX = rp.x; lastY = rp.y;
      }
      xy(r.p[0], r.p[1], r.p[2]);
      if (tail > 0 && Math.hypot(rp.x - lastX, rp.y - lastY) <= rad * 0.5) ctx.lineTo(rp.x, rp.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#F4F1EA';
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(rp.x, rp.y, 1.4, 0, Math.PI * 2); ctx.fill();
    }
    // Threat markers.
    if (warn && blinkOn) {
      ctx.strokeStyle = '#FF5A5F';
      ctx.lineWidth = 1.5;
      for (const th of threats) {
        const r = view.rocks[th.rock];
        if (!r) continue;
        const src = r.mode === 'incoming' && r.mp ? r.mp : r.p;
        xy(src[0], src[1], src[2]);
        ctx.beginPath(); ctx.arc(rp.x, rp.y, 6, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // Players: a dot in the seat's colour; in team play team A's has a ring round it and team B's
    // is a diamond with a diamond outline, so teams read without telling colours apart. A player
    // waiting to come back (Respawn) is not shown.
    for (const pl of view.players) {
      if (!pl.alive && pl.respawnT > 0) continue;
      xy(pl.u[0], pl.u[1], pl.u[2]);
      ctx.globalAlpha = pl.alive ? 1 : 0.35;
      ctx.fillStyle = SEAT_CSS[pl.seat];
      const r = pl.seat === vs.seat ? 4.5 : 4;
      ctx.beginPath();
      if (pl.team === 1) { ctx.moveTo(rp.x, rp.y - r - 1); ctx.lineTo(rp.x + r + 1, rp.y); ctx.lineTo(rp.x, rp.y + r + 1); ctx.lineTo(rp.x - r - 1, rp.y); ctx.closePath(); } else ctx.arc(rp.x, rp.y, r, 0, Math.PI * 2);
      ctx.fill();
      if (pl.team >= 0) {
        ctx.strokeStyle = '#F4F1EA'; ctx.lineWidth = 1.25;
        ctx.beginPath();
        const o = r + 3;
        if (pl.team === 1) { ctx.moveTo(rp.x, rp.y - o - 1); ctx.lineTo(rp.x + o + 1, rp.y); ctx.lineTo(rp.x, rp.y + o + 1); ctx.lineTo(rp.x - o - 1, rp.y); ctx.closePath(); } else ctx.arc(rp.x, rp.y, o, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (pl.seat === vs.seat) {
        ctx.strokeStyle = '#F4F1EA'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(rp.x, rp.y, pl.team >= 0 ? 10 : 7, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  return { resize, draw };
}
