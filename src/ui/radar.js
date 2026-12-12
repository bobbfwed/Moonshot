// The radar: an azimuthal equidistant map of the whole planet centred on the player the camera
// follows. That player's antipode is the rim; "up" on the radar is the camera's forward. Shows
// rocks on the ground, meteor targets, flying rocks with short tails, players, the aim path's
// ground track and blinking warnings for rocks predicted to come close.
import { SEAT_CSS, OUTCOME_CSS, VIEW } from '../render/render.js';

/** Builds a radar on a canvas. Returns { resize(), draw(view, seat, cam, threats, aimPath, outcome, trail, clock) }. */
export function createRadar(canvas) {
  const ctx = canvas.getContext('2d');
  let css = 0, dpr = 1;
  let cx = 0, cy = 0, rad = 1;
  const rp = { x: 0, y: 0 };
  const up = [0, 0, 1], fwd = [1, 0, 0], right = [0, 1, 0];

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

    // Pickups.
    ctx.fillStyle = 'rgba(154,166,192,0.75)';
    for (const r of view.rocks) {
      if (r.mode !== 'ground') continue;
      xy(r.p[0], r.p[1], r.p[2]);
      ctx.fillRect(rp.x - 1.5, rp.y - 1.5, 3, 3);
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
    // Players.
    for (const pl of view.players) {
      xy(pl.u[0], pl.u[1], pl.u[2]);
      ctx.globalAlpha = pl.alive ? 1 : 0.35;
      ctx.fillStyle = SEAT_CSS[pl.seat];
      ctx.beginPath(); ctx.arc(rp.x, rp.y, pl.seat === vs.seat ? 4.5 : 4, 0, Math.PI * 2); ctx.fill();
      if (pl.seat === vs.seat) {
        ctx.strokeStyle = '#F4F1EA'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(rp.x, rp.y, 7, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  return { resize, draw };
}
