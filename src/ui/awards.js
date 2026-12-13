// The awards at the end of a match (0.0.09): at most three, each an icon, a player's colour mark and
// one number, from the counters the host sends once the match has ended (src/sim/snapshot.js
// stats). Pure (no page), so the tests run it, and every page works out the same awards from the
// same counters. In this order, the first three that apply:
//   ring     most ring shots (if anyone made one)
//   aim      best aim: most hits per throw, among players with at least AWARDS.AIM_MIN_THROWS throws
//            (and a hit); the number is a percentage
//   catch    most catches (if anyone caught one)
//   long     the longest flight of a rock that hit an opponent (seconds, one decimal)
// Ties go to the lower seat (for best aim, first to the one with more hits). Computer players win
// awards like anyone.
import { ST_FIELDS } from '../sim/index.js';

export const AWARDS = Object.freeze({ MAX: 3, AIM_MIN_THROWS: 5 });
/** Award kinds, in the order they are given. */
export const AWARD_KINDS = Object.freeze(['ring', 'aim', 'catch', 'long']);

/**
 * The awards for a match's counters: `stats` one entry per seat ([throws, hits, rings, catches,
 * best s, alive s]); returns [{ kind, seat, value, text }] (at most AWARDS.MAX), or [] for none.
 */
export function pickAwards(stats) {
  if (!Array.isArray(stats) || !stats.length) return [];
  const F = ST_FIELDS;
  const best = (score, ok) => {
    let seat = -1, top = -Infinity;
    for (let s = 0; s < stats.length; s++) {
      const e = stats[s];
      if (!e || !ok(e)) continue;
      const v = score(e);
      if (v > top + 1e-12) { top = v; seat = s; }
    }
    return seat;
  };
  const out = [];
  const ring = best((e) => e[F.RINGS], (e) => e[F.RINGS] > 0);
  if (ring >= 0) out.push({ kind: 'ring', seat: ring, value: stats[ring][F.RINGS], text: String(stats[ring][F.RINGS]) });
  // Best aim: hits per throw, and among equals the one with more hits (a tiny tie-breaker).
  const aim = best((e) => e[F.HITS] / e[F.THROWS] + e[F.HITS] * 1e-6, (e) => e[F.THROWS] >= AWARDS.AIM_MIN_THROWS && e[F.HITS] > 0);
  if (aim >= 0) {
    const pct = Math.round(100 * Math.min(1, stats[aim][F.HITS] / stats[aim][F.THROWS]));
    out.push({ kind: 'aim', seat: aim, value: pct, text: `${pct}%` });
  }
  const caught = best((e) => e[F.CATCHES], (e) => e[F.CATCHES] > 0);
  if (caught >= 0) out.push({ kind: 'catch', seat: caught, value: stats[caught][F.CATCHES], text: String(stats[caught][F.CATCHES]) });
  const long = best((e) => e[F.BEST], (e) => e[F.BEST] > 0);
  if (long >= 0) out.push({ kind: 'long', seat: long, value: stats[long][F.BEST], text: `${stats[long][F.BEST].toFixed(1)}s` });
  return out.slice(0, AWARDS.MAX);
}
