// Small top-down maps of the worlds for the lobby and the solo panel: the whole world on one disc
// (the radar's projection, azimuthal equidistant, centred on the world's +z side), drawn from the
// world's own data with the radar's ground marks: high ground lighter, low ground darker, cover,
// lava, ice and dust, and the moon as a dot at the rim's side where it starts. Each map is drawn
// once per world, seed and size on a canvas of its own and kept (a world takes 10-40 ms to make,
// the map a few more), then copied onto the canvases that show it. Maps are made one at a time,
// a short timer apart (a timer, not animation frames, which a hidden or headless page may not get), so opening the lobby never stalls the page.
import { createWorld, heightXYZ, zoneXYZ, blockedXYZ, moonAt, ZONE } from '../sim/index.js';

/** Map tuning. */
const MAP = Object.freeze({
  KEEP: 24,           // maps kept
  H_LOW: -1.2,        // heights mapped from the low colour...
  H_HIGH: 2.4,        // ...to the high colour
  COVER: [226, 232, 242],
  LOW_K: 1.25,        // brightening of the world's low, middle and high ground colours
  MID_K: 1.9,
  HIGH_K: 2.6,
  SPACE: [11, 16, 32],
});

const cache = new Map();
const queue = [];
let pumping = false;

/** [r, g, b] of a 0xRRGGBB colour. */
const rgb = (hex, k = 1) => [Math.min(255, ((hex >> 16) & 255) * k), Math.min(255, ((hex >> 8) & 255) * k), Math.min(255, (hex & 255) * k)];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Draws world (id, seed) onto a new px-by-px canvas. */
function drawMap(id, seed, px) {
  const W = createWorld(id, seed);
  const c = document.createElement('canvas');
  c.width = px; c.height = px;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(px, px);
  const pal = W.palette;
  // The worlds' own colours are dark (they are lit in the 3D view): brightened here so a small map reads.
  const low = rgb(pal.low, MAP.LOW_K), mid = rgb(pal.ground, MAP.MID_K), high = rgb(pal.high, MAP.HIGH_K);
  const lava = rgb(pal.lava), ice = rgb(pal.ice), dust = rgb(pal.dust);
  const rad = px / 2 - 1, cx = px / 2, cy = px / 2;
  for (let y = 0; y < px; y++) {
    for (let x = 0; x < px; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      const o = (y * px + x) * 4;
      if (d > rad) { img.data[o + 3] = 0; continue; }
      // Distance from the centre is the angle from +z; the direction on the disc is the azimuth.
      const c0 = d / rad * Math.PI, s0 = Math.sin(c0);
      const ux = d > 1e-9 ? s0 * dx / d : 0, uy = d > 1e-9 ? -s0 * dy / d : 0, uz = Math.cos(c0);
      let col;
      const zone = zoneXYZ(W, ux, uy, uz);
      if (zone === ZONE.LAVA) col = lava;
      else if (blockedXYZ(W, ux, uy, uz, 0)) col = MAP.COVER;
      else if (zone === ZONE.ICE) col = ice;
      else if (zone === ZONE.DUST) col = dust;
      else {
        const t = Math.max(0, Math.min(1, (heightXYZ(W, ux, uy, uz) - MAP.H_LOW) / (MAP.H_HIGH - MAP.H_LOW)));
        col = t < 0.5 ? mix(low, mid, t * 2) : mix(mid, high, (t - 0.5) * 2);
      }
      // Darker toward the rim (the far side), so the disc reads as a ball.
      const shade = 1 - 0.3 * (d / rad) ** 3;
      img.data[o] = col[0] * shade; img.data[o + 1] = col[1] * shade; img.data[o + 2] = col[2] * shade; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  ctx.strokeStyle = 'rgba(154,166,192,0.45)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
  if (W.moon) {
    // The moon: a dot with a ring, in its direction at the start of a match.
    const m = moonAt(W, 0, [0, 0, 0]);
    const l = Math.hypot(m[0], m[1], m[2]) || 1;
    const ang = Math.acos(Math.max(-1, Math.min(1, m[2] / l)));
    const az = Math.atan2(m[1], m[0]);
    const r = Math.min(rad - 4, ang / Math.PI * rad);
    const mx = cx + r * Math.cos(az), my = cy - r * Math.sin(az);
    const mr = Math.max(2.5, px / 22);
    ctx.fillStyle = '#B8BECC';
    ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(11,16,32,0.9)';
    ctx.beginPath(); ctx.arc(mx, my, mr + 1, 0, Math.PI * 2); ctx.stroke();
  }
  return c;
}

/** Makes queued maps, one per frame. */
function pump() {
  const job = queue.shift();
  if (!job) { pumping = false; return; }
  const key = `${job.id}:${job.seed}:${job.px}`;
  let map = cache.get(key);
  if (!map) {
    try { map = drawMap(job.id, job.seed, job.px); } catch { map = null; }
    if (map) {
      cache.set(key, map);
      if (cache.size > MAP.KEEP) cache.delete(cache.keys().next().value);
    }
  }
  for (const fn of job.then) fn(map);
  setTimeout(pump, 12);
}

/**
 * Shows the map of world (id, seed) on `canvas` (sized px by px): at once if it is made, else when
 * it is (one map per frame). A later request for the same canvas wins.
 */
export function showWorldMap(canvas, id, seed, px) {
  if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
  const key = `${id}:${seed >>> 0}:${px}`;
  canvas.dataset.map = key;
  const put = (map) => {
    if (canvas.dataset.map !== key) return; // asked for another map since
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, px, px);
    if (map) ctx.drawImage(map, 0, 0);
  };
  const have = cache.get(key);
  if (have) { put(have); return; }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, px, px);
  ctx.strokeStyle = 'rgba(154,166,192,0.3)';
  ctx.beginPath(); ctx.arc(px / 2, px / 2, px / 2 - 1, 0, Math.PI * 2); ctx.stroke();
  const job = queue.find((j) => j.id === id && j.seed === (seed >>> 0) && j.px === px);
  if (job) job.then.push(put);
  else queue.push({ id, seed: seed >>> 0, px, then: [put] });
  if (!pumping) { pumping = true; setTimeout(pump, 0); }
}

/** A "random world" picture: a ring with a question mark, in the map's style. */
export function showRandomMap(canvas, px) {
  if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
  canvas.dataset.map = 'random';
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, px, px);
  ctx.fillStyle = `rgb(${MAP.SPACE.join(',')})`;
  ctx.beginPath(); ctx.arc(px / 2, px / 2, px / 2 - 1, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(154,166,192,0.6)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.arc(px / 2, px / 2, px / 2 - 2, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#F4F1EA';
  ctx.font = `700 ${Math.round(px * 0.45)}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('?', px / 2, px / 2 + 1);
}
