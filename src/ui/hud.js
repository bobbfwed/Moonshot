// The HUD: everything drawn in HTML over the 3D view. Player chips (lives, rocks held, round
// wins), the round clock, the round-trip readout, the power gauge, the countdown, the round-end
// and match-end panels, help, and the "rotate your phone" cover. It reads the client's view and
// the input state each frame and writes to the page only what changed. Text goes in with
// textContent; the only markup set directly is this file's own icons.
import { h, setText, setClass, setStyle } from './dom.js';
import { SEAT_CSS, OUTCOME_CSS } from '../render/render.js';
import { C, LAND_LIMIT_SPEED, LOST_SPEED, CIRCULAR_SPEED } from '../sim/index.js';
import { versionText } from '../version.js';

const ICONS = {
  flying: '<svg viewBox="0 0 24 24" class="ico"><ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-20 12 12)"></ellipse><circle cx="12" cy="12" r="3.2" class="fill"></circle></svg>',
  timer: '<svg viewBox="0 0 36 36" class="ring"><circle cx="18" cy="18" r="15" class="track"></circle><circle cx="18" cy="18" r="15" class="arc"></circle></svg>',
  restart: '<svg viewBox="0 0 24 24" class="ico"><path d="M19 12a7 7 0 1 1-2.05-4.95"></path><path d="M19 4.5v4h-4" class="join"></path></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico ico-pause"><path d="M9 6v12M15 6v12"></path></svg><svg viewBox="0 0 24 24" class="ico ico-play hidden"><path d="M8 5.5l11 6.5-11 6.5z" class="join"></path></svg>',
  left: '<svg viewBox="0 0 24 24" class="ico"><path d="M8 7a8 8 0 1 1-2.5 7"></path><path d="M4 4.5l4 2.5-1 4.5" class="join"></path></svg>',
  right: '<svg viewBox="0 0 24 24" class="ico"><path d="M16 7a8 8 0 1 0 2.5 7"></path><path d="M20 4.5l-4 2.5 1 4.5" class="join"></path></svg>',
  rotate: '<svg viewBox="0 0 48 48" class="ico big"><rect x="15" y="6" width="18" height="30" rx="3"></rect><path d="M8 40a18 18 0 0 0 26 2"></path><path d="M30 38l4 4-5 2" class="join"></path></svg>',
  drag: '<svg id="drag" class="hidden" aria-hidden="true"><line id="drag-line" x1="0" y1="0" x2="0" y2="0"></line><circle id="drag-origin" cx="0" cy="0" r="7"></circle><circle id="drag-tip" cx="0" cy="0" r="4"></circle></svg>',
};

/** m:ss for a number of seconds (rounded up). */
const fmtTime = (t) => {
  const s = Math.max(0, Math.ceil(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** 1st, 2nd, 3rd, 4th. */
const ordinal = (n) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;

/**
 * Builds the HUD inside `root`. `on` holds the buttons' actions:
 *   restart(), pause(), help(force), again(), canAgain(), chip(seat)
 * Returns { update(view, ui), layoutGauge(gaugeFrac), flashHit(seat), flashNoRock(seat),
 *   radarCanvas, turnLeft, turnRight }.
 */
export function createHud(root, on) {
  const el = {};
  const btn = (id, title, icon, fn) => h('button', { class: 'btn', id, title, 'aria-label': title, html: icon, onclick: fn });

  el.dragLayer = h('div', { class: 'drag-layer', html: ICONS.drag });
  el.players = h('div', { id: 'players' });
  el.rtt = h('div', { class: 'chip stat hidden', id: 'rtt', title: 'round trip to the host' }, h('small', null, 'RTT'), el.rttN = h('span', null, '--'));
  el.flying = h('div', { class: 'chip stat', id: 'flying', title: 'rocks in flight', html: ICONS.flying });
  el.flying.append(el.flyingN = h('span', null, '0'));
  el.timer = h('div', { class: 'chip stat', id: 'timer', title: 'round time', html: ICONS.timer });
  el.timer.append(el.timerN = h('span', { id: 'timer-n' }, '3:00'));
  el.timerArc = el.timer.querySelector('.arc');
  el.pause = btn('btn-pause', 'pause (P)', ICONS.pause, () => on.pause());
  el.restart = btn('btn-restart', 'restart (R)', ICONS.restart, () => on.restart());
  el.help = h('button', { class: 'btn', id: 'btn-help', title: 'help (H)', 'aria-label': 'help', onclick: () => on.help() }, h('span', { class: 'q' }, '?'));
  const topbar = h('div', { id: 'topbar' },
    h('div', { class: 'chip title' }, 'MOONSHOT'),
    el.players,
    h('div', { class: 'right-group' }, el.rtt, el.flying, el.timer, el.restart, el.pause, el.help));

  el.radarCanvas = h('canvas', { id: 'radar' });
  const radar = h('div', { id: 'radar-wrap', class: 'panel' }, el.radarCanvas);

  // Power gauge: zones laid out in drag space (so the gauge shows how far your finger travels).
  el.zDrop = h('div', { class: 'zone drop' }); el.zOrbit = h('div', { class: 'zone orbit' }); el.zEsc = h('div', { class: 'zone esc' });
  el.gCirc = h('div', { class: 'tick', title: 'ring speed' });
  el.gFill = h('div', { class: 'fill' }); el.gMarker = h('div', { class: 'marker' });
  el.lEsc = h('span', { class: 'z-esc' }, 'ESCAPE'); el.lOrbit = h('span', { class: 'z-orbit' }, 'ORBIT'); el.lDrop = h('span', { class: 'z-drop' }, 'DROP');
  el.gauge = h('div', { id: 'gauge', class: 'panel' },
    h('div', { class: 'g-head' }, 'PWR'),
    h('div', { class: 'g-body' },
      h('div', { class: 'g-labels' }, el.lEsc, el.lOrbit, el.lDrop),
      h('div', { class: 'g-bar' }, el.zDrop, el.zOrbit, el.zEsc, el.gCirc, el.gFill, el.gMarker)),
    h('div', { class: 'g-num' }, el.gSpeed = h('span', null, '--'), h('small', null, 'u/s')));

  el.left = btn('btn-left', 'turn view (Q)', ICONS.left, null);
  el.right = btn('btn-right', 'turn view (E)', ICONS.right, null);
  const turn = h('div', { id: 'turn' }, el.left, el.right);

  el.status = h('div', { id: 'status', class: 'chip hidden' });
  el.countLabel = h('div', { class: 'count-label' });
  el.countN = h('div', { class: 'count-n' });
  el.count = h('div', { id: 'count', class: 'hidden' }, el.countLabel, el.countN);

  const row = (key, text) => h('div', { class: 'row' }, h('span', { class: 'key' }, key), h('span', null, text));
  el.helpPanel = h('div', { id: 'help', class: 'panel modal hidden' },
    row('TAP', 'walk there'),
    row('DRAG', 'pull back, release: throw'),
    row('LEN', 'drag length = power'),
    row('WASD', 'walk'),
    row('Q E', 'turn view'),
    row('ESC', 'cancel throw'),
    row('CHIP', 'tap a player: watch them'),
    h('button', { class: 'btn wide', onclick: () => on.help(false) }, 'OK'),
    h('div', { class: 'version' }, `v${versionText()}`));

  // Round end: who took the round, and the tally.
  el.roundTitle = h('div', { class: 'end-title' });
  el.roundSub = h('div', { class: 'end-sub' });
  el.roundTally = h('div', { class: 'tally' });
  el.roundPanel = h('div', { id: 'round-end', class: 'panel modal hidden' }, el.roundTitle, el.roundSub, el.roundTally);

  // Match end: the winner, the tally, and another match.
  el.matchTitle = h('div', { class: 'end-title' });
  el.matchSub = h('div', { class: 'end-sub' });
  el.matchTally = h('div', { class: 'tally' });
  el.again = h('button', { class: 'btn wide primary', onclick: () => on.again() }, 'AGAIN');
  el.matchPanel = h('div', { id: 'match-end', class: 'panel modal hidden' }, el.matchTitle, el.matchSub, el.matchTally,
    h('div', { class: 'end-buttons' }, el.again));

  el.hud = h('div', { id: 'hud' }, topbar, radar, el.gauge, turn, el.status, el.count, el.helpPanel, el.roundPanel, el.matchPanel);
  el.rotate = h('div', { id: 'rotate', html: ICONS.rotate }, h('div', null, 'ROTATE'));
  root.append(el.dragLayer, el.hud, el.rotate);
  el.drag = el.dragLayer.querySelector('#drag');
  el.dragLine = el.dragLayer.querySelector('#drag-line');
  el.dragOrigin = el.dragLayer.querySelector('#drag-origin');
  el.dragTip = el.dragLayer.querySelector('#drag-tip');
  el.pauseIco = el.pause.querySelector('.ico-pause');
  el.playIco = el.pause.querySelector('.ico-play');

  // ---- Player chips ------------------------------------------------------------------------------
  const chips = [];
  let chipKey = '';
  /** (Re)builds the chips when the number of seats, your seat or the rules change. */
  function buildChips(view, mySeat) {
    const key = `${view.players.length}/${mySeat}/${view.rules.lives}/${view.rules.roundWins}`;
    if (key === chipKey) return;
    chipKey = key;
    el.players.textContent = '';
    chips.length = 0;
    for (let i = 0; i < view.players.length; i++) {
      const lives = [], ammo = [], wins = [];
      for (let k = 0; k < view.rules.lives; k++) lives.push(h('span', { class: 'pip on' }));
      for (let k = 0; k < C.MAX_CARRY; k++) ammo.push(h('i'));
      for (let k = 0; k < view.rules.roundWins; k++) wins.push(h('b'));
      const chip = h('div', { class: `chip pchip${i === mySeat ? ' me' : ''}`, onclick: () => on.chip(i) },
        h('div', { class: 'pips' }, lives), h('div', { class: 'ammo' }, ammo), h('div', { class: 'wins', title: 'rounds won' }, wins),
        i === mySeat ? h('span', { class: 'tag' }, 'YOU') : null);
      chip.style.setProperty('--c', SEAT_CSS[i]);
      el.players.append(chip);
      chips.push({ chip, lives, ammo, wins, l: -1, a: -1, w: -1, alive: null, watch: null });
    }
  }

  /** Lights `n` of a row of marks. */
  const light = (marks, n) => { for (let k = 0; k < marks.length; k++) setClass(marks[k], 'on', k < n); };

  /** Restarts a CSS animation class on an element. */
  function pulse(node, name) {
    node.classList.remove(name);
    void node.offsetWidth; // restart the animation
    node.classList.add(name);
  }

  /** A tally of round wins: one line per seat, its colour and its wins. */
  function fillTally(node, view, highlight) {
    node.textContent = '';
    for (const pl of view.players) {
      const marks = [];
      for (let k = 0; k < Math.max(view.rules.roundWins, pl.wins); k++) marks.push(h('b', { class: k < pl.wins ? 'on' : '' }));
      const line = h('div', { class: `t-row${highlight.includes(pl.seat) ? ' win' : ''}` },
        h('span', { class: 'swatch' }), h('span', { class: 'wins' }, marks), h('span', { class: 't-n' }, String(pl.wins)));
      line.style.setProperty('--c', SEAT_CSS[pl.seat]);
      node.append(line);
    }
  }

  // ---- Per-frame update ----------------------------------------------------------------------------
  const cache = { flying: -1, secs: -1, low: null, gauge: '', gOutcome: '', gLive: -1, gRing: null, fill: -1, status: '', count: '', round: '', match: '', rtt: -2 };

  /**
   * ui: { mySeat, followSeat, paused, helpOpen, demo, showRtt, input (from createInput),
   *       aim: { speed } | null (the aim drawn), outcome, clock, hurt }
   */
  function update(view, ui) {
    if (!view.ready) return;
    buildChips(view, ui.mySeat);
    for (let i = 0; i < chips.length; i++) {
      const cv = chips[i], pl = view.players[i];
      if (!pl) continue;
      if (cv.l !== pl.lives) { cv.l = pl.lives; light(cv.lives, pl.lives); }
      if (cv.a !== pl.carried) { cv.a = pl.carried; light(cv.ammo, pl.carried); }
      if (cv.w !== pl.wins) { cv.w = pl.wins; light(cv.wins, pl.wins); }
      if (cv.alive !== pl.alive) { cv.alive = pl.alive; setClass(cv.chip, 'out', !pl.alive); }
      const watch = i === ui.followSeat && i !== ui.mySeat;
      if (cv.watch !== watch) { cv.watch = watch; setClass(cv.chip, 'watch', watch); }
    }
    let flying = 0;
    for (const r of view.rocks) if (r.mode === 'flying') flying++;
    if (cache.flying !== flying) { cache.flying = flying; setText(el.flyingN, flying); }
    const remain = view.roundLeft;
    const secs = Math.ceil(remain);
    if (cache.secs !== secs) {
      cache.secs = secs;
      setText(el.timerN, fmtTime(remain));
      el.timerArc.style.strokeDashoffset = String(94.25 * (1 - remain / view.rules.roundTime));
    }
    const low = remain < 20 && view.phase === 'play';
    if (cache.low !== low) { cache.low = low; setClass(el.timer, 'low', low); }
    // Round trip readout.
    setClass(el.rtt, 'hidden', !ui.showRtt);
    if (ui.showRtt) {
      const t = view.rtt > 0 ? Math.round(view.rtt) : -1;
      if (cache.rtt !== t) { cache.rtt = t; setText(el.rttN, t >= 0 ? t : '--'); }
    }

    // Gauge.
    const input = ui.input;
    // (Compared as numbers and short names first, so nothing is built unless it changed.)
    let live = 0, outcome = '', ring = false, pct = 0, speed = -1;
    if (ui.aim) {
      live = 2;
      outcome = ui.outcome;
      ring = ui.demo || input.ptr.id === null ? Math.abs(ui.aim.speed - CIRCULAR_SPEED) < 0.01 : input.aim.detent;
      speed = Math.round(ui.aim.speed * 100);
      // Your own aim: the marker follows the finger's travel exactly.
      pct = input.aim.active ? 100 * Math.max(0, Math.min(1, (input.aim.len - 26) / input.power.usable)) : 100 * input.gaugeFrac(ui.aim.speed);
    } else if (input.aim.active) { live = 1; outcome = 'cancel'; }
    if (cache.gLive !== live || cache.gOutcome !== outcome || cache.gRing !== ring) {
      cache.gLive = live; cache.gOutcome = outcome; cache.gRing = ring;
      const shaking = el.gauge.classList.contains('empty');
      el.gauge.className = `panel${live ? ` live ${outcome}` : ''}${ring ? ' detent' : ''}${shaking ? ' empty' : ''}`;
      el.gMarker.style.background = live === 2 ? OUTCOME_CSS[outcome] : '';
    }
    if (cache.speed !== speed) { cache.speed = speed; setText(el.gSpeed, speed < 0 ? '--' : (speed / 100).toFixed(2)); }
    const fill = Math.round(pct * 10);
    if (cache.fill !== fill) {
      cache.fill = fill;
      const fillStr = `${(fill / 10).toFixed(1)}%`;
      el.gFill.style.height = fillStr;
      el.gMarker.style.bottom = `calc(${fillStr} - 1px)`;
    }

    // Slingshot line on screen.
    if (input.aim.active && input.ptr.id !== null) {
      setClass(el.drag, 'hidden', false);
      const p = input.ptr;
      el.dragLine.setAttribute('x1', p.x0); el.dragLine.setAttribute('y1', p.y0);
      el.dragLine.setAttribute('x2', p.x); el.dragLine.setAttribute('y2', p.y);
      el.dragOrigin.setAttribute('cx', p.x0); el.dragOrigin.setAttribute('cy', p.y0);
      el.dragTip.setAttribute('cx', p.x); el.dragTip.setAttribute('cy', p.y);
      el.dragOrigin.setAttribute('r', input.aim.valid ? 7 : 26);
    } else setClass(el.drag, 'hidden', true);

    // Status chip.
    const me = view.players[ui.mySeat];
    let status = '';
    if (ui.paused || ui.helpOpen) status = 'PAUSED';
    else if (ui.demo) status = 'DEMO';
    else if (ui.mySeat < 0) status = 'WATCHING';
    else if (me && !me.alive && view.phase === 'play') status = 'OUT · WATCHING';
    if (cache.status !== status) {
      cache.status = status;
      setText(el.status, status);
      setClass(el.status, 'hidden', !status);
    }

    // Countdown, then GO for a moment.
    let count = '';
    if (view.phase === 'countdown') count = String(Math.max(1, Math.ceil(view.phaseLeft)));
    else if (view.phase === 'play' && view.time - view.playStartTick * C.DT < 0.6) count = 'GO';
    if (cache.count !== count) {
      cache.count = count;
      setClass(el.count, 'hidden', !count);
      setText(el.countN, count);
      setText(el.countLabel, `ROUND ${view.round}`);
    }

    // Round end panel.
    const roundKey = view.phase === 'roundEnd' ? `${view.round}` : '';
    if (cache.round !== roundKey) {
      cache.round = roundKey;
      setClass(el.roundPanel, 'hidden', !roundKey);
      if (roundKey) {
        const won = view.winners.includes(ui.mySeat);
        el.roundTitle.className = 'end-title';
        if (ui.mySeat >= 0) {
          setText(el.roundTitle, won ? (view.winners.length > 1 ? 'TIE' : 'WIN') : 'LOST');
          el.roundTitle.classList.add(won ? 'win' : 'lose');
        } else setText(el.roundTitle, `ROUND ${view.round}`);
        setText(el.roundSub, `ROUND ${view.round}${view.endReason === 'time' ? '  ·  TIME' : ''}`);
        fillTally(el.roundTally, view, view.winners);
      }
    }

    // Match end panel.
    const matchKey = view.phase === 'matchEnd' ? `${view.round}/${view.matchWinners.join()}` : '';
    if (cache.match !== matchKey) {
      cache.match = matchKey;
      setClass(el.matchPanel, 'hidden', !matchKey);
      if (matchKey) {
        const won = view.matchWinners.includes(ui.mySeat);
        el.matchTitle.className = 'end-title';
        if (ui.mySeat >= 0) {
          setText(el.matchTitle, won ? 'MATCH WON' : 'MATCH LOST');
          el.matchTitle.classList.add(won ? 'win' : 'lose');
          const pl = view.players[ui.mySeat];
          setText(el.matchSub, `${ordinal(pl.place || 1)} in round ${view.round}  ·  ${pl.hits} HITS`);
        } else {
          setText(el.matchTitle, 'MATCH');
          setText(el.matchSub, `${view.round} ROUNDS`);
        }
        fillTally(el.matchTally, view, view.matchWinners);
        setClass(el.again, 'hidden', !!ui.demo || !on.canAgain());
      }
    }

    setClass(el.helpPanel, 'hidden', !ui.helpOpen);
    setClass(el.pauseIco, 'hidden', ui.paused);
    setClass(el.playIco, 'hidden', !ui.paused);
    setClass(el.hud, 'hurt', ui.hurt);
    setClass(el.hud, 'spectating', ui.mySeat < 0 || (me && !me.alive));
  }

  /** Places the gauge's zones and labels from the orbital speeds (call on resize). */
  function layoutGauge(gaugeFrac) {
    const pct = (v) => 100 * gaugeFrac(v);
    const pLand = pct(LAND_LIMIT_SPEED), pLost = pct(LOST_SPEED);
    el.zDrop.style.cssText = `bottom:0;height:${pLand}%`;
    el.zOrbit.style.cssText = `bottom:${pLand}%;height:${pLost - pLand}%`;
    el.zEsc.style.cssText = `bottom:${pLost}%;height:${100 - pLost}%`;
    setStyle(el.gCirc, 'bottom', `${pct(CIRCULAR_SPEED)}%`);
    setStyle(el.lDrop, 'bottom', `${pLand / 2}%`);
    setStyle(el.lOrbit, 'bottom', `${(pLand + pLost) / 2}%`);
    setStyle(el.lEsc, 'bottom', `${(pLost + 100) / 2}%`);
  }

  return {
    update,
    layoutGauge,
    radarCanvas: el.radarCanvas,
    turnLeft: el.left,
    turnRight: el.right,
    /** A player was hit: their chip flashes. */
    flashHit(seat) { if (chips[seat]) pulse(chips[seat].chip, 'flash'); },
    /** No rock to throw: your rock marks blink and the gauge shakes. */
    flashNoRock(seat) {
      if (chips[seat]) pulse(chips[seat].chip, 'noammo');
      pulse(el.gauge, 'empty');
    },
  };
}
