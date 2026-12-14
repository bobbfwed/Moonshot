// The end of a round as every page plays it (0.1.00, the owner's two requests: "highlight who won. Show a
// 15-second montage ..." and "Make the number of rounds played and the leader board at the end of the round
// more clear as to who is winning"): the winner (HL.WINNER_S), the highlights (the reel the host chose,
// src/net/highlights.js, from the snapshots this page kept, src/net/replay.js), the standings (built up over
// SEQ.BUILD_S), then the next round's countdown, or after the last round the final table. In Respawn,
// which has no rounds, the same once at the match's end. Pure (no page, no clock): src/main.js drives it
// each frame with its own clock and draws what it says; the tests run it in Node.
//
//   const sq = createSequence()
//   seqBegin(sq, o)        a round's end seen (o: see seqBegin)
//   seqTick(sq, now)       moves it on; returns sq
//   seqSkip(sq, now)       a press of skip (the button, Enter, Escape): see seqSkip
//   clipHostTime(c, e, slow)  where in the match (host s) a clip is after e s of playing it
//   standingsOrder(rows, teams), standingsBefore(...), standingsRows(...)   the standings' order (pure)
import { C } from '../sim/index.js';
import { HL, CL, clipPlayS } from '../net/highlights.js';

/** Timing of the sequence on a page (s). */
export const SEQ = Object.freeze({
  BUILD_S: 3,             // the standings' build-up: rows, the win going in, the slide, the leader
  LIT_AT: 0.7,            // ...the round's winner lights and his new pip pops in
  SLIDE_AT: 1.4,          // ...the rows slide to their new order (taking SLIDE_S)
  SLIDE_S: 0.6,
  LEAD_AT: 2.3,           // ...the leader's crown, the match point's pulse
  COUNT_S: 1.3,           // Respawn's final table: the points count up over this, then the rows settle
});

/** A new sequence (one per page; it outlives client sessions, so a hand-over does not lose it). */
export function createSequence() {
  return {
    key: '',          // `${match}/${round}`: the round's end being shown ('' none)
    step: '',         // '' | 'winner' | 'reel' | 'standings'
    final: false,     // the match is over: the standings become the final table
    round: 0,
    t0: 0,            // ms the step began
    clips: [],        // the reel's clips this page can play: { c, list: { t, s }, n, playS }
    reelClips: [],    // the reel the host chose (clip arrays)
    collect: null,    // (f, l, out) -> n: this page's snapshots for a clip
    ci: -1,           // the clip playing
    clipT0: 0,        // ms it began
    reelS: 0,         // the reel's length as it plays here
    reelT0: 0,
    slow: true,       // the half second before a moment plays slower (not with reduced motion)
    reduced: false,
    seen: false,      // told the host (src/main.js sends it once the standings are up)
    go: false,        // asked to go on now (alone in the room)
    buildT0: 0,
    built: false,     // the standings' build-up is over (or was skipped)
    skipped: false,   // the highlights were skipped
    clipNo: 0,        // counts clips started (a tag for the renderer's trails)
    respawn: false,   // Respawn's final table (its points count up before the rows settle)
    hadReel: false,   // the host's reel has been looked at
    highlights: true, // the player's setting
    goAfterBuild: false, // alone in the room and skipped: go on once the standings are built
    goSent: false,    // the host has been asked to go on
  };
}

/**
 * A round's end. o: { key, round, final, now, rend (the client's: { c, ... } or null), highlights (the
 * player's setting), reduced (reduced motion), fresh (this page saw the round end: else, after a hand-over
 * or a late join, straight to the standings, built), collect (f, l, out) -> n (src/net/replay.js storeCollect),
 * respawn (Respawn's final table) }.
 */
export function seqBegin(sq, o) {
  sq.key = o.key; sq.round = o.round; sq.final = !!o.final; sq.respawn = !!o.respawn;
  sq.reduced = !!o.reduced; sq.slow = !o.reduced;
  sq.clips = []; sq.reelClips = []; sq.collect = o.collect || null; sq.ci = -1; sq.reelS = 0; sq.hadReel = false;
  sq.seen = false; sq.go = false; sq.goSent = false; sq.built = false; sq.skipped = false; sq.goAfterBuild = false;
  sq.highlights = o.highlights !== false;
  sq.step = '';
  seqSetReel(sq, o.rend);
  if (!o.fresh) { toStandings(sq, o.now, true); return sq; }
  sq.step = 'winner';
  sq.t0 = o.now;
  return sq;
}

/**
 * The reel the host chose (the client's round end; it may come a moment after the round's end is seen),
 * unless the player turned the highlights off. Only before the reel has begun. Its clips are looked for
 * among this page's snapshots when the reel starts (the last clip's end comes HL.POST_S after the round's
 * end, during the winner): see takeClips.
 */
export function seqSetReel(sq, rend) {
  if (!rend || !Array.isArray(rend.c) || sq.hadReel || sq.step === 'reel' || sq.step === 'standings') return;
  sq.hadReel = true;
  if (sq.highlights) sq.reelClips = rend.c;
}

/** The reel's clips this page has the snapshots for (src/net/replay.js storeCollect); the others are left out. */
function takeClips(sq) {
  sq.clips = []; sq.reelS = 0;
  for (const c of sq.reelClips) {
    const out = { t: [], s: [] };
    const n = sq.collect ? sq.collect(c[CL.F], c[CL.L], out) : 0;
    if (!n) continue; // this page lacks the snapshots (joined late, a new host, a gap): left out
    const playS = clipPlayS(c, sq.slow);
    sq.clips.push({ c, list: { t: out.t, s: out.s }, n, playS });
    sq.reelS += playS;
  }
}

/** Straight to the standings (a hand-over in the middle of the sequence; built at once with `built`). */
export function seqToStandings(sq, now, built = true) {
  if (sq.step === 'winner' || sq.step === 'reel') toStandings(sq, now, built);
}

/** To the standings (built at once with `built`, or with reduced motion). */
function toStandings(sq, now, built = false) {
  sq.step = 'standings';
  sq.t0 = now;
  sq.ci = -1;
  sq.buildT0 = now;
  sq.built = built || sq.reduced;
}

/** Moves the sequence on to `now` (ms). */
export function seqTick(sq, now) {
  if (sq.step === 'winner' && now - sq.t0 >= HL.WINNER_S * 1000) {
    takeClips(sq);
    if (sq.clips.length) { sq.step = 'reel'; sq.t0 = now; sq.reelT0 = now; startClip(sq, 0, now); } else toStandings(sq, now);
  }
  if (sq.step === 'reel') {
    // The next clip once this one has played; the standings after the last.
    while (sq.ci < sq.clips.length && now - sq.clipT0 >= sq.clips[sq.ci].playS * 1000) {
      const next = sq.ci + 1;
      const at = sq.clipT0 + sq.clips[sq.ci].playS * 1000;
      if (next >= sq.clips.length) { toStandings(sq, now); break; }
      startClip(sq, next, at);
    }
  }
  if (sq.step === 'standings' && !sq.built && now - sq.buildT0 >= buildS(sq) * 1000) sq.built = true;
  if (sq.step === 'standings' && sq.built && sq.goAfterBuild) sq.go = true;
  return sq;
}

/** How long the standings' build-up takes (s): Respawn's final table counts its points up first. */
export const buildS = (sq) => (sq.respawn ? SEQ.COUNT_S + SEQ.SLIDE_S + 0.5 : SEQ.BUILD_S);

function startClip(sq, i, at) {
  sq.ci = i;
  sq.clipT0 = at;
  sq.clipNo++;
}

/**
 * A press of skip: during the winner or the highlights, to the standings (this page only); during the
 * standings' build-up, to its end; once built, 'go' (the page asks to go on: alone in the room the next
 * round starts at once). Returns what it did: 'standings', 'built', 'go' or ''.
 */
export function seqSkip(sq, now, alone = false) {
  if (sq.step === 'winner' || sq.step === 'reel') {
    sq.skipped = sq.step === 'reel' || sq.reelClips.length > 0;
    // Alone in the room (solo): skipping goes on at once once the standings are built (0.1.00 brief).
    sq.goAfterBuild = alone;
    toStandings(sq, now);
    return 'standings';
  }
  if (sq.step === 'standings' && !sq.built) { sq.built = true; if (alone) sq.goAfterBuild = true; return 'built'; }
  if (sq.step === 'standings') { sq.go = true; return 'go'; }
  return '';
}

/** The clip playing now and where in the match it is (host s), and the reel's progress (0..1); null outside the reel. */
export function seqClip(sq, now, out) {
  if (sq.step !== 'reel' || sq.ci < 0 || sq.ci >= sq.clips.length) return null;
  const k = sq.clips[sq.ci];
  const e = Math.max(0, (now - sq.clipT0) / 1000);
  out.clip = k;
  out.index = sq.ci;
  out.T = clipHostTime(k.c, e, sq.slow);
  out.slowNow = sq.slow && out.T >= k.c[CL.M] * C.DT - HL.SLOW_S - 1e-9 && out.T < k.c[CL.M] * C.DT;
  out.progress = sq.reelS > 0 ? Math.min(1, (now - sq.reelT0) / 1000 / sq.reelS) : 1;
  out.fresh = out.no !== sq.clipNo;
  out.no = sq.clipNo;
  return out;
}

/**
 * Where in the match (host s) clip c is after e s of playing it: at speed 1, except the last HL.SLOW_S
 * before its moment, at HL.SLOW_RATE (with `slow`).
 */
export function clipHostTime(c, e, slow = true) {
  const f = c[CL.F] * C.DT, m = c[CL.M] * C.DT, l = c[CL.L] * C.DT;
  if (!slow) return Math.min(l, f + e);
  const s = Math.min(HL.SLOW_S, Math.max(0, m - f)); // the slow part's length in the match
  const a = m - s - f;                              // played at speed 1 before it
  if (e <= a) return f + e;
  const slowReal = s / HL.SLOW_RATE;
  if (e <= a + slowReal) return f + a + (e - a) * HL.SLOW_RATE;
  return Math.min(l, m + (e - a - slowReal));
}

// ---- The standings' order (pure) ------------------------------------------------------------------

/**
 * The order of the standings: by round wins, then hits in the match, then lives kept this round, then
 * seat. rows: [{ seat, wins, hits, lives, team }]. With teams: blocks by the team's wins (its members
 * share them), then its hits and its lives added up, then team A first; members inside by hits, lives,
 * seat. Returns [{ team (-1 free-for-all), seats: [...] }]: one block per player in free-for-all.
 */
export function standingsOrder(rows, teams = false) {
  const cmp = (a, b) => b.wins - a.wins || b.hits - a.hits || b.lives - a.lives || a.seat - b.seat;
  if (!teams) return rows.slice().sort(cmp).map((r) => ({ team: -1, seats: [r.seat] }));
  const blocks = [0, 1].map((t) => {
    const m = rows.filter((r) => r.team === t);
    return {
      team: t, members: m.slice().sort((a, b) => b.hits - a.hits || b.lives - a.lives || a.seat - b.seat),
      wins: m.reduce((x, r) => Math.max(x, r.wins), 0), hits: m.reduce((x, r) => x + r.hits, 0), lives: m.reduce((x, r) => x + r.lives, 0),
    };
  }).filter((b) => b.members.length);
  blocks.sort((a, b) => b.wins - a.wins || b.hits - a.hits || b.lives - a.lives || a.team - b.team);
  return blocks.map((b) => ({ team: b.team, seats: b.members.map((r) => r.seat) }));
}

/**
 * The rows of a round's standings from the page's view: now (wins, the match's hits, lives kept) and
 * before this round (its win and its hits taken off; lives not known, so equal). rh: this round's hits
 * per seat (the host's round end), or null (then 0).
 */
export function standingsRows(players, winners, rh) {
  const now = [], before = [];
  for (const p of players) {
    const won = winners.includes(p.seat) ? 1 : 0;
    const h = rh && rh[p.seat] > 0 ? rh[p.seat] : 0;
    now.push({ seat: p.seat, wins: p.wins, hits: p.hits, lives: p.alive ? p.lives : 0, team: p.team, roundHits: h, won: !!won });
    before.push({ seat: p.seat, wins: Math.max(0, p.wins - won), hits: Math.max(0, p.hits - h), lives: 0, team: p.team });
  }
  return { now, before };
}

/** The seats in a block order, flat. */
export const flatOrder = (blocks) => blocks.reduce((a, b) => a.concat(b.seats), []);
