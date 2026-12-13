// The interface check: headless Edge pages driven with trusted input (as a person's), at desktop
// and phone sizes. It takes screenshots of the lobby (host and guest), the solo panel and a match,
// measures that nothing overflows sideways or is cut off at narrow widths, and presses every
// lobby and solo control to see it does what it should (guests cannot change the host's
// settings), then plays: taps to walk and drags to throw. Prints PASS or FAIL per check and the
// counts, and exits non-zero on a failure.
//
// Usage: node tools/uicheck.mjs --out=<folder for pictures> [--base=http://localhost:5173/] [--only=lobby,solo,controls,match]
//   Without --base it starts tools/serve.mjs on a spare port bound to this computer and stops it.
// Built on the helpers of tools/pair.mjs (no packages).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, launchBrowser, randomCode, sleep } from './pair.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
const OUT = arg('out');
const ONLY = (arg('only') || 'lobby,solo,controls,match').split(',');
const results = [];
const counts = {};
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return ok;
};
const count = (k, n = 1) => { counts[k] = (counts[k] || 0) + n; };

/** What sticks out sideways or is cut off on the page now (elements wider than the screen, or past its right edge). */
const OVERFLOW = `(() => {
  const W = document.documentElement.clientWidth;
  const out = [];
  const scroller = document.querySelector('body[data-screen="lobby"] .lobby, body[data-screen="menu"] .screen');
  if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) out.push('screen scrolls sideways ' + scroller.scrollWidth + '>' + scroller.clientWidth);
  for (const e of document.querySelectorAll('#lobby-root *, #menu-root *')) {
    const r = e.getBoundingClientRect();
    if (!r.width || getComputedStyle(e).visibility === 'hidden') continue;
    if (r.right > W + 1 || r.left < -1) out.push((e.id || e.className || e.tagName) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
  }
  return out.slice(0, 6);
})()`;

/** True if the element is on the page, at least 44 by 44 css px (or `min`), and can be reached by scrolling. */
const reachable = (sel, min = 44) => `(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.offsetParent !== null);
  if (!els.length) return 'none';
  const W = document.documentElement.clientWidth;
  for (const e of els) {
    e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect();
    if (r.width < ${min} - 0.5 || r.height < ${min} - 0.5) return 'small ' + (e.id || e.className) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
    if (r.right > W + 1 || r.left < -1) return 'cut ' + (e.id || e.className);
  }
  return 'ok ' + els.length;
})()`;

const SIZES = {
  desk: [1280, 720, false], land: [844, 390, true], land2: [640, 360, true], tall: [360, 740, true],
  w320: [320, 640, true], w345: [345, 700, true], w412: [412, 860, true],
};

async function hostRoom(browser, base, code, size) {
  const p = await browser.newPage();
  await p.setSize(...size.slice(0, 2), { touch: size[2] });
  await p.goto(`${base}?local=host&code=${code}&name=Host`);
  await p.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 15000);
  return p;
}

/** The host's lobby set up as in the brief: teams on, 8 seats, all filled (computer players), a guest maybe. */
async function fillLobby(p) {
  await p.eval(`(() => { const c = __moonshot.client; c.setCfg({ seats: 8, teams: true, world: 'giant' }); return true; })()`);
  await sleep(300);
  for (let i = 1; i < 8; i++) {
    await p.eval(`(() => { const c = __moonshot.client; const s = c.lobby.seats[${i}]; if (s && s.kind === 'open') c.setSeat(${i}, 'bot'); return true; })()`);
    await sleep(60);
  }
  await p.eval(`(() => { const c = __moonshot.client; c.setLevel(2, 'hard'); c.setLevel(3, 'easy'); return true; })()`);
  await sleep(300);
}

async function main() {
  if (OUT) mkdirSync(OUT, { recursive: true });
  const shot = async (page, name) => { if (OUT) await page.shot(join(OUT, `${name}.png`)); };
  const server = arg('base') ? null : await startServer();
  const base = arg('base') || server.base;
  const browser = await launchBrowser();
  console.log(`interface check, ${base}`);
  try {
    // ---- The lobby at every size: the host's (teams, 8 seats) and a guest's ----------------------
    if (ONLY.includes('lobby')) {
      const code = randomCode();
      const host = await hostRoom(browser, base, code, SIZES.desk);
      await host.eval('__moonshot.client.setCfg({ seats: 8 })');
      const guest = await browser.newPage();
      await guest.setSize(1280, 720);
      await guest.goto(`${base}?local=join&code=${code}&name=Guest`);
      await guest.waitFor('__moonshot.screen === "lobby"', 15000);
      await fillLobby(host);
      await sleep(1500); // the world pictures are drawn a moment later
      for (const [key, size] of Object.entries(SIZES)) {
        await host.setSize(size[0], size[1], { touch: size[2] });
        await guest.setSize(size[0], size[1], { touch: size[2] });
        await sleep(700);
        await host.eval('(document.querySelector(".lobby") || document.body).scrollTo(0, 0)');
        await guest.eval('(document.querySelector(".lobby") || document.body).scrollTo(0, 0)');
        const ov = await host.eval(OVERFLOW), ovg = await guest.eval(OVERFLOW);
        check(`host's lobby at ${size[0]}x${size[1]}: nothing sticks out sideways`, ov.length === 0, ov.join('; '));
        check(`guest's lobby at ${size[0]}x${size[1]}: nothing sticks out sideways`, ovg.length === 0, ovg.join('; '));
        for (const sel of ['.lobby-head .btn.leave', '.swatch', '.seat .btn.sm', '.wcard', '.seg-btn', '#seats-up', '#lobby-action']) {
          const r = await host.eval(reachable(sel));
          check(`host's lobby at ${size[0]}x${size[1]}: ${sel} reachable, 44 px`, r.startsWith('ok'), r);
        }
        if (['desk', 'land', 'tall', 'w345', 'w320'].includes(key)) {
          await host.eval('(document.querySelector(".lobby") || document.body).scrollTo(0, 0)');
          await guest.eval('(document.querySelector(".lobby") || document.body).scrollTo(0, 0)');
          await sleep(150);
          await shot(host, `lobby-host-${size[0]}x${size[1]}`);
          await shot(guest, `lobby-guest-${size[0]}x${size[1]}`);
          if (key === 'tall' || key === 'w345') {
            await host.eval('(() => { const l = document.querySelector(".lobby"); l.scrollTo(0, l.scrollHeight); })()');
            await sleep(150);
            await shot(host, `lobby-host-${size[0]}x${size[1]}-end`);
          }
        }
      }
      await guest.close();
      await host.close();
    }

    // ---- The solo panel ------------------------------------------------------------------------
    if (ONLY.includes('solo')) {
      const p = await browser.newPage();
      for (const key of ['land', 'tall', 'desk', 'w345']) {
        const size = SIZES[key];
        await p.setSize(size[0], size[1], { touch: size[2] });
        await p.goto(`${base}?name=Solo`);
        await p.waitFor('__moonshot.screen === "menu"', 10000);
        await p.press('#btn-solo');
        await p.waitFor('!!document.querySelector("#solo-start")', 5000);
        await sleep(1500);
        const ov = await p.eval(OVERFLOW);
        check(`solo panel at ${size[0]}x${size[1]}: nothing sticks out sideways`, ov.length === 0, ov.join('; '));
        for (const sel of ['.wcard', '#solo-bots-up', '#solo-level .seg-btn', '#solo-mode .seg-btn', '#solo-start', '#solo-back']) {
          const r = await p.eval(reachable(sel));
          check(`solo panel at ${size[0]}x${size[1]}: ${sel} reachable, 44 px`, r.startsWith('ok'), r);
        }
        await p.eval('(document.querySelector(".solo") || document.body).scrollTo(0, 0)');
        await sleep(100);
        await shot(p, `solo-${size[0]}x${size[1]}`);
      }
      await p.close();
    }

    if (ONLY.includes('controls')) await controls(browser, base, shot);
    if (ONLY.includes('match')) await match(browser, base, shot);
  } catch (e) {
    check('the check ran', false, e.stack || e.message);
  } finally {
    await browser.close();
    if (server) server.stop();
  }
  console.log(`COUNTS ${JSON.stringify(counts)}`);
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `${failed} check(s) FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
  process.exit(failed ? 1 : 0);
}

/** Presses every lobby and solo control (trusted input) at three sizes and checks what it did. */
async function controls(browser, base, shot) {
  for (const key of ['desk', 'land', 'tall']) {
    const size = SIZES[key];
    const tag = `${size[0]}x${size[1]}`;
    const code = randomCode();
    const host = await hostRoom(browser, base, code, size);
    const guest = await browser.newPage();
    await guest.setSize(size[0], size[1], { touch: size[2] });
    await guest.goto(`${base}?local=join&code=${code}&name=Guest`);
    await guest.waitFor('__moonshot.screen === "lobby"', 15000);
    await sleep(800);
    const cfg = (p) => p.eval('JSON.stringify(__moonshot.client.lobby.cfg)').then(JSON.parse);
    const seats = (p) => p.eval('JSON.stringify(__moonshot.client.lobby.seats)').then(JSON.parse);
    const press = async (p, sel, what) => { await p.press(sel); count(what); await sleep(250); };
    // World cards and the new layout.
    for (const id of ['pebble', 'random', 'twin']) {
      await press(host, `.wcard[data-world="${id}"]`, 'world card');
      check(`${tag}: world card ${id}`, (await cfg(host)).world === id);
    }
    const s0 = (await cfg(host)).worldSeed;
    await press(host, '#world-seed', 'new seed');
    check(`${tag}: new layout changes the seed`, (await cfg(host)).worldSeed !== s0);
    // Mode and its settings.
    await press(host, '#set-mode .seg-btn[data-v="respawn"]', 'mode');
    check(`${tag}: mode Respawn`, (await cfg(host)).mode === 'respawn');
    await press(host, '#set-match .seg-btn[data-v="480"]', 'mode setting');
    await press(host, '#set-target .seg-btn[data-v="0"]', 'mode setting');
    let c = await cfg(host);
    check(`${tag}: match 8:00, no target`, c.matchTime === 480 && c.scoreTarget === 0);
    await press(host, '#set-mode .seg-btn[data-v="lms"]', 'mode');
    await press(host, '#set-rounds .seg-btn[data-v="5"]', 'mode setting');
    await press(host, '#set-round .seg-btn[data-v="120"]', 'mode setting');
    c = await cfg(host);
    check(`${tag}: Last One Standing, 5 rounds, 2:00`, c.mode === 'lms' && c.roundWins === 5 && c.roundTime === 120);
    // Seats up to 8, and back.
    for (let i = 0; i < 6; i++) await press(host, '#seats-up', 'seat count');
    check(`${tag}: seats to 8`, (await cfg(host)).seats === 8);
    const upDisabled = await host.eval('document.querySelector("#seats-up").disabled');
    check(`${tag}: no more than 8`, upDisabled === true);
    for (let i = 0; i < 3; i++) await press(host, '#seats-down', 'seat count');
    check(`${tag}: seats down to 5`, (await cfg(host)).seats === 5);
    // Teams, moving a seat, even out.
    await press(host, '#set-teams .seg-btn[data-v="true"]', 'teams switch');
    check(`${tag}: teams on`, (await cfg(host)).teams === true);
    const before = (await seats(host)).map((s) => s.team);
    await press(host, '.seat:nth-child(1) .team-btn', 'move seat between teams');
    const after = (await seats(host)).map((s) => s.team);
    check(`${tag}: the host moved a seat to the other team`, JSON.stringify(before) !== JSON.stringify(after));
    // Make it lopsided, then even out.
    await host.eval('(() => { const c = __moonshot.client; c.lobby.seats.forEach((s, i) => c.setTeam(i, 0)); return true; })()');
    await sleep(400);
    await press(host, '#lobby-even', 'even out');
    const t = (await seats(host)).map((s) => s.team);
    const a = t.filter((x) => x === 0).length, b = t.length - a;
    check(`${tag}: even out balances (${a} and ${b})`, Math.abs(a - b) <= 1);
    // The guest switches his own team while not ready; cannot once ready.
    const gSeat = await guest.eval('__moonshot.client.seat');
    const gTeam0 = (await seats(host))[gSeat].team;
    await press(guest, '.seat.me .team-btn', 'guest switches own team');
    const gTeam1 = (await seats(host))[gSeat].team;
    check(`${tag}: the guest switched his own team`, gTeam1 !== gTeam0);
    // Level per computer seat.
    await host.eval('(() => { const c = __moonshot.client; c.lobby.seats.forEach((s, i) => { if (s.kind === "open") c.setSeat(i, "bot"); }); return true; })()');
    await sleep(500);
    const lv0 = (await seats(host)).map((s) => s.level).join();
    await press(host, '.seat.bot .level-btn', 'level per computer seat');
    const lv1 = (await seats(host)).map((s) => s.level).join();
    check(`${tag}: a computer seat's level changed`, lv0 !== lv1, `${lv0} -> ${lv1}`);
    // The guest cannot change the host's settings: his buttons are disabled; forced messages are refused.
    const gDisabled = await guest.eval('[...document.querySelectorAll(".wcard, .seg-btn, #seats-up, #seats-down, .level-btn")].every((b) => b.disabled || b.offsetParent === null)');
    check(`${tag}: the guest's settings controls are read-only`, gDisabled === true);
    const hostCfg = JSON.stringify(await cfg(host));
    await guest.eval('(() => { const c = __moonshot.client; c.setCfg({ world: "frost", mode: "respawn", teams: false, seats: 2 }); c.setLevel(2, "easy"); c.evenTeams(); return true; })()');
    await sleep(500);
    check(`${tag}: settings sent by the guest change nothing`, JSON.stringify(await cfg(host)) === hostCfg);
    // Earlier controls: colour, ready, chat, settings, kick, start, leave.
    const myColor = (await seats(guest))[gSeat].color;
    const freeColor = await guest.eval('[...document.querySelectorAll(".swatch")].findIndex((b) => !b.disabled && !b.classList.contains("on"))');
    await press(guest, `.swatch:nth-child(${freeColor + 1})`, 'colour');
    check(`${tag}: the guest picked a colour`, (await seats(host))[gSeat].color === freeColor && freeColor !== myColor);
    await press(guest, '#lobby-action', 'ready');
    check(`${tag}: the guest is ready`, (await seats(host))[gSeat].ready === true);
    const gTeamR = (await seats(host))[gSeat].team;
    await guest.eval('__moonshot.client.setTeam(__moonshot.client.seat, 1 - __moonshot.client.lobby.seats[__moonshot.client.seat].team)');
    await sleep(400);
    check(`${tag}: a ready guest cannot switch team`, (await seats(host))[gSeat].team === gTeamR);
    const gotChat = await guest.eval('(() => { const i = document.querySelector(".lobby-chat input, .chat-input"); return !!i; })()');
    if (gotChat) {
      await guest.press('.chat-input');
      await guest.type('hello host');
      await guest.key('Enter', 'Enter', '\r');
      count('chat');
      await host.waitFor('__moonshot.client.chatLines.some((l) => l.text === "hello host")', 4000).then(() => check(`${tag}: chat from the guest reaches the host`, true)).catch((e) => check(`${tag}: chat`, false, e.message));
    }
    await press(host, '.lobby-gear', 'settings');
    const setOpen = await host.eval('__moonshot.settings.isOpen');
    check(`${tag}: the settings panel opens`, setOpen === true);
    await host.key('Escape', 'Escape');
    await sleep(200);
    // Start (the guest is ready): both go to the match.
    await press(host, '#lobby-action', 'start');
    await host.waitFor('__moonshot.screen === "game"', 8000).catch(() => {});
    const both = (await host.eval('__moonshot.screen')) === 'game' && (await guest.waitFor('__moonshot.screen === "game"', 8000).catch(() => false));
    check(`${tag}: start takes both into the match`, !!both);
    // Leave from the guest's game menu (a phone held upright is asked to turn sideways for a match: it does).
    if (size[1] > size[0]) { await guest.setSize(size[1], size[0], { touch: true }); await sleep(400); }
    await press(guest, '#btn-menu', 'menu');
    await press(guest, '#menu-leave', 'leave');
    check(`${tag}: leave takes the guest to the menu`, (await guest.eval('__moonshot.screen')) === 'menu');
    // Kick: a second guest joins after the match, the host removes him.
    await host.eval('__moonshot.client.toLobby()');
    await host.waitFor('__moonshot.screen === "lobby"', 5000);
    const g2 = await browser.newPage();
    await g2.setSize(size[0], size[1], { touch: size[2] });
    await g2.goto(`${base}?local=join&code=${code}&name=Kickme`);
    await g2.waitFor('__moonshot.screen === "lobby"', 10000);
    await sleep(500);
    await press(host, '.seat.human:not(.me) .btn.danger', 'kick');
    const kicked = await g2.waitFor('__moonshot.overlay === "kicked" || __moonshot.screen !== "lobby"', 5000).catch(() => false);
    check(`${tag}: kick removes the guest`, !!kicked);
    await g2.close();
    await guest.close();
    await host.close();

    // The solo panel's controls.
    const p = await browser.newPage();
    await p.setSize(size[0], size[1], { touch: size[2] });
    await p.goto(`${base}?name=Solo`);
    await p.waitFor('__moonshot.screen === "menu"', 10000);
    await p.eval('localStorage.removeItem("moonshot.solo"); localStorage.removeItem("moonshot.played"); true');
    await press(p, '#btn-solo', 'solo panel');
    await p.waitFor('!!document.querySelector("#solo-start")', 5000);
    const lvl0 = await p.eval('document.querySelector("#solo-level .seg-btn.on").dataset.v');
    check(`${tag}: solo strength starts at easy for a first-time player`, lvl0 === 'easy', lvl0);
    await press(p, '.wcard[data-world="frost"]', 'solo world');
    await press(p, '#solo-bots-up', 'solo players');
    await press(p, '#solo-bots-up', 'solo players');
    await press(p, '#solo-level .seg-btn[data-v="hard"]', 'solo strength');
    await press(p, '#solo-mode .seg-btn[data-v="respawn"]', 'solo mode');
    await press(p, '#solo-start', 'solo start');
    await p.waitFor('__moonshot.screen === "game" && __moonshot.host && __moonshot.host.state', 8000);
    const st = JSON.parse(await p.eval('JSON.stringify({ world: __moonshot.host.state.rules.world, mode: __moonshot.host.state.rules.mode, n: __moonshot.host.state.players.length, lv: __moonshot.host.state.players.filter((q) => q.bot).map((q) => q.bot.level) })'));
    check(`${tag}: the solo match is what the panel said`, st.world === 'frost' && st.mode === 'respawn' && st.n === 6 && st.lv.every((l) => l === 'hard'), JSON.stringify(st));
    await p.eval('__moonshot.leave()');
    await p.waitFor('__moonshot.screen === "menu"', 5000);
    await press(p, '#btn-solo', 'solo panel');
    const kept = await p.eval('JSON.stringify({ w: document.querySelector(".wcard.on").dataset.world, n: document.querySelector("#solo-bots-n").textContent, l: document.querySelector("#solo-level .seg-btn.on").dataset.v, m: document.querySelector("#solo-mode .seg-btn.on").dataset.v })');
    check(`${tag}: the solo panel remembers the last choice`, kept === JSON.stringify({ w: 'frost', n: '5', l: 'hard', m: 'respawn' }), kept);
    await press(p, '#solo-back', 'solo back');
    check(`${tag}: back to the menu`, (await p.eval('!!document.querySelector("#btn-host")')) === true);
    await p.close();
  }
}

/** A match: screenshots (8 players, Respawn in teams, giant) and play with trusted input: taps and drags. */
async function match(browser, base, shot) {
  const p = await browser.newPage();
  for (const key of ['desk', 'land']) {
    const size = SIZES[key];
    await p.setSize(size[0], size[1], { touch: size[2] });
    await p.goto(`${base}?demo=1&players=8&world=giant&mode=respawn&teams=1&seed=5`);
    await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
    await sleep(9000);
    await shot(p, `match-respawn-teams-8-${size[0]}x${size[1]}`);
    // Tap a chip: its name shows.
    await p.press('.pchip:nth-child(3)');
    await sleep(150);
    const named = await p.eval('!!document.querySelector(".pchip.show-name")');
    check(`match ${size[0]}x${size[1]}: tapping a compact chip shows its name`, named);
    await shot(p, `match-respawn-teams-8-${size[0]}x${size[1]}-name`);
    // The chips, the scoreboard, the gauge, the radar and the buttons do not overlap.
    const ov = await p.eval(`(() => {
      const box = (s) => { const e = document.querySelector(s); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
      const hit = (a, b) => a && b && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
      const chips = [...document.querySelectorAll('.pchip')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
      const others = { gauge: box('#gauge'), radar: box('#radar-wrap'), turn: box('#turn'), right: box('.right-group'), board: box('#board') };
      const bad = [];
      for (const c of chips) for (const [k, o] of Object.entries(others)) if (hit(c, o)) bad.push('chip/' + k);
      if (hit(others.board, others.radar)) bad.push('board/radar');
      if (hit(others.board, others.gauge)) bad.push('board/gauge');
      return bad;
    })()`);
    check(`match ${size[0]}x${size[1]}: chips, scoreboard, gauge, radar and buttons do not overlap`, ov.length === 0, ov.join(', '));
  }
  // Play: a solo match at three sizes, 20+ drags and taps each, with trusted input.
  for (const key of ['desk', 'land', 'tall']) {
    const size = SIZES[key];
    if (key === 'tall') { await p.setSize(740, 360, { touch: true }); } else await p.setSize(size[0], size[1], { touch: size[2] });
    await p.goto(`${base}?solo=1&players=2&seed=3&world=standard&level=easy`);
    await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.phase === "play"', 15000);
    await sleep(500);
    const W = await p.eval('innerWidth'), H = await p.eval('innerHeight');
    let threw = 0, walked = 0, drags = 0, taps = 0, tries = 0;
    // The host's throws by this seat are counted from its own events.
    await p.eval('(() => { window.__thrown = 0; __moonshot.host.on("events", (evs) => { for (const e of evs) if (e.type === "thrown" && e.seat === __moonshot.client.seat) window.__thrown++; }); return true; })()');
    // Hand the player two rocks from the ground (the supply stays the same), so every drag can throw.
    const arm = () => p.eval('(() => { const st = __moonshot.host.state, s = __moonshot.client.seat, pl = st.players[s]; for (const r of st.rocks) { if (pl.carried >= 2) break; if (r.mode === "ground") { r.mode = "held"; r.holder = s; pl.carried++; } } return pl.carried; })()');
    // A point of ground near the player, on screen: the feet, moved a little left or right and down.
    const groundPoint = async (i) => { const m = await p.eval('JSON.stringify(__moonshot.render.measure(__moonshot.view, __moonshot.client.seat))').then(JSON.parse); return { x: m.width / 2 + ((i % 3) - 1) * m.size * 1.4, y: Math.min(m.height - 10, m.feet + m.size * (0.4 + 0.3 * (i % 2))) }; };
    for (let i = 0; i < 24; i++) {
      if (i % 2 === 0) {
        if ((await arm()) < 1) continue;
        tries++;
        const t0 = await p.eval('window.__thrown');
        // Drag (pull back) from the middle of the view, 60 to 150 px.
        const ang = i * 0.7, len = 60 + (i * 13) % 90;
        await p.drag(W / 2, H / 2, W / 2 + Math.cos(ang) * len, H / 2 + Math.sin(ang) * len, 8, 16);
        drags++;
        await sleep(350);
        if ((await p.eval('window.__thrown')) > t0) threw++;
      } else {
        const before = await p.eval('__moonshot.client._seq');
        const g = await groundPoint(i);
        if (p.touch) await p.tap(g.x, g.y); else await p.click(g.x, g.y);
        taps++;
        await sleep(250);
        if ((await p.eval('__moonshot.client._pending.some((c) => c.type === "walk") || __moonshot.client._seq > ' + before)) === true) walked++;
      }
      await sleep(150);
      if ((await p.eval('__moonshot.view.phase')) !== 'play') { await p.eval('__moonshot.restart()'); await p.waitFor('__moonshot.view.phase === "play"', 8000); }
    }
    count('drags', drags); count('taps', taps);
    check(`play at ${W}x${H}: taps walk (${walked} of ${taps})`, walked >= taps - 1);
    check(`play at ${W}x${H}: drags with a rock in hand throw (${threw} of ${tries})`, threw === tries && tries >= 10);
    const errs = await p.eval('__moonshot.errors');
    check(`play at ${W}x${H}: no page errors`, errs.length === 0, errs.slice(0, 2).join(' | '));
  }
  await p.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
