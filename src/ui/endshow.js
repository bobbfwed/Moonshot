// What the end of a round looks like (0.1.00; the timeline is src/ui/sequence.js): the winner shown (his
// name large in his colour under a crown, "ROUND 2" small; in teams the team's mark and its members; "DRAW"
// when the round was shared), the highlights' frame (thin bars top and bottom, a caption with the two colour
// marks and the moment's picture between them, the names, a thin progress line, a skip button), and the
// standings: a title, one row per player (place, colour or team mark, name, one pip per round win needed,
// this round's hits as "+2"), built up in front of you: the rows in their order before the round, the
// winner's row lit and his new pip popping in (a short rising sound), the rows sliding to their new order
// with a mark for who moved, the leader crowned and a player one win from the match with his last pip
// pulsing. Teams: one block per team with the team's pips, the members under it. After the last round the
// same panel is the final table (MATCH WON / MATCH LOST, the awards under it, AGAIN or LOBBY); in Respawn its
// points count up first and the rows then settle in order. More than four players on a short screen: two
// columns. With reduced motion everything is shown at its end at once.
// Text from players (names) goes in with textContent; the only markup set here is src/ui/pics.js's.
//
//   const show = createEndShow(hudRoot, { skip(), again(), lobby(), canAgain(), sound(name) })
//   show.update(view, ui, sq, clip)   each frame (ui: mySeat, names, online, owner, alone, demo, clock; clip: seqClip's)
//   show.winnerSeat(view)             the seat the winner shot follows (-1 for a draw)
import { h, setText, setClass, setStyle } from './dom.js';
import { SEAT_CSS } from '../render/render.js';
import { modeOf } from '../sim/index.js';
import { CL, CLIP_KINDS, HOWS, CF } from '../net/highlights.js';
import { pic, MARKS } from './pics.js';
import { pickAwards } from './awards.js';
import { SEQ, standingsOrder, standingsRows, buildS } from './sequence.js';

/** 1st, 2nd, 3rd, 4th. */
const ordinal = (n) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
/** The name to show for a seat: the lobby's, or in solo play YOU and CPU n (as the chips). */
const nameOf = (names, i, mySeat) => (names && names[i] ? names[i] : i === mySeat ? 'YOU' : `CPU ${i + 1}`);
/** A name cut to fit. */
const shortName = (name, max) => {
  const chars = Array.from(String(name || ''));
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}.` : chars.join('');
};
const teamMark = (team) => h('span', { class: `tm ${team === 1 ? 'b' : 'a'}`, 'aria-label': team === 1 ? 'team B' : 'team A' });

/** The winning sides of a round (a seat in free-for-all, a team in team play). */
function winSides(view) {
  const teams = view.rules.teams, out = [];
  for (const s of view.winners) {
    const pl = view.players[s];
    const k = teams && pl ? pl.team : s;
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

/** The seat the winner shot follows: the round's winner (in teams the winning team's last one standing); -1 for a draw. */
export function winnerSeat(view) {
  const sides = winSides(view);
  if (sides.length !== 1) return -1;
  let pick = -1;
  for (const s of view.winners) {
    const pl = view.players[s];
    if (!pl) continue;
    if (pick < 0) pick = s;
    if (pl.alive) { pick = s; break; }
  }
  return pick;
}

/** The award pictures and tips (as on the end panel since 0.0.09). */
const AWARD_PIC = { ring: ['plain', true], aim: ['aim', false], catch: ['catch', false], long: ['long', false] };
const AWARD_TIP = { ring: 'ring shots', aim: 'best aim (hits per throw)', catch: 'most catches', long: 'longest shot (s)' };

export function createEndShow(root, on) {
  const kc = (key) => `<span class="kc" aria-hidden="true">${key}</span>`;

  // ---- The winner -------------------------------------------------------------------------------
  const wCrown = h('span', { class: 'wn-crown', html: MARKS.crown });
  const wMark = h('span', { class: 'wn-mark' });
  const wName = h('div', { class: 'wn-name' });
  const wMates = h('div', { class: 'wn-mates hidden' });
  const wSub = h('div', { class: 'wn-sub' });
  const winnerEl = h('div', { id: 'winner', class: 'hidden', 'aria-live': 'polite' }, wCrown, h('div', { class: 'wn-line' }, wMark, wName), wMates, wSub);

  // ---- The highlights' frame ----------------------------------------------------------------------
  const progress = h('i');
  const capA = { node: h('span', { class: 'fm' }, h('i'), h('b', { class: 'tm a' })), name: h('span', { class: 'rp-name' }) };
  const capB = { node: h('span', { class: 'fm' }, h('i'), h('b', { class: 'tm a' })), name: h('span', { class: 'rp-name' }) };
  const capHow = h('span', { class: 'rp-how' });
  const capCount = h('span', { class: 'rp-count' });
  const caption = h('div', { class: 'rp-cap' }, capA.node, capA.name, capHow, capB.node, capB.name, capCount);
  const skipBtn = h('button', { class: 'btn', id: 'btn-seq-skip', title: 'skip the highlights (Esc or Enter)', 'aria-label': 'skip the highlights',
    html: `${MARKS.skip}<span class="sk-t">SKIP</span>${kc('ESC')}`, onclick: () => on.skip() });
  const replayEl = h('div', { id: 'replay', class: 'hidden', 'aria-hidden': 'true' },
    h('div', { class: 'rp-bar top' }), h('div', { class: 'rp-bar bottom' }, h('div', { class: 'rp-progress' }, progress)), caption);

  // ---- The standings ------------------------------------------------------------------------------
  const sTitle = h('div', { class: 'end-title' });
  const sSub = h('div', { class: 'end-sub' });
  const list = h('div', { class: 'st-list' });
  const awards = h('div', { class: 'awards hidden', 'aria-label': 'awards' });
  const again = h('button', { class: 'btn wide primary', id: 'end-again', onclick: () => on.again() }, 'AGAIN');
  const lobbyBtn = h('button', { class: 'btn wide primary', id: 'end-lobby', onclick: () => on.lobby() }, 'LOBBY');
  const buttons = h('div', { class: 'end-buttons hidden' }, again, lobbyBtn);
  const note = h('div', { class: 'end-note hidden' }, 'Back to the lobby in a moment');
  const panel = h('div', { id: 'standings', class: 'panel modal hidden', 'aria-label': 'standings' }, sTitle, sSub, list, awards, buttons, note);

  // Under help and the game menu (they open over everything).
  const before = root.querySelector('#help');
  for (const e of [winnerEl, replayEl, panel, skipBtn]) root.insertBefore(e, before);
  skipBtn.classList.add('hidden');

  /** A colour mark (with a team mark) for seat s in the caption; hidden for -1. */
  function setMark(m, view, s, names, mySeat) {
    const pl = s >= 0 ? view.players[s] : null;
    m.node.style.visibility = pl ? '' : 'hidden';
    setText(m.name, pl ? shortName(nameOf(names, s, mySeat), 10) : '');
    if (!pl) return;
    m.node.style.setProperty('--c', SEAT_CSS[s]);
    m.node.querySelector('b').className = pl.team === 1 ? 'tm b' : pl.team === 0 ? 'tm a' : 'tm hidden';
  }

  // ---- The standings' rows -------------------------------------------------------------------------
  /** The panel being shown: its key, rows by seat and team, the orders, the stage reached. */
  let S = null;

  /** Builds the standings for this round's end (or the final table): rows, their two orders, the title. */
  function build(view, ui, sq) {
    const teams = !!view.rules.teams, respawn = !modeOf(view.rules).lives;
    const rend = ui.rend;
    const rows = standingsRows(view.players, sq.final ? view.matchWinners : view.winners, rend ? rend.rh : null);
    let before, after;
    if (respawn) {
      // Respawn's final table: the points count up in seat order, then settle by place.
      const side = (p) => (teams ? view.players.filter((q) => q.team === p.team).reduce((a, q) => a + q.score, 0) : p.score);
      const blocksOf = (cmp) => {
        if (!teams) return view.players.slice().sort(cmp).map((p) => ({ team: -1, seats: [p.seat] }));
        const bl = [0, 1].map((t) => ({ team: t, seats: view.players.filter((p) => p.team === t).sort(cmp).map((p) => p.seat), total: view.players.filter((p) => p.team === t).reduce((a, q) => a + q.score, 0) })).filter((b) => b.seats.length);
        return cmp === bySeat ? bl : bl.sort((a, b) => b.total - a.total || a.team - b.team);
      };
      const bySeat = (a, b) => a.seat - b.seat;
      before = blocksOf(bySeat);
      after = blocksOf((a, b) => side(b) - side(a) || b.score - a.score || a.seat - b.seat);
    } else {
      before = standingsOrder(rows.before, teams);
      after = standingsOrder(rows.now, teams);
    }
    list.textContent = '';
    const need = view.rules.roundWins;
    const rowEls = [], headEls = [];
    const pips = (n) => { const a = []; for (let k = 0; k < Math.max(need, n); k++) a.push(h('b')); return a; };
    for (const r of rows.now) {
      const pl = view.players[r.seat];
      const pipEls = !respawn && !teams ? pips(r.wins) : [];
      const el = h('div', { class: `st-row${r.seat === ui.mySeat ? ' me' : ''}`, 'data-seat': String(r.seat) },
        h('span', { class: 'st-place' }),
        teams ? teamMark(pl.team) : h('span', { class: 'swatch' }),
        h('span', { class: 'st-name' }, shortName(nameOf(ui.names, r.seat, ui.mySeat), 12)),
        pipEls.length ? h('span', { class: 'st-pips' }, pipEls) : null,
        respawn ? h('span', { class: 'st-pts' }, '0') : h('span', { class: 'st-plus' }, r.roundHits > 0 && !sq.final ? `+${r.roundHits}` : ''),
        h('span', { class: 'st-move' }),
        h('span', { class: 'st-crown', html: MARKS.crown }));
      el.style.setProperty('--c', SEAT_CSS[r.seat]);
      list.append(el);
      rowEls[r.seat] = { el, pips: pipEls, place: el.querySelector('.st-place'), move: el.querySelector('.st-move'), pts: el.querySelector('.st-pts'), r, score: pl.score };
    }
    if (teams) {
      for (const t of [0, 1]) {
        const members = rows.now.filter((r) => r.team === t);
        if (!members.length) continue;
        const wins = members.reduce((a, r) => Math.max(a, r.wins), 0);
        const won = members.some((r) => r.won);
        const hits = members.reduce((a, r) => a + r.roundHits, 0);
        const total = view.players.filter((p) => p.team === t).reduce((a, p) => a + p.score, 0);
        const pipEls = respawn ? [] : pips(wins);
        const el = h('div', { class: 'st-row st-team', 'data-team': String(t) },
          h('span', { class: 'st-place' }), teamMark(t), h('span', { class: 'st-name' }, t ? 'TEAM B' : 'TEAM A'),
          pipEls.length ? h('span', { class: 'st-pips' }, pipEls) : null,
          respawn ? h('span', { class: 'st-pts' }, '0') : h('span', { class: 'st-plus' }, hits > 0 && !sq.final ? `+${hits}` : ''),
          h('span', { class: 'st-move' }),
          h('span', { class: 'st-crown', html: MARKS.crown }));
        list.append(el);
        headEls[t] = { el, pips: pipEls, place: el.querySelector('.st-place'), move: el.querySelector('.st-move'), pts: el.querySelector('.st-pts'), wins, won, score: total };
      }
    }
    // Two columns: more than four players on a short screen (as the end panel since 0.0.09).
    const short = innerHeight <= 420;
    const cols = short && view.players.length > 4 ? 2 : 1;
    const cs = getComputedStyle(list);
    const rowH = parseFloat(cs.getPropertyValue('--row-h')) || 24;
    const colW = parseFloat(cs.getPropertyValue('--col-w')) || 280;
    const gap = 16;
    S = { key: sq.key, final: sq.final, teams, respawn, before, after, rowEls, headEls, cols, rowH, colW, gap, stage: -1, need, view, pts: -1 };
    const slots = (order) => layout(order, S);
    S.slotsBefore = slots(before);
    S.slotsAfter = slots(after);
    let rowsN = 0;
    for (const v of Object.values(S.slotsAfter)) rowsN = Math.max(rowsN, v[2] + 1);
    setStyle(list, 'height', `${rowsN * rowH}px`);
    setStyle(list, 'width', `${cols * colW + (cols - 1) * gap}px`);
    // Places, before and after.
    S.placeBefore = places(before, rows.before, teams, respawn ? null : rows.before);
    S.placeAfter = respawn ? respawnPlaces(after, view) : places(after, rows.now, teams, rows.now);
    // Title and sub-line.
    const lifeMode = !respawn;
    const me = view.players[ui.mySeat];
    if (sq.final) {
      const won = view.matchWinners.includes(ui.mySeat);
      sTitle.className = 'end-title';
      if (me) {
        setText(sTitle, won ? 'MATCH WON' : 'MATCH LOST');
        sTitle.classList.add(won ? 'win' : 'lose');
        setText(sSub, lifeMode ? `${ordinal(me.place || 1)} in round ${view.round}  ·  ${me.hits} HITS` : `${ordinal(me.place || 1)}  ·  ${me.score} POINTS  ·  ${me.hits} HITS`);
      } else {
        setText(sTitle, 'MATCH');
        setText(sSub, lifeMode ? `${view.round} ROUNDS` : view.endReason === 'target' ? 'SCORE REACHED' : view.endReason === 'sudden' ? 'SUDDEN DEATH' : 'TIME');
      }
    } else {
      sTitle.className = 'end-title';
      setText(sTitle, `ROUND ${view.round}`);
      const draw = winSides(view).length !== 1;
      setText(sSub, `FIRST TO ${need}${view.endReason === 'time' ? '  ·  TIME' : ''}${draw ? '  ·  DRAW' : ''}`);
    }
    setClass(panel, 'final', sq.final);
    setClass(panel, 'two-col', cols === 2);
    setClass(panel, 'respawn', respawn);
    // The awards and the buttons (shown once the table is built).
    awards.textContent = '';
    if (sq.final) fillAwards(view);
    setClass(again, 'hidden', !!ui.demo || !on.canAgain());
    setClass(lobbyBtn, 'hidden', !ui.online || !ui.owner);
    setClass(note, 'hidden', true);
    setClass(buttons, 'hidden', true);
    setClass(awards, 'hidden', true);
    setClass(list, 'instant', true);
    apply(0, sq, ui);
    void list.offsetWidth; // the rows' first places are drawn before any slide
    setClass(list, 'instant', false);
  }

  /** Where each row goes for an order: { key: [x, y, row] } (key 's3' a seat, 't0' a team). */
  function layout(order, s) {
    const out = {};
    const put = (key, col, row) => { out[key] = [col * (s.colW + s.gap), row * s.rowH, row]; };
    if (!s.teams) {
      const n = order.length, per = s.cols === 2 ? Math.ceil(n / 2) : n;
      order.forEach((b, i) => put(`s${b.seats[0]}`, Math.floor(i / per), i % per));
    } else {
      let row = 0;
      order.forEach((b, bi) => {
        const col = s.cols === 2 ? bi : 0;
        let r = s.cols === 2 ? 0 : row;
        put(`t${b.team}`, col, r++);
        for (const seat of b.seats) put(`s${seat}`, col, r++);
        row = r;
      });
    }
    return out;
  }

  /** Places for an order: equal wins, hits and lives share a place (Last One Standing). */
  function places(order, rows, teams, keyRows) {
    const out = {};
    const keyOf = (seat) => { const r = keyRows.find((x) => x.seat === seat); return r ? `${r.wins}/${r.hits}/${r.lives}` : ''; };
    if (!teams) {
      let place = 0, prev = null;
      order.forEach((b, i) => { const k = keyOf(b.seats[0]); if (k !== prev) place = i + 1; prev = k; out[`s${b.seats[0]}`] = place; });
    } else order.forEach((b, i) => { out[`t${b.team}`] = i + 1; });
    return out;
  }
  /** Respawn's places: the simulation's own (by side score, then own score). */
  function respawnPlaces(order, view) {
    const out = {};
    for (const p of view.players) out[`s${p.seat}`] = p.place || 0;
    if (view.rules.teams) order.forEach((b, i) => { out[`t${b.team}`] = i + 1; });
    return out;
  }

  /** The awards under the final table (src/ui/awards.js). */
  function fillAwards(view) {
    const items = pickAwards(view.stats);
    for (const a of items) {
      const pl = view.players[a.seat];
      const [name, ring] = AWARD_PIC[a.kind];
      const item = h('div', { class: `aw aw-${a.kind}`, title: AWARD_TIP[a.kind], 'data-seat': String(a.seat) },
        h('span', { class: 'aw-pic', html: pic(name, ring) }), h('span', { class: 'swatch' }), pl && pl.team >= 0 ? teamMark(pl.team) : null, h('span', { class: 'aw-n' }, a.text));
      item.style.setProperty('--c', SEAT_CSS[a.seat]);
      awards.append(item);
    }
    S.awardsN = items.length;
  }

  /** Puts a row at its slot. */
  const place = (r, slot) => { if (slot) setStyle(r.el, 'transform', `translate(${slot[0]}px, ${slot[1]}px)`); };

  /**
   * The build-up's stage (0 the rows in the old order, 1 the win in, 2 the slide, 3 the leader, 4 built)
   * applied to the rows; Respawn's points count up during stage 0.
   */
  function apply(stage, sq, ui) {
    const s = S;
    if (s.respawn && stage === 0) {
      // The count-up (text only when a number changes).
      const k = Math.min(1, Math.max(0, (ui.now - sq.buildT0) / 1000 / SEQ.COUNT_S));
      const step = Math.round(k * 40);
      if (step !== s.pts) {
        s.pts = step;
        for (const r of s.rowEls) if (r && r.pts) setText(r.pts, String(Math.round(r.score * step / 40)));
        for (const r of s.headEls) if (r && r.pts) setText(r.pts, String(Math.round(r.score * step / 40)));
      }
    }
    if (stage === s.stage) return;
    const from = s.stage;
    s.stage = stage;
    const after = stage >= 2;
    const slots = after ? s.slotsAfter : s.slotsBefore;
    const placesNow = after ? s.placeAfter : s.placeBefore;
    const lit = (r) => (s.final ? r.r && s.view.matchWinners.includes(r.r.seat) : r.r && r.r.won);
    const crownSeat = (() => {
      const first = s.after[0];
      if (!first) return '';
      if (s.final) return s.teams ? `t${first.team}` : s.view.matchWinners.length === 1 ? `s${s.view.matchWinners[0]}` : '';
      if (s.respawn) return s.teams ? `t${first.team}` : `s${first.seats[0]}`;
      const leadWins = s.teams ? (s.headEls[first.team] ? s.headEls[first.team].wins : 0) : s.rowEls[first.seats[0]].r.wins;
      return leadWins > 0 ? (s.teams ? `t${first.team}` : `s${first.seats[0]}`) : '';
    })();
    const rowsOf = [];
    s.rowEls.forEach((r, seat) => { if (r) rowsOf.push([`s${seat}`, r]); });
    s.headEls.forEach((r, t) => { if (r) rowsOf.push([`t${t}`, r]); });
    for (const [key, r] of rowsOf) {
      place(r, slots[key]);
      const p = placesNow[key];
      setText(r.place, s.respawn && !after ? '' : p ? String(p) : '');
      // The win going in (stage 1): the winner's newest pip pops in.
      const wins = key[0] === 't' ? r.wins : r.r.wins;
      const won = key[0] === 't' ? r.won : r.r.won;
      const shownWins = stage >= 1 || !won || s.final ? wins : wins - 1;
      for (let k = 0; k < r.pips.length; k++) {
        setClass(r.pips[k], 'on', k < shownWins);
        setClass(r.pips[k], 'pop', stage >= 1 && from < 1 && won && !s.final && k === wins - 1 && stage < 4);
        // One win from the match: the last empty pip pulses (stage 3 on).
        setClass(r.pips[k], 'point', stage >= 3 && !s.final && wins === s.need - 1 && k === wins);
      }
      setClass(r.el, 'lit', stage >= 1 && (key[0] === 't' ? (s.final ? s.view.matchWinners.some((q) => s.view.players[q] && s.view.players[q].team === Number(key.slice(1))) : r.won) : lit(r)));
      // Who moved (after the slide): a small up or down mark.
      let mv = '';
      if (after) {
        const b = s.slotsBefore[key], a = s.slotsAfter[key];
        const bi = b ? b[2] + (b[0] > 0 ? 100 : 0) : 0, ai = a ? a[2] + (a[0] > 0 ? 100 : 0) : 0;
        if (key[0] === 's' && !s.teams && bi !== ai) mv = ai < bi ? 'up' : 'down';
        if (key[0] === 't' && bi !== ai) mv = ai < bi ? 'up' : 'down';
      }
      if (r.mv !== mv) { r.mv = mv; r.move.className = `st-move ${mv}`; r.move.innerHTML = mv ? MARKS[mv] : ''; }
      setClass(r.el, 'crowned', stage >= 3 && key === crownSeat);
    }
    if (stage >= 1 && from < 1 && !s.final && rowsOf.some(([, r]) => (r.r ? r.r.won : r.won)) && on.sound) on.sound('pipRise');
    if (s.respawn && stage >= 1) for (const [, r] of rowsOf) if (r.pts) setText(r.pts, String(r.score));
    if (stage >= 4 && s.final) {
      setClass(awards, 'hidden', !s.awardsN);
      setClass(buttons, 'hidden', false);
      setClass(note, 'hidden', !ui.online || ui.owner);
    }
  }

  /** The build-up's stage at time `now`. */
  function stageAt(sq, now) {
    if (sq.built) return 4;
    const t = (now - sq.buildT0) / 1000;
    if (S && S.respawn) return t < SEQ.COUNT_S ? 0 : t < SEQ.COUNT_S + SEQ.SLIDE_S ? 2 : t < buildS(sq) ? 3 : 4;
    return t < SEQ.LIT_AT ? 0 : t < SEQ.SLIDE_AT ? 1 : t < SEQ.LEAD_AT ? 2 : 3;
  }

  // ---- Each frame -----------------------------------------------------------------------------------
  const cache = { step: '', key: '', clipNo: -1, prog: -1, skip: '', winnerKey: '' };

  function update(view, ui, sq, clip) {
    const step = view.ready ? sq.step : '';
    if (cache.step !== step) {
      cache.step = step;
      setClass(winnerEl, 'hidden', step !== 'winner');
      setClass(replayEl, 'hidden', step !== 'reel');
      setClass(panel, 'hidden', step !== 'standings');
      setClass(root, 'seq-winner', step === 'winner');
      setClass(root, 'seq-reel', step === 'reel');
      setClass(root, 'seq-standings', step === 'standings');
      if (step !== 'standings') S = null;
      // (A new room's first round has the same key as the last room's: the winner is set afresh each time.)
      if (step !== 'winner') cache.winnerKey = '';
    }
    // The winner (set once per round's end).
    if (step === 'winner' && cache.winnerKey !== sq.key) {
      cache.winnerKey = sq.key;
      const seat = winnerSeat(view);
      const lifeMode = modeOf(view.rules).lives;
      const label = lifeMode && !sq.final ? `ROUND ${view.round}` : sq.final && lifeMode ? `ROUND ${view.round}  ·  MATCH` : view.rules.teams ? 'RESPAWN  ·  TEAMS' : 'RESPAWN';
      wMark.textContent = '';
      if (seat < 0) {
        setText(wName, 'DRAW');
        setClass(wMates, 'hidden', true);
        winnerEl.style.setProperty('--c', '#9AA6C0');
        setClass(winnerEl, 'draw', true);
      } else {
        setClass(winnerEl, 'draw', false);
        const pl = view.players[seat];
        winnerEl.style.setProperty('--c', SEAT_CSS[seat]);
        // In teams: the team's last one standing large, his team-mates named under him.
        setText(wName, shortName(nameOf(ui.names, seat, ui.mySeat), 14));
        const mates = view.rules.teams && pl ? view.players.filter((p) => p.team === pl.team && p.seat !== seat).map((p) => shortName(nameOf(ui.names, p.seat, ui.mySeat), 10)) : [];
        if (view.rules.teams && pl) wMark.append(teamMark(pl.team));
        setText(wMates, mates.length ? `WITH  ${mates.join('  ·  ')}` : '');
        setClass(wMates, 'hidden', !mates.length);
        setClass(winnerEl, 'team', !!(view.rules.teams && pl));
      }
      setText(wSub, `${label}${view.endReason === 'time' ? '  ·  TIME' : ''}`);
    }
    // The highlights' frame.
    if (step === 'reel' && clip) {
      if (cache.clipNo !== clip.no) {
        cache.clipNo = clip.no;
        const c = clip.clip.c;
        const kind = CLIP_KINDS[c[CL.KIND]], how = HOWS[c[CL.HOW]];
        setMark(capA, view, c[CL.A], ui.names, ui.mySeat);
        setMark(capB, view, c[CL.B], ui.names, ui.mySeat);
        const flags = c[CL.FLAGS];
        const extra = flags & (CF.JUMP | CF.DODGE) ? pic('jump') : '';
        capHow.innerHTML = pic(kind === 'self' ? how : how, !!(flags & CF.RING)) + extra;
        setClass(caption, 'self', kind === 'self');
        setClass(caption, 'rp-ring', !!(flags & CF.RING));
        setText(capCount, `${clip.index + 1}/${sq.clips.length}`);
      }
      const p = Math.round(clip.progress * 400);
      if (cache.prog !== p) { cache.prog = p; setStyle(progress, 'transform', `scaleX(${(p / 400).toFixed(4)})`); }
    }
    // The skip button: during the winner and the highlights; in the standings, alone in the room, it goes on.
    const skip = step === 'reel' || (step === 'winner' && sq.reelClips.length) ? 'skip' : step === 'standings' && ui.alone && !ui.demo && (!sq.final) ? 'next' : '';
    if (cache.skip !== skip) {
      cache.skip = skip;
      setClass(skipBtn, 'hidden', !skip);
      setClass(skipBtn, 'next', skip === 'next');
      setText(skipBtn.querySelector('.sk-t'), skip === 'next' ? 'NEXT' : 'SKIP');
      skipBtn.title = skip === 'next' ? 'the next round now (Esc or Enter)' : 'skip the highlights (Esc or Enter)';
    }
    // The standings.
    if (step === 'standings') {
      if (!S || S.key !== sq.key || S.final !== sq.final) build(view, ui, sq);
      const st = stageAt(sq, ui.now);
      if (sq.built && S.stage < 4) { setClass(list, 'instant', S.stage < 2); apply(4, sq, ui); void list.offsetWidth; setClass(list, 'instant', false); } else apply(st, sq, ui);
    }
  }

  return {
    update,
    winnerSeat,
    /** The elements, for checks and the names' layout (src/ui/names.js keeps clear of them). */
    el: { winner: winnerEl, replay: replayEl, standings: panel, skip: skipBtn },
    /** The standings' stage now (for checks): -1 none, 0..4. */
    stage: () => (S ? S.stage : -1),
    /** The standings as shown (for checks): the order after the round (blocks of seats), the title, the sub-line, the pips lit per seat. */
    shown: () => (S ? { order: S.after.map((b) => [b.team, ...b.seats]), title: sTitle.textContent, sub: sSub.textContent, stage: S.stage,
      pips: S.rowEls.map((r) => (r ? r.pips.filter((p) => p.classList.contains('on')).length : -1)), final: S.final } : null),
  };
}
