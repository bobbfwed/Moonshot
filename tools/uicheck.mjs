// The interface check: headless Edge pages driven with trusted input (as a person's), at desktop
// and phone sizes. It takes screenshots of the lobby (host and guest), the solo panel and a match,
// measures that nothing overflows sideways or is cut off at narrow widths, and presses every
// lobby and solo control to see it does what it should (guests cannot change the host's
// settings), then plays: taps to walk and drags to throw. Prints PASS or FAIL per check and the
// counts, and exits non-zero on a failure.
//
// Usage: node tools/uicheck.mjs --out=<folder for pictures> [--base=http://localhost:5173/] [--only=lobby,solo,controls,match,restart,moves,feel,skip,keys,names]
//   0.0.11: 'restart' also runs 'skip' (two pages of a Last One Standing round: both people knocked out, the host
//   skips, both pages show the same round end, and in the next round nobody is drawn faster than walking on either);
//   'moves' also runs 'keys' (key caps show with a mouse and not with touch; every key does its job: Z X , . turn
//   the view, Space jumps, E catches, Q swaps, P pauses, H helps, M mutes, R restarts, V watches the next player,
//   Enter skips); 'match' also runs 'names' (at 844x390, 740x360, 640x360 and 1280x720 the camera is turned so a
//   player goes behind cover, over the horizon and off screen: a name label never shows while the sight test
//   calls him hidden, and never overlaps a control or another label).
//   lobby (0.0.10) also checks the menu's settings gear overlaps and touches nothing, with and without Rejoin, at five sizes.
//   match (0.0.09) also checks the hit feed, the awards and the first-game coach at 844x390, 740x360, 640x360 and
//   1280x720 in both control schemes and both stick sides: nothing overlaps a control, the player or the planet's
//   centre, and the end panel with its awards fits without scrolling ('feel' runs only that part).
//   moves (0.0.07): both control schemes (joystick, tap to walk) and both joystick sides at phone
//   sizes with trusted multi-touch, and with a mouse at desktop size: the stick held in 8
//   directions walks the way the camera shows (standard and giant); letting go stops within 0.5 s;
//   the stick held while a second finger drags and throws; a tap on the planet walks only with tap
//   to walk; Jump held while another finger throws; Catch pressed opens a window. Screenshots of
//   each layout. Before each throw the player is given two rocks (from the ground, else from those
//   in the air) and the page must show one in hand; a throw that is still lost prints what the page
//   saw (pointer events, what the input module made of them, rocks in hand). Until 0.0.08 the rocks
//   came from the ground only: after twenty throws most rocks are still circling, the hand stayed
//   empty, the drag rightly did not throw, and the check counted a lost throw (it was the check).
//   restart: the owner's report of 0.0.06 ("after dying, restart, and you move extremely fast"): restart
//   from the top bar in solo play after being knocked out, while paused, twice in a row, in the
//   countdown, in the round-end pause and after the match; a rematch after going back to the lobby;
//   joining a second room after leaving the first. Each time the player walks and his speed as
//   drawn and on the host must be walking speed.
//   Without --base it starts tools/serve.mjs on a spare port bound to this computer and stops it.
// Built on the helpers of tools/pair.mjs (no packages).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, launchBrowser, randomCode, sleep } from './pair.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
const OUT = arg('out');
const ONLY = (arg('only') || 'lobby,solo,controls,match,restart,moves').split(',');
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
        for (const sel of ['.lobby-head .btn.leave', '.swatch', '.seat .btn.sm', '.wcard', '.seg-btn', '#set-rocks .seg-btn', '#seats-up', '#lobby-action']) {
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

    // ---- The menu's settings gear touches nothing (0.0.10) -------------------------------------
    if (ONLY.includes('lobby')) await gearCheck(browser, base, shot);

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
        for (const sel of ['.wcard', '#solo-bots-up', '#solo-level .seg-btn', '#solo-mode .seg-btn', '#solo-rocks .seg-btn', '#solo-start', '#solo-back']) {
          const r = await p.eval(reachable(sel));
          check(`solo panel at ${size[0]}x${size[1]}: ${sel} reachable, 44 px`, r.startsWith('ok'), r);
        }
        await p.eval('(document.querySelector(".solo") || document.body).scrollTo(0, 0)');
        await sleep(100);
        await shot(p, `solo-${size[0]}x${size[1]}`);
      }
      await p.close();
    }

    if (ONLY.includes('restart')) await restartCheck(browser, base);
    if (ONLY.includes('restart') || ONLY.includes('skip')) await skipCheck(browser, base, shot);
    if (ONLY.includes('moves')) await movesCheck(browser, base, shot);
    if (ONLY.includes('moves') || ONLY.includes('keys')) await keysCheck(browser, base, shot);
    if (ONLY.includes('match') || ONLY.includes('names')) await namesCheck(browser, base, shot);
    if (ONLY.includes('controls')) await controls(browser, base, shot);
    if (ONLY.includes('match')) await match(browser, base, shot);
    // Feel and feedback (0.0.09): part of 'match'; 'feel' runs it alone.
    if (ONLY.includes('match') || ONLY.includes('feel')) await feelCheck(browser, base, shot);
    // The end of a round (0.1.00): part of 'match' and 'feel'; 'endshow' runs it alone.
    if (ONLY.includes('match') || ONLY.includes('feel') || ONLY.includes('endshow')) await endShowCheck(browser, base, shot);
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

/**
 * The menu's gear must not overlap or touch any other control or text of the menu, with and without the
 * Rejoin button, at desktop, the phone sizes held sideways and an upright phone; and the menu must not
 * scroll sideways. Text is measured by the words' own box (a title's box spans the whole card).
 */
const GEAR = `(() => {
  const gear = document.querySelector('#btn-settings');
  if (!gear) return { error: 'no gear' };
  const g = gear.getBoundingClientRect();
  const hits = [];
  const test = (name, r) => {
    if (!r.width || !r.height) return;
    const gap = Math.max(r.left - g.right, g.left - r.right, r.top - g.bottom, g.top - r.bottom);
    if (gap < 2) hits.push(name + ' gap ' + gap.toFixed(1));
  };
  const root = document.querySelector('#menu-root');
  for (const e of root.querySelectorAll('button, input, label, small, .menu-version, .menu-status')) {
    if (e === gear || gear.contains(e) || e.offsetParent === null) continue;
    test(e.id || e.className || e.tagName, e.getBoundingClientRect());
  }
  const t = document.querySelector('.menu-title');
  const range = document.createRange();
  range.selectNodeContents(t);
  test('title text', range.getBoundingClientRect());
  return { hits, gear: [g.left, g.top, g.right, g.bottom].map(Math.round) };
})()`;
async function gearCheck(browser, base, shot) {
  const p = await browser.newPage();
  const sizes = [[1280, 720, false], [844, 390, true], [740, 360, true], [640, 360, true], [360, 740, true]];
  for (const rejoin of [false, true]) {
    for (const [w, h, touch] of sizes) {
      await p.setSize(w, h, { touch });
      await p.goto(`${base}?name=Pat&sound=0`);
      await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
      await p.eval(rejoin
        ? `localStorage.setItem('moonshot.lastRoom', JSON.stringify({ code: 'ABCDE', kind: 'local', at: Date.now(), host: '', next: '', gid: '', key: '' }))`
        : `localStorage.removeItem('moonshot.lastRoom')`);
      await p.goto(`${base}?name=Pat&sound=0`);
      await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
      await sleep(300);
      const shown = await p.eval('!!document.querySelector("#btn-rejoin")');
      const r = await p.eval(GEAR);
      const ov = await p.eval(OVERFLOW);
      const tag = `menu at ${w}x${h} ${rejoin ? 'with' : 'without'} Rejoin`;
      check(`${tag}: Rejoin is ${rejoin ? '' : 'not '}shown`, shown === rejoin);
      check(`${tag}: the gear overlaps and touches nothing`, !r.error && r.hits.length === 0, r.error || r.hits.join('; '));
      check(`${tag}: nothing sticks out sideways`, ov.length === 0, ov.join('; '));
    }
  }
  await p.eval(`localStorage.removeItem('moonshot.lastRoom')`);
  await p.close();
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
    // Special rocks off and on again (0.0.07).
    await press(host, '#set-rocks .seg-btn[data-v="false"]', 'special rocks');
    check(`${tag}: special rocks off`, (await cfg(host)).specialRocks === false);
    await press(host, '#set-rocks .seg-btn[data-v="true"]', 'special rocks');
    check(`${tag}: special rocks on`, (await cfg(host)).specialRocks === true);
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
    // The controls (0.0.07): the scheme and the stick's side, saved at once.
    await press(host, '#set-controls .seg-btn:nth-child(2)', 'controls setting');
    await press(host, '#set-controls .set-line:nth-child(3) .seg-btn:nth-child(1)', 'stick side setting');
    const pr = JSON.parse(await host.eval('localStorage.getItem("moonshot.prefs")') || '{}');
    check(`${tag}: the controls settings are saved (tap to walk, stick on the left)`, pr.controls === 'tap' && pr.stickSide === 'left', JSON.stringify(pr));
    await press(host, '#set-controls .seg-btn:nth-child(1)', 'controls setting');
    await press(host, '#set-controls .set-line:nth-child(3) .seg-btn:nth-child(2)', 'stick side setting');
    // Back to the defaults (the other checks' pages share this browser's storage).
    await host.eval('localStorage.removeItem("moonshot.prefs"); true');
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
    await press(p, '#solo-rocks .seg-btn[data-v="false"]', 'solo special rocks');
    await press(p, '#solo-start', 'solo start');
    await p.waitFor('__moonshot.screen === "game" && __moonshot.host && __moonshot.host.state', 8000);
    const st = JSON.parse(await p.eval('JSON.stringify({ world: __moonshot.host.state.rules.world, mode: __moonshot.host.state.rules.mode, n: __moonshot.host.state.players.length, lv: __moonshot.host.state.players.filter((q) => q.bot).map((q) => q.bot.level), plain: __moonshot.host.state.rocks.every((r) => r.kind === 0) })'));
    check(`${tag}: the solo match is what the panel said`, st.world === 'frost' && st.mode === 'respawn' && st.n === 6 && st.lv.every((l) => l === 'hard') && st.plain, JSON.stringify(st));
    await p.eval('localStorage.setItem("moonshot.solo", JSON.stringify({ ...JSON.parse(localStorage.getItem("moonshot.solo")), specialRocks: true })); true');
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
    await p.goto(`${base}?solo=1&players=2&seed=3&world=standard&level=easy&controls=tap`);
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

/**
 * In a page (0.0.09): the boxes (left, top, right, bottom in CSS px) of the controls, the hit feed, the
 * coach's x and ghost, the player (from his feet to his head, about as wide as tall), and where the
 * planet's centre is on the screen; and what overlaps what.
 */
const FEEL_BOXES = `(async () => {
  const sim = await import('./src/sim/index.js');
  const box = (e) => { if (!e || e.offsetParent === null && getComputedStyle(e).position !== 'fixed' || getComputedStyle(e).display === 'none' || getComputedStyle(e).visibility === 'hidden') return null; const r = e.getBoundingClientRect(); return r.width && r.height ? [r.left, r.top, r.right, r.bottom] : null; };
  const q = (s) => box(document.querySelector(s));
  const hit = (a, b) => a && b && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  const inside = (p, b) => p && b && p.x >= b[0] && p.x <= b[2] && p.y >= b[1] && p.y <= b[3] && p.z < 1;
  const controls = { pad: q('#pad'), stick: q('#stick'), gauge: q('#gauge'), radar: q('#radar-wrap'), turn: q('#turn'), top: q('#topbar'), board: q('#board') };
  const v = __moonshot.view, s = __moonshot.client.seat, pl = v.players[s], W = __moonshot.render.world;
  const g = W.radius + sim.height(W, pl.u);
  const a = __moonshot.render.project(pl.u.map((x) => x * g), {}), b = __moonshot.render.project(pl.u.map((x) => x * (g + 1.4)), {});
  const size = a.y - b.y;
  const player = [a.x - size * 0.45, b.y, a.x + size * 0.45, a.y];
  const centre = __moonshot.render.project([0, 0, 0], {});
  const lines = [...document.querySelectorAll('#feed .fd')].filter((e) => !e.classList.contains('hidden'));
  const feed = lines.length ? q('#feed') : null;
  const ghost = [...document.querySelectorAll('#coach .c-finger, #coach .c-pointer')].map((e) => (e.style.display === 'none' || e.style.opacity === '0' ? null : (() => { const r = e.getBoundingClientRect(); return r.width ? [r.left, r.top, r.right, r.bottom] : null; })())).find((x) => x) || null;
  const items = { feed, coachX: document.querySelector('#coach') && !document.querySelector('#coach').classList.contains('hidden') ? q('#coach-x') : null, ghost };
  const bad = [];
  for (const [k, o] of Object.entries(items)) {
    if (!o) continue;
    for (const [c, cb] of Object.entries(controls)) if (hit(o, cb)) bad.push(k + '/' + c);
    if (hit(o, player)) bad.push(k + '/player');
    if (k !== 'feed' && hit(o, feed)) bad.push(k + '/feed');
    if (inside(centre, o)) bad.push(k + '/planet centre');
    if (o[0] < -1 || o[1] < -1 || o[2] > innerWidth + 1 || o[3] > innerHeight + 1) bad.push(k + ' off screen');
  }
  return JSON.stringify({ bad, lines: lines.length, coach: __moonshot.coach().step, has: Object.fromEntries(Object.entries(items).map(([k, o]) => [k, !!o])) });
})()`;

/**
 * Feel and feedback (0.0.09) at 844x390, 740x360, 640x360 and 1280x720, in both control schemes and
 * both stick sides: the hit feed (four lines; beside Respawn's scoreboard with 8 players in teams,
 * and where the scoreboard would be in Last One Standing), the first-game coach's x and ghost (the
 * throw, and with tap to walk the tap) overlap no control, the player or the planet's centre; and
 * the end panel with its awards fits the screen without scrolling.
 */
async function feelCheck(browser, base, shot) {
  const p = await browser.newPage();
  const feedHits = JSON.stringify([{ type: 'hit', seat: 2, by: 1, kind: 0 }, { type: 'hit', seat: 3, by: 0, kind: 1, ring: true }, { type: 'hit', seat: 1, by: -1, meteor: true }, { type: 'hit', seat: 1, by: 2, kind: 2, frag: true, ring: true }]);
  const inject = `(() => { for (const e of ${feedHits}) __moonshot.client.fx.push({ tick: 1, lives: 2, ...e }); return true; })()`;
  const keep = '(() => { clearInterval(window.__keep); window.__keep = setInterval(() => { const st = __moonshot.host && __moonshot.host.state; if (!st) return; for (const o of st.players) { o.invuln = 9; o.lives = 9; } }, 300); return true; })()';
  const sizes = [[844, 390, true], [740, 360, true], [640, 360, true], [1280, 720, false]];
  for (const size of sizes) {
    for (const [scheme, side] of [['stick', 'right'], ['stick', 'left'], ['tap', 'right'], ['tap', 'left']]) {
      const tag = `${scheme}/${side} ${size[0]}x${size[1]}`;
      await p.setSize(size[0], size[1], { touch: size[2] });
      await p.goto(`${base}?name=Feel`);
      await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
      await p.eval(`localStorage.setItem('moonshot.prefs', JSON.stringify({ controls: '${scheme}', stickSide: '${side}' })); localStorage.removeItem('moonshot.coached'); true`);
      for (const q of ['players=8&world=giant&mode=respawn&teams=1', 'players=4&world=standard&mode=lms']) {
        await p.goto(`${base}?solo=1&seed=6&level=easy&${q}`);
        await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
        await p.eval(keep);
        await sleep(700);
        await p.eval(inject);
        // The coach's throw: looked at over its cycle (the ghost moves).
        let worst = { bad: [] }, coachSeen = false;
        for (let k = 0; k < 6; k++) {
          await sleep(380);
          const r = JSON.parse(await p.eval(FEEL_BOXES));
          if (r.coach === 'throw') coachSeen = true;
          if (r.bad.length > worst.bad.length || k === 0) worst = r;
        }
        const board = q.includes('respawn') ? 'beside the scoreboard' : 'no scoreboard';
        check(`feel ${tag} (${board}): the hit feed (${worst.lines} lines) and the coach's throw overlap no control, the player or the planet's centre`, worst.lines === 4 && coachSeen && worst.bad.length === 0, worst.bad.join(', '));
        if (size[0] === 844 || size[0] === 1280) await shot(p, `feel-${scheme}-${side}-${q.includes('respawn') ? 'respawn8' : 'lms4'}-${size[0]}x${size[1]}`);
      }
      // The coach's second step with tap to walk: a ghost tap beside the player.
      if (scheme === 'tap') {
        await p.eval('(() => { const st = __moonshot.host.state, s = __moonshot.client.seat, pl = st.players[s]; if (pl.carried < 1) { const r = st.rocks.find((k) => k.mode === "ground"); r.mode = "held"; r.holder = s; pl.carried = 1; pl.hand = [r.id]; } return true; })()');
        await sleep(300);
        await p.eval('(() => { const c = __moonshot.client, me = c.view.players[c.seat]; c.throwRock(me.facing, 3); return true; })()');
        await sleep(900);
        let worst = { bad: [] }, seen = false;
        for (let k = 0; k < 6; k++) {
          await sleep(380);
          const r = JSON.parse(await p.eval(FEEL_BOXES));
          if (r.coach === 'walk') seen = true;
          if (r.bad.length > worst.bad.length) worst = r;
        }
        check(`feel ${tag}: the coach's tap overlaps no control or the player`, seen && worst.bad.length === 0, worst.bad.join(', '));
      }
      // The end panel with the awards (8 players in teams: its tallest table), on the screen whole.
      if (scheme === 'stick' && side === 'right') {
        await p.goto(`${base}?solo=1&seed=6&level=easy&players=8&world=giant&mode=respawn&teams=1`);
        await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
        await p.eval(`(() => { const st = __moonshot.host.state; st.players.forEach((q, i) => { q.throws = 6 + i; q.hits = 2 + (i % 3); q.catches = i === 3 ? 2 : 0; q.rings = i === 5 ? 1 : 0; q.flightBest = 300 + 40 * i; }); st.phaseEndTick = st.tick + 2; st.players[0].score = 1; return true; })()`);
        // (0.1.00: the end panel is the standings become the final table, once the sequence has built it.)
        await p.waitFor('__moonshot.view.phase === "matchEnd" && __moonshot.seq().step === "standings" && __moonshot.seq().built && __moonshot.standings() && __moonshot.standings().stage === 4', 25000);
        await sleep(500);
        const fit = JSON.parse(await p.eval(`(() => { const e = document.querySelector('#standings'), a = document.querySelector('#standings .awards'), b = document.querySelector('#standings .end-buttons');
          const r = e.getBoundingClientRect(), ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
          return JSON.stringify({ top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), w: innerWidth, h: innerHeight, scroll: e.scrollHeight > e.clientHeight + 1,
            awards: a.children.length, inPanel: ra.top >= r.top && ra.bottom <= r.bottom, clear: ra.bottom <= rb.top + 0.5 }); })()`));
        check(`feel ${size[0]}x${size[1]}: the end panel with ${fit.awards} awards fits the screen without scrolling (8 players in teams)`, fit.awards === 3 && fit.top >= 0 && fit.bottom <= fit.h && fit.left >= 0 && fit.right <= fit.w && !fit.scroll && fit.inPanel && fit.clear, JSON.stringify(fit));
        await shot(p, `feel-awards-${size[0]}x${size[1]}`);
      }
    }
  }
  const errs = await p.eval('__moonshot.errors');
  check('feel: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await p.close();
}

/**
 * In a page (0.1.00): the boxes of the end-of-round sequence's pieces now (the winner shot, the replay's
 * caption, bars and skip button, the standings panel), the top bar's chips and buttons, and what overlaps
 * what or leaves the screen. `seat`: the player the camera follows (his pawn must stay clear of the winner's name).
 */
const SEQ_BOXES = `(async () => {
  const sim = await import('./src/sim/index.js');
  const box = (e) => { if (!e || getComputedStyle(e).display === 'none' || e.closest('.hidden')) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? [r.left, r.top, r.right, r.bottom] : null; };
  const q = (s) => box(document.querySelector(s));
  const hit = (a, b) => a && b && a[0] < b[2] - 0.5 && b[0] < a[2] - 0.5 && a[1] < b[3] - 0.5 && b[1] < a[3] - 0.5;
  const out = (a) => a && (a[0] < -0.5 || a[1] < -0.5 || a[2] > innerWidth + 0.5 || a[3] > innerHeight + 0.5);
  const step = __moonshot.seq().step;
  const items = { winner: q('#winner'), caption: q('#replay .rp-cap'), skip: q('#btn-seq-skip'), standings: q('#standings') };
  const chips = [...document.querySelectorAll('#players .pchip')].map(box).filter(Boolean);
  const top = { right: q('#topbar .right-group'), title: q('#topbar .chip.title'), clock: q('#timer') };
  const bars = { top: q('#replay .rp-bar.top'), bottom: q('#replay .rp-bar.bottom') };
  let pawn = null;
  if (step === 'winner') {
    const v = __moonshot.view, s = __moonshot.seq().winner, W = __moonshot.render.world;
    if (s >= 0 && v.players[s]) { const pl = v.players[s], g = W.radius + sim.height(W, pl.u);
      const a = __moonshot.render.project(pl.u.map((x) => x * g), {}), b = __moonshot.render.project(pl.u.map((x) => x * (g + 1.4)), {});
      const sz = a.y - b.y; pawn = [a.x - sz * 0.45, b.y, a.x + sz * 0.45, a.y]; }
  }
  const bad = [];
  for (const [k, o] of Object.entries(items)) {
    if (!o) continue;
    if (out(o)) bad.push(k + ' off screen');
    for (const [c, cb] of Object.entries(top)) if (hit(o, cb)) bad.push(k + '/top ' + c);
    for (const cb of chips) if (hit(o, cb)) { bad.push(k + '/chip'); break; }
    for (const [k2, o2] of Object.entries(items)) if (k2 > k && hit(o, o2)) bad.push(k + '/' + k2);
    if (pawn && hit(o, pawn)) bad.push(k + '/the winner');
  }
  const st = document.querySelector('#standings');
  const scroll = st && st.offsetParent !== null ? st.scrollHeight > st.clientHeight + 1 : false;
  if (scroll) bad.push('standings scroll');
  return JSON.stringify({ step, bad, has: Object.fromEntries(Object.entries(items).map(([k, o]) => [k, !!o])), bars: !!bars.top && !!bars.bottom, pawn: !!pawn });
})()`;

/**
 * The end of a round (0.1.00) at 844x390, 740x360, 640x360 and 1280x720, with 4 players, 8 players and 8 in
 * teams: the winner shot (clear of the top bar and of the winner himself), the replay's caption and skip
 * button (clear of each other and the top bar's buttons), the standings (clear of the skip button and the top
 * bar, on the screen whole, no scrolling) and, with 8 in teams, the final table with its awards.
 */
async function endShowCheck(browser, base, shot) {
  const p = await browser.newPage();
  const sizes = [[844, 390, true], [740, 360, true], [640, 360, true], [1280, 720, false]];
  const configs = [['4', 'players=4&world=standard&mode=lms'], ['8', 'players=8&world=giant&mode=lms'], ['8-teams', 'players=8&world=giant&mode=lms&teams=1']];
  // A moment for the reel: a rock of mine at seat 1's body; then the round ends on time (I keep the most lives).
  const STAGE = `(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed), me = __moonshot.client.seat;
    const v = st.players[me === 1 ? 2 : 1]; v.invuln = 0; const m = st.players[me];
    sim.setSeatKind(st, v.seat, 'human'); // he stands still for it
    let u = sim.slide(m.u, sim.anyPerp(m.u), 4 / W.radius)[0]; u = sim.freePoint(W, u, 0.5); v.u = u; v.gh = sim.height(W, u); v.target = null; v.path = null;
    const c = W.radius + v.gh + 0.7, t = sim.tangentToward(u, m.u).map((x) => -x); /* along the ground at him, away from me */ const rk = st.rocks.find((r) => r.mode === 'ground');
    rk.mode = 'flying'; rk.p = u.map((x, k) => x * c - t[k] * 2); rk.v = t.map((x) => x * 8); rk.owner = me; rk.releaseT = st.t; rk.meteor = false; return true; })()`;
  const END = (final) => `(() => { const st = __moonshot.host.state, me = __moonshot.client.seat; ${final ? 'st.rules.roundWins = 1; st.players.forEach((q, i) => { q.throws = 6 + i; q.hits = 2 + (i % 3); q.catches = i === 3 ? 2 : 0; q.rings = i === 5 ? 1 : 0; q.flightBest = 300 + 40 * i; });' : ''}
    for (const pl of st.players) { pl.lives = Math.min(pl.lives, 2); if (pl.bot) pl.bot.nextThink = st.t + 9; } st.players[me].lives = 3; st.players[me].invuln = 9; st.phaseEndTick = st.tick + 2; return true; })()`;
  for (const size of sizes) {
    await p.setSize(size[0], size[1], { touch: size[2] });
    for (const [tag, cfg] of configs) {
      const name = `${tag} ${size[0]}x${size[1]}`;
      await p.goto(`${base}?solo=1&seed=6&level=easy&${cfg}`);
      await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
      await p.eval('(() => { clearInterval(window.__keep); window.__keep = setInterval(() => { const st = __moonshot.host && __moonshot.host.state; if (!st || st.phase !== "play") return; const me = st.players[__moonshot.client.seat]; me.invuln = 9; me.lives = 3; }, 200); return true; })()');
      await sleep(900);
      await p.eval(STAGE);
      await sleep(1800);
      const final = tag === '8-teams';
      await p.eval(END(final));
      // The winner shot (looked at near its end, when the camera has swung to him).
      await p.waitFor('__moonshot.seq().step === "winner"', 8000);
      await sleep(1900);
      const w = JSON.parse(await p.eval(SEQ_BOXES));
      check(`end of a round, ${name}: the winner shot overlaps no chip, the top bar's buttons or the winner himself, and stays on the screen`, w.step === 'winner' && w.has.winner && w.bad.length === 0, JSON.stringify(w));
      if ([844, 1280].includes(size[0])) await shot(p, `end-winner-${tag}-${size[0]}x${size[1]}`);
      // The replay: its caption and skip button.
      const reel = await p.waitFor('__moonshot.seq().step === "reel" || __moonshot.seq().step === "standings"', 6000).then(() => p.eval('__moonshot.seq().step'));
      if (reel === 'reel') {
        await sleep(700);
        const r = JSON.parse(await p.eval(SEQ_BOXES));
        check(`end of a round, ${name}: the replay's bars, caption and skip button show, overlap neither each other nor the top bar's buttons, on the screen`, r.step === 'reel' && r.bars && r.has.caption && r.has.skip && r.bad.length === 0, JSON.stringify(r));
        if ([844, 1280].includes(size[0])) await shot(p, `end-replay-${tag}-${size[0]}x${size[1]}`);
      } else check(`end of a round, ${name}: the replay`, false, 'no reel played (the staged hit was not chosen)');
      // The standings, once built (alone in the room a skip would go on to the next round at once: none here).
      await p.waitFor('__moonshot.standings() && __moonshot.standings().stage === 4', 15000, 100);
      await sleep(final ? 600 : 100);
      const s = JSON.parse(await p.eval(SEQ_BOXES));
      const shown = JSON.parse(await p.eval('JSON.stringify(__moonshot.standings())'));
      const awards = await p.eval('document.querySelectorAll("#standings .aw").length');
      check(`end of a round, ${name}: the ${final ? 'final table with its awards' : 'standings'} on the screen whole, no scrolling, clear of the skip button and the top bar (${shown.title}; ${shown.order.length} rows${final ? `; ${awards} awards` : ''})`,
        s.has.standings && s.bad.length === 0 && (!final || (shown.final && awards === 3)), JSON.stringify(s));
      if ([844, 1280].includes(size[0])) await shot(p, `end-standings-${tag}-${size[0]}x${size[1]}`);
      count('end of a round checked');
    }
  }
  const errs = await p.eval('__moonshot.errors');
  check('end of a round: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await p.close();
}

/** In a page: walks to the far side and records the player's feet (as drawn, and on the host if this page hosts) for `ms`. */
const WALK_AND_RECORD = (ms) => `(() => { const c = __moonshot.client, u = c.view.players[c.seat].u; c.walk([-u[0] + 0.2, -u[1] + 0.3, -u[2]]);
  window.__m = []; const t0 = performance.now();
  const tick = () => { const s = c.seat; const h = __moonshot.host; window.__m.push([performance.now() - t0, h && h.state ? h.state.players[s].u.slice() : null, c.view.players[s].u.slice(), __moonshot.render.world ? __moonshot.render.world.radius : 10]);
    if (performance.now() - t0 < ${ms}) setTimeout(tick, 50); };
  tick(); return true; })()`;
/** The fastest speed (u/s over 0.25 s) in the record, as drawn (k = 2) or on the host (k = 1). */
const topSpeed = (m, k) => { let mx = 0; for (let i = 5; i < m.length; i++) { const a = m[i - 5], b = m[i]; if (!a[k] || !b[k]) continue;
  const d = b[3] * Math.acos(Math.min(1, a[k][0] * b[k][0] + a[k][1] * b[k][1] + a[k][2] * b[k][2])); mx = Math.max(mx, d / ((b[0] - a[0]) / 1000)); } return mx; };
/** One life left and a rock put on the body of seat `who` (the client's seat if -1). */
const KNOCK = (who) => `(() => { const st = __moonshot.host.state, s = ${who} >= 0 ? ${who} : __moonshot.client.seat, pl = st.players[s]; pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground'); const c = __moonshot.render.world.radius + pl.gh + 0.7; rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0];
  rk.owner = s === __moonshot.client.seat ? 1 - s : __moonshot.client.seat; rk.releaseT = -10; return true; })()`;

/** Restart and room changes never leave the player moving faster than walking (see the top of this file). */
async function restartCheck(browser, base) {
  const p = await browser.newPage();
  await p.setSize(1280, 720);
  // The client's match count before a restart: the measurement waits for a new match.
  const mark = (page) => page.eval('(() => { window.__ep = __moonshot.client ? __moonshot.client._epoch : -1; return true; })()');
  const measure = async (page, label) => {
    await page.waitFor('__moonshot.client._epoch !== window.__ep && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play" && __moonshot.view.time > 3.1 && __moonshot.view.time < 4.6 && __moonshot.view.players[__moonshot.client.seat] && __moonshot.view.players[__moonshot.client.seat].alive', 20000);
    await sleep(300);
    await page.eval(WALK_AND_RECORD(4000));
    await sleep(4300);
    const m = JSON.parse(await page.eval('JSON.stringify(window.__m)'));
    const drawn = topSpeed(m, 2), hosted = topSpeed(m, 1);
    check(`restart: ${label}: walking speed as drawn ${drawn.toFixed(2)} u/s${m[0][1] ? `, on the host ${hosted.toFixed(2)}` : ''}`, drawn > 2.5 && drawn < 3.6 && hosted < 3.6);
    count('restart scenarios');
  };
  for (const sc of ['knocked out', 'paused', 'twice', 'countdown', 'round end', 'match end']) {
    await p.goto(`${base}?solo=1&players=2&seed=3&world=standard&level=easy`);
    await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.phase === "play"', 15000);
    await sleep(1200);
    if (sc === 'knocked out') { await p.eval(KNOCK(-1)); await p.waitFor('!__moonshot.view.players[__moonshot.client.seat].alive', 5000); await sleep(1200); }
    if (sc === 'paused') { await p.key('p', 'KeyP'); await sleep(600); }
    if (sc === 'countdown') { await p.press('#btn-restart'); await sleep(500); }
    if (sc === 'round end') { await p.eval(KNOCK('1 - __moonshot.client.seat')); await p.waitFor('__moonshot.view.phase === "roundEnd"', 5000); await sleep(600); }
    if (sc === 'match end') { await p.eval('__moonshot.host.state.rules.roundWins = 1'); await p.eval(KNOCK('1 - __moonshot.client.seat')); await p.waitFor('__moonshot.view.phase === "matchEnd"', 5000); await sleep(1200); }
    await mark(p);
    await p.press('#btn-restart');
    if (sc === 'twice') { await sleep(150); await p.press('#btn-restart'); }
    await measure(p, `solo, ${sc}`);
  }
  // Rooms: a rematch after going back to the lobby; a second room after leaving the first.
  const code = randomCode();
  const host = await hostRoom(browser, base, code, SIZES.desk);
  const guest = await browser.newPage();
  await guest.setSize(1280, 720);
  await guest.goto(`${base}?local=join&code=${code}&name=Guest&auto=1`);
  await guest.waitFor('__moonshot.screen === "lobby"', 15000);
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await host.eval('__moonshot.client.start()');
  await guest.waitFor('__moonshot.screen === "game"', 10000);
  await sleep(4000);
  await host.eval('__moonshot.client.toLobby()');
  await guest.waitFor('__moonshot.screen === "lobby"', 8000);
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await mark(host); await mark(guest);
  await host.eval('__moonshot.client.start()');
  await guest.waitFor('__moonshot.screen === "game"', 10000);
  await Promise.all([measure(guest, 'a rematch after the lobby (guest)'), measure(host, 'a rematch after the lobby (host)')]);
  await guest.eval('__moonshot.leave()');
  await guest.waitFor('__moonshot.screen === "menu"', 5000);
  await host.close();
  const code2 = randomCode();
  const host2 = await hostRoom(browser, base, code2, SIZES.desk);
  await guest.goto(`${base}?local=join&code=${code2}&name=Guest&auto=1`);
  await guest.waitFor('__moonshot.screen === "lobby"', 15000);
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await mark(guest);
  await host2.eval('__moonshot.client.start()');
  await guest.waitFor('__moonshot.screen === "game"', 10000);
  await measure(guest, 'a second room after leaving the first');
  const errs = [...(await p.eval('__moonshot.errors')), ...(await guest.eval('__moonshot.errors')), ...(await host2.eval('__moonshot.errors'))];
  check('restart: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await guest.close(); await host2.close(); await p.close();
}

/** The middle of an element on the page, or null. */
const centreOf = (page, sel) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.offsetParent === null) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);

/** Angle (degrees) between where the player walked on the host and where the stick, read through the camera, pointed. */
const HEADING = (ang) => `(() => {
  const s = __moonshot.client.seat, u = __moonshot.host.state.players[s].u, u0 = window.__u0;
  let mx = u[0] - u0[0], my = u[1] - u0[1], mz = u[2] - u0[2];
  const d = mx * u[0] + my * u[1] + mz * u[2]; mx -= u[0] * d; my -= u[1] * d; mz -= u[2] * d;
  const ml = Math.hypot(mx, my, mz); if (ml < 1e-4) return 999;
  const fw = __moonshot.render.cam.fwd, up = __moonshot.render.cam.up;
  const rx = fw.y * up.z - fw.z * up.y, ry = fw.z * up.x - fw.x * up.z, rz = fw.x * up.y - fw.y * up.x;
  const f = -Math.sin(${ang}), r = Math.cos(${ang});
  let ex = fw.x * f + rx * r, ey = fw.y * f + ry * r, ez = fw.z * f + rz * r;
  const e2 = ex * u[0] + ey * u[1] + ez * u[2]; ex -= u[0] * e2; ey -= u[1] * e2; ez -= u[2] * e2;
  const el = Math.hypot(ex, ey, ez);
  return Math.acos(Math.max(-1, Math.min(1, (mx * ex + my * ey + mz * ez) / (ml * el)))) * 180 / Math.PI;
})()`;

/** Both control schemes and sides: walking by the stick, throwing with a second finger, jump and catch (see the top of this file). */
async function movesCheck(browser, base, shot) {
  const p = await browser.newPage();
  // Kept alive through the checks (invulnerability stays within what a snapshot may carry: 0-10 s), and
  // the computer player too: a stray throw that knocked him out would end the round, and nobody acts then.
  const keepAlive = '(() => { const s = __moonshot.client.seat; clearInterval(window.__keep); window.__keep = setInterval(() => { const q = __moonshot.host.state.players[s]; q.invuln = 9; for (const o of __moonshot.host.state.players) o.lives = 9; }, 400); return true; })()';
  // Two rocks in hand for the next throw: from the ground, or, when none lies there, from those in the
  // air or lost (0.0.08: after twenty throws most of the twelve rocks are still circling as ring shots;
  // taking only from the ground then left the hand empty, the drag rightly showed "no rock", and the
  // check counted a lost throw). Then the page must show a rock in hand before the gesture starts.
  const arm = `(() => { const st = __moonshot.host.state, s = __moonshot.client.seat, pl = st.players[s];
    for (const mode of ['ground', 'incoming', 'flying']) for (const r of st.rocks) {
      if (pl.carried >= 2) break;
      if (r.mode !== mode || (mode === 'flying' && r.meteor)) continue;
      r.mode = 'held'; r.holder = s; r.owner = -1; r.meteor = false; r.mp = null; r.timer = 0; r.seq = 0; r.armed = false; r.v[0] = 0; r.v[1] = 0; r.v[2] = 0;
      pl.carried++; pl.hand.push(r.id);
    }
    return pl.carried; })()`;
  const armed = async () => { await p.eval(arm); await p.waitFor('__moonshot.view.players[__moonshot.client.seat].carried >= 1', 3000).catch(() => {}); };
  const listenEvents = '(() => { window.__ev = { thrown: 0, jump: 0, catchOpen: 0 }; __moonshot.host.on("events", (evs) => { for (const e of evs) if (e.seat === __moonshot.client.seat && window.__ev[e.type] !== undefined) window.__ev[e.type]++; }); return true; })()';
  const ev = async (k) => (await p.eval(`window.__ev.${k}`));
  // A trace of what the page saw (pointer events and their targets, the client's throw and what it
  // answered, aims cancelled, the frame rate), printed only for a throw that was lost (0.0.08).
  const TRACE = `(() => { window.__tr = []; const L = (...a) => { window.__tr.push([Math.round(performance.now()), ...a]); if (window.__tr.length > 400) window.__tr.shift(); };
    // Each pointer event with what the input module makes of it just before: the finger it follows, whether it aims or drags, rocks in hand.
    const I = () => { const i = __moonshot.input, c = __moonshot.client, me = c && c.view.players[c.seat]; return [i.ptr.id, i.aim.active, i.ptr.dragging, me ? me.carried : -1]; };
    const moved = new Set();
    for (const t of ['pointerdown', 'pointerup', 'pointercancel']) addEventListener(t, (e) => { moved.delete(e.pointerId); L(t, e.pointerId, e.target && (e.target.id || e.target.tagName), ...I()); }, true);
    addEventListener('pointermove', (e) => { if (!moved.has(e.pointerId)) { moved.add(e.pointerId); L('pointermove', e.pointerId, ...I()); } }, true);
    addEventListener('pointerup', (e) => L('after-up', e.pointerId, ...I()));
    const c = __moonshot.client, thr = c.throwRock.bind(c), ca = c.cancelAim.bind(c);
    c.throwRock = (d, sp) => { const me = c.view.players[c.seat]; const r = thr(d, sp); L('throwRock', r, me && me.carried, c.view.phase, me && me.air, me && me.knocked); return r; };
    c.cancelAim = () => { L('cancelAim'); return ca(); };
    __moonshot.host.on('events', (evs) => { for (const e of evs) if (e.seat === c.seat && (e.type === 'thrown' || e.type === 'jump')) L('host:' + e.type); });
    return true; })()`;
  const traceMark = () => p.eval('(() => { window.__tr.push(["---", Math.round(__moonshot.fps), __moonshot.input.ptr.id, __moonshot.input.aim.active]); return true; })()');
  const traceSince = async () => JSON.parse(await p.eval('JSON.stringify(window.__tr.slice(window.__tr.map((x) => x[0]).lastIndexOf("---")))'));
  const setup = async (size, scheme, side, world, touch) => {
    await p.setSize(size[0], size[1], { touch });
    await p.goto(`${base}?name=Moves`);
    await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
    await p.eval(`localStorage.setItem('moonshot.prefs', JSON.stringify({ controls: '${scheme}', stickSide: '${side}' })); true`);
    await p.goto(`${base}?solo=1&players=2&seed=3&world=${world}&level=easy`);
    await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.phase === "play"', 15000);
    await p.eval(keepAlive);
    await p.eval(listenEvents);
    await p.eval(TRACE);
    await sleep(400);
  };
  for (const [scheme, side] of [['stick', 'right'], ['stick', 'left'], ['tap', 'right'], ['tap', 'left']]) {
    for (const key of ['land', 'land3', 'land2']) {
      const size = key === 'land3' ? [740, 360, true] : SIZES[key];
      const tag = `${scheme}/${side} ${size[0]}x${size[1]}`;
      await setup(size, scheme, side, 'standard', true);
      const c = JSON.parse(await p.eval('JSON.stringify(__moonshot.controls())'));
      check(`moves ${tag}: the scheme and side are applied`, c.scheme === scheme && c.side === side, JSON.stringify(c));
      // Nothing overlaps: the moves' buttons, the stick, the gauge, the radar, the chips.
      const ov = await p.eval(`(() => {
        const box = (s) => { const e = document.querySelector(s); if (!e || e.offsetParent === null || getComputedStyle(e).display === 'none') return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
        const hit = (a, b) => a && b && a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
        const o = { pad: box('#pad'), stick: box('#stick'), gauge: box('#gauge'), radar: box('#radar-wrap'), turn: box('#turn'), top: box('#topbar'), board: box('#board') };
        const bad = [], keys = Object.keys(o);
        for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (hit(o[keys[i]], o[keys[j]])) bad.push(keys[i] + '/' + keys[j]);
        const W = innerWidth, H = innerHeight;
        for (const k of keys) if (o[k] && (o[k][0] < -1 || o[k][2] > W + 1 || o[k][3] > H + 1)) bad.push(k + ' off screen');
        const jb = box('#btn-jump'), cb = box('#btn-catch');
        if (!jb || jb[2] - jb[0] < 56 || !cb || cb[2] - cb[0] < 56) bad.push('buttons under 56 px');
        return bad;
      })()`);
      check(`moves ${tag}: buttons at least 56 px; pad, stick, gauge, radar, turn buttons and top bar do not overlap`, ov.length === 0, ov.join(', '));
      if (key === 'land') await shot(p, `layout-${scheme}-${side}-${size[0]}x${size[1]}`);
      const W = await p.eval('innerWidth'), H = await p.eval('innerHeight');
      const st = await centreOf(p, '#stick');
      const jb = await centreOf(p, '#btn-jump'), cb = await centreOf(p, '#btn-catch');
      // A spot of open view to aim from, away from the stick and the buttons.
      const ax = side === 'left' ? W * 0.42 : W * 0.58, ay = H * 0.42;
      if (scheme === 'stick') {
        // 8 directions: the player walks the way the stick points, through the camera.
        let good = 0, worst = 0;
        for (let i = 0; i < 8; i++) {
          const ang = i * Math.PI / 4;
          await p.touches('touchStart', [{ id: 1, x: st.x, y: st.y }]);
          await p.touches('touchMove', [{ id: 1, x: st.x + Math.cos(ang) * st.w * 0.4, y: st.y + Math.sin(ang) * st.w * 0.4 }]);
          await sleep(350);
          await p.eval('(() => { window.__u0 = __moonshot.host.state.players[__moonshot.client.seat].u.slice(); return true; })()');
          await sleep(450);
          const err = await p.eval(HEADING(ang));
          worst = Math.max(worst, err);
          if (err <= 20) good++;
          await p.touches('touchEnd', []);
          count(`stick directions`);
          // Letting go stops the player within half a second.
          await sleep(500);
          const a = await p.eval('JSON.stringify(__moonshot.host.state.players[__moonshot.client.seat].u)');
          await sleep(150);
          const b = await p.eval('JSON.stringify(__moonshot.host.state.players[__moonshot.client.seat].u)');
          const A = JSON.parse(a), B = JSON.parse(b);
          if (i === 0) check(`moves ${tag}: letting go of the stick stops the player within 0.5 s`, Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]) * 10 < 0.05);
        }
        check(`moves ${tag}: 8 stick directions walk the way the camera shows (${good} of 8 within 20 degrees, worst ${worst.toFixed(0)})`, good === 8);
        // The stick held while a second finger drags and throws.
        let thrown = 0;
        const t0 = await ev('thrown');
        for (let i = 0; i < 20; i++) {
          await armed();
          await p.touches('touchStart', [{ id: 1, x: st.x, y: st.y }]);
          await p.touches('touchMove', [{ id: 1, x: st.x, y: st.y - st.w * 0.4 }]);
          await sleep(120);
          const ang = i * 0.9, len = 70 + (i * 11) % 60;
          await p.touches('touchStart', [{ id: 1, x: st.x, y: st.y - st.w * 0.4 }, { id: 2, x: ax, y: ay }]);
          for (let k = 1; k <= 6; k++) { await sleep(16); await p.touches('touchMove', [{ id: 1, x: st.x, y: st.y - st.w * 0.4 }, { id: 2, x: ax + Math.cos(ang) * len * k / 6, y: ay + Math.sin(ang) * len * k / 6 }]); }
          await p.touches('touchEnd', [{ id: 1, x: st.x, y: st.y - st.w * 0.4 }]);
          await sleep(300);
          await p.touches('touchEnd', []);
          await sleep(320);
          count('stick + throw');
        }
        thrown = (await ev('thrown')) - t0;
        check(`moves ${tag}: stick held while a second finger throws (${thrown} of 20 thrown)`, thrown >= 19);
      }
      // A tap on the planet walks only with tap to walk.
      await sleep(300);
      const m = JSON.parse(await p.eval('JSON.stringify(__moonshot.render.measure(__moonshot.view, __moonshot.client.seat))'));
      const seq0 = await p.eval('__moonshot.client._seq');
      await p.tap(m.width / 2 + m.size * 1.6, Math.min(m.height - 10, m.feet + m.size * 0.5));
      await sleep(250);
      const walked = await p.eval(`__moonshot.client._pending.some((c) => c.type === 'walk') || !!__moonshot.host.state.players[__moonshot.client.seat].target`);
      count('planet taps');
      check(`moves ${tag}: a tap on the planet ${scheme === 'stick' ? 'does not walk' : 'walks'}`, scheme === 'stick' ? !walked : walked, `seq ${seq0}`);
      // Jump held while another finger drags and throws (10 times).
      let jumps = 0, throws = 0;
      const j0 = await ev('jump'), th0 = await ev('thrown');
      for (let i = 0; i < 10; i++) {
        await armed();
        await p.eval('(() => { const pl = __moonshot.host.state.players[__moonshot.client.seat]; return !pl.air; })()');
        await p.waitFor('!__moonshot.host.state.players[__moonshot.client.seat].air && __moonshot.client.canJump()', 4000).catch(() => {});
        const thBefore = await ev('thrown');
        await traceMark();
        await p.touches('touchStart', [{ id: 3, x: jb.x, y: jb.y }]);
        await sleep(80);
        const ang = 0.4 + i * 0.7;
        await p.touches('touchStart', [{ id: 3, x: jb.x, y: jb.y }, { id: 4, x: ax, y: ay }]);
        for (let k = 1; k <= 6; k++) { await sleep(16); await p.touches('touchMove', [{ id: 3, x: jb.x, y: jb.y }, { id: 4, x: ax + Math.cos(ang) * 90 * k / 6, y: ay + Math.sin(ang) * 90 * k / 6 }]); }
        await p.touches('touchEnd', [{ id: 3, x: jb.x, y: jb.y }]);
        await sleep(150);
        await p.touches('touchEnd', []);
        // (A standing hop flies 1.7 s and lands 0.35 s before the next: room for a loaded machine.)
        await sleep(2300);
        count('jump + throw');
        if ((await ev('thrown')) === thBefore) console.log(`INFO  moves ${tag}: throw ${i + 1} lost; the page saw: ${JSON.stringify(await traceSince())}`);
      }
      jumps = (await ev('jump')) - j0; throws = (await ev('thrown')) - th0;
      check(`moves ${tag}: Jump held while another finger throws: ${jumps} jumps, ${throws} throws of 10`, jumps >= 10 && throws >= 10);
      // Catch: each press opens a window (after the lockout).
      const c0 = await ev('catchOpen');
      for (let i = 0; i < 10; i++) { await p.tap(cb.x, cb.y); count('catch presses'); await sleep(1600); }
      const opened = (await ev('catchOpen')) - c0;
      check(`moves ${tag}: Catch pressed opens a window (${opened} of 10)`, opened >= 10);
      const errs = await p.eval('__moonshot.errors');
      check(`moves ${tag}: no page errors`, errs.length === 0, errs.slice(0, 2).join(' | '));
    }
  }
  // The stick on giant: the heading still matches.
  await setup(SIZES.land, 'stick', 'right', 'giant', true);
  const st = await centreOf(p, '#stick');
  let good = 0;
  for (let i = 0; i < 8; i++) {
    const ang = i * Math.PI / 4;
    await p.touches('touchStart', [{ id: 1, x: st.x, y: st.y }]);
    await p.touches('touchMove', [{ id: 1, x: st.x + Math.cos(ang) * st.w * 0.4, y: st.y + Math.sin(ang) * st.w * 0.4 }]);
    await sleep(350);
    await p.eval('(() => { window.__u0 = __moonshot.host.state.players[__moonshot.client.seat].u.slice(); return true; })()');
    await sleep(450);
    if ((await p.eval(HEADING(ang))) <= 20) good++;
    await p.touches('touchEnd', []);
    await sleep(400);
    count('stick directions');
  }
  check(`moves giant: 8 stick directions walk the way the camera shows (${good} of 8)`, good === 8);
  // A mouse at desktop size can use the stick, Jump and Catch, in both schemes.
  for (const scheme of ['stick', 'tap']) {
    await setup(SIZES.desk, scheme, 'right', 'standard', false);
    await shot(p, `layout-${scheme}-right-1280x720`);
    if (scheme === 'stick') {
      const s2 = await centreOf(p, '#stick');
      await p.eval('(() => { window.__u0 = __moonshot.host.state.players[__moonshot.client.seat].u.slice(); return true; })()');
      await p.mouse('mouseMoved', s2.x, s2.y, 0); await p.mouse('mousePressed', s2.x, s2.y);
      await p.mouse('mouseMoved', s2.x, s2.y - s2.w * 0.4); await sleep(800);
      const err = await p.eval(HEADING(-Math.PI / 2));
      await p.mouse('mouseReleased', s2.x, s2.y - s2.w * 0.4);
      check(`moves mouse 1280x720: the stick walks with a mouse (heading off by ${err.toFixed(0)} degrees)`, err <= 20);
    }
    const jb = await centreOf(p, '#btn-jump'), cb = await centreOf(p, '#btn-catch');
    const j0 = await ev('jump'), c0 = await ev('catchOpen');
    await p.mouse('mouseMoved', jb.x, jb.y, 0); await p.mouse('mousePressed', jb.x, jb.y); await sleep(400); await p.mouse('mouseReleased', jb.x, jb.y);
    await sleep(1500);
    await p.click(cb.x, cb.y);
    await sleep(300);
    check(`moves mouse 1280x720 ${scheme}: Jump and Catch work with a mouse`, (await ev('jump')) > j0 && (await ev('catchOpen')) > c0);
  }
  await p.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

// ---- 0.0.11 ---------------------------------------------------------------------------------------------

/** In a page: the fastest any player on the ground is drawn moving (u/s over 0.25 s windows) during `ms`, and his seat. */
const OTHERS_SPEED = (ms) => `(async () => { const t0 = performance.now(), last = [], top = { v: 0, s: -1 };
  while (performance.now() - t0 < ${ms}) {
    await new Promise((r) => setTimeout(r, 250));
    const v = __moonshot.view, R = __moonshot.render.world.radius;
    v.players.forEach((pl, s) => { if (!pl.alive || pl.air || pl.alt > 0.01) { last[s] = null; return; }
      const q = last[s]; if (q) { const d = Math.hypot(pl.u[0] - q[0], pl.u[1] - q[1], pl.u[2] - q[2]) * R / 0.25; if (d > top.v) { top.v = d; top.s = s; } } last[s] = pl.u.slice(); });
  }
  return JSON.stringify(top); })()`;

/**
 * The skip (0.0.11): a two-page Last One Standing round; both people knocked out; the guest sees the
 * small mark and no button, the host the button; the host skips (the button); both pages show the same
 * round end; the next round, both walk at walking speed and nobody is drawn faster than walking.
 */
async function skipCheck(browser, base, shot) {
  const code = randomCode();
  const host = await hostRoom(browser, base, code, SIZES.desk);
  await host.eval("__moonshot.client.setCfg({ specialRocks: false })");
  const guest = await browser.newPage();
  await guest.setSize(844, 390, { touch: true });
  await guest.goto(`${base}?local=join&code=${code}&name=Guest&auto=1`);
  await guest.waitFor('__moonshot.screen === "lobby"', 15000);
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await host.eval('__moonshot.client.start()');
  await guest.waitFor('__moonshot.screen === "game" && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
  await host.waitFor('__moonshot.view.phase === "play"', 5000);
  await sleep(1500);
  const gSeat = await guest.eval('__moonshot.client.seat');
  // Nobody hurts the people but the knock-out below; the computer players are kept from ending the round meanwhile.
  await host.eval(KNOCK(-1));
  await host.eval(KNOCK(gSeat));
  await host.waitFor(`!__moonshot.host.state.players[__moonshot.client.seat].alive && !__moonshot.host.state.players[${gSeat}].alive`, 6000);
  await sleep(800);
  const hostUi = await host.eval('({ btn: !document.querySelector("#btn-skip").classList.contains("hidden"), note: !document.querySelector("#skip-note").classList.contains("hidden") })');
  const guestUi = await guest.eval('({ btn: !document.querySelector("#btn-skip").classList.contains("hidden"), note: !document.querySelector("#skip-note").classList.contains("hidden") })');
  check('skip: with both people out the host has the skip button (and no mark)', hostUi.btn && !hostUi.note, JSON.stringify(hostUi));
  check('skip: the guest has the small mark (and no button)', guestUi.note && !guestUi.btn, JSON.stringify(guestUi));
  await shot(host, 'skip-host-button-1280x720');
  await shot(guest, 'skip-guest-mark-844x390');
  await guest.eval('(() => { window.__sk = []; const t0 = performance.now(); const f = () => { const v = __moonshot.view; window.__sk.push([Math.round(performance.now() - t0), v.skipping ? 1 : 0, v.phase, document.querySelector("#status").textContent]); if (performance.now() - t0 < 3000) requestAnimationFrame(f); }; f(); return true; })()');
  await host.press('#btn-skip');
  await host.waitFor('!!__moonshot.host.lastSkip', 15000);
  await sleep(700);
  await shot(guest, 'skip-guest-done-844x390');
  await shot(host, 'skip-host-done-1280x720');
  const sk = await host.eval('__moonshot.host.lastSkip');
  const same = await Promise.all([host, guest].map((pg) => pg.eval('JSON.stringify({ phase: __moonshot.view.phase, winners: [...__moonshot.view.winners], wins: __moonshot.view.players.map((p) => p.wins), skipping: __moonshot.view.skipping, status: document.querySelector("#status").textContent })')));
  const truth = await host.eval('JSON.stringify({ phase: __moonshot.host.state.phase, winners: __moonshot.host.state.winners, wins: __moonshot.host.state.players.map((p) => p.wins) })');
  const a = JSON.parse(same[0]), b = JSON.parse(same[1]), t = JSON.parse(truth);
  check(`skip: both pages show the same round end as the host (${sk.steps} steps skipped in ${sk.updates} updates, the longest ${sk.longestMs.toFixed(1)} ms, the clock moved on ${(sk.jumpMs / 1000).toFixed(1)} s)`,
    a.phase === t.phase && b.phase === t.phase && JSON.stringify(a.winners) === JSON.stringify(t.winners) && JSON.stringify(b.winners) === JSON.stringify(t.winners)
    && JSON.stringify(a.wins) === JSON.stringify(t.wins) && JSON.stringify(b.wins) === JSON.stringify(t.wins) && (t.phase === 'roundEnd' || t.phase === 'matchEnd'), `${same.join(' ')} host ${truth}`);
  check('skip: no update of the host spent more than 50 ms on it', sk.longestMs <= 50, String(sk.longestMs));
  const trace = JSON.parse(await guest.eval('JSON.stringify(window.__sk.filter((m, i, a) => i === 0 || m[1] !== a[i - 1][1] || m[2] !== a[i - 1][2] || m[3] !== a[i - 1][3]))'));
  check('skip: the guest saw "skipping", then "skipped" with the round end', trace.some((m) => m[1] === 1) && trace.some((m) => /SKIPPED/.test(m[3]) && m[2] !== 'play'), JSON.stringify(trace));
  // The next round: both walk at walking speed; nobody drawn faster than walking.
  if (t.phase === 'roundEnd') {
    const ready = '__moonshot.view.phase === "play" && __moonshot.view.players[__moonshot.client.seat].alive && __moonshot.view.time - __moonshot.view.playStartTick / 120 > 0.6';
    await host.waitFor(ready, 45000);
    await guest.waitFor(ready, 5000);
    await Promise.all([host.eval(WALK_AND_RECORD(3500)), guest.eval(WALK_AND_RECORD(3500))]);
    const others = await Promise.all([host.eval(OTHERS_SPEED(3500)), guest.eval(OTHERS_SPEED(3500))]);
    for (const [pg, label, o] of [[host, 'host', others[0]], [guest, 'guest', others[1]]]) {
      const m = JSON.parse(await pg.eval('JSON.stringify(window.__m)'));
      const drawn = topSpeed(m, 2), top = JSON.parse(o);
      check(`skip: the next round on the ${label}'s page: walking speed as drawn ${drawn.toFixed(2)} u/s; anyone on the ground at most ${top.v.toFixed(2)} u/s (seat ${top.s})`, drawn > 2.5 && drawn < 3.6 && top.v < 3.6);
    }
  } else check('skip: the match ended with the round (no next round to look at)', true);
  const chatOpen = await host.eval('__moonshot.chat() && __moonshot.chat().open');
  check('skip: the chat did not open', !chatOpen);
  const errs = [...(await host.eval('__moonshot.errors')), ...(await guest.eval('__moonshot.errors'))];
  check('skip: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await guest.close(); await host.close();
}

/** Holds a key down for `ms` (a trusted key press, as a person's). */
async function holdKey(p, key, code, ms) {
  await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: 0 });
  await sleep(ms);
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: 0 });
}

/** Key caps with a mouse and not with touch; every key does its job (see the top of this file). */
async function keysCheck(browser, base, shot) {
  let p = await browser.newPage();
  const capsShown = '[...document.querySelectorAll("#hud .kc")].filter((e) => e.offsetParent !== null && getComputedStyle(e).display !== "none").length';
  await p.setSize(844, 390, { touch: true });
  await p.goto(`${base}?solo=1&players=4&seed=3&world=standard&level=easy`);
  await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.phase === "play"', 15000);
  await sleep(500);
  check('keys: no key caps on a touch screen', (await p.eval(capsShown)) === 0 && !(await p.eval('__moonshot.keyCaps()')));
  await shot(p, 'keys-touch-844x390');
  // (A fresh window for the mouse: a page once told it is a touch screen keeps answering so.)
  await p.close();
  p = await browser.newPage();
  await p.setSize(1280, 720);
  await p.goto(`${base}?solo=1&players=4&seed=3&world=standard&level=easy&controls=tap`);
  await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.phase === "play"', 15000);
  await sleep(500);
  const n = await p.eval(capsShown);
  const which = await p.eval('[...document.querySelectorAll("#hud .kc")].filter((e) => e.offsetParent !== null).map((e) => e.closest("button, .ammo").id || e.closest(".ammo").className + ":" + e.textContent).join(" ")');
  check(`keys: with a mouse every button that has a key shows its cap (${n}: ${which})`, n >= 9 && ['btn-left', 'btn-right', 'btn-jump', 'btn-catch', 'btn-restart', 'btn-pause', 'btn-help', 'btn-mute'].every((id) => which.includes(id)) && which.includes(':Q'));
  await shot(p, 'keys-mouse-1280x720');
  // Kept in the round and still meanwhile.
  await p.eval('(() => { clearInterval(window.__keep); window.__keep = setInterval(() => { const st = __moonshot.host && __moonshot.host.state; if (!st) return; const me = st.players[__moonshot.client.seat]; if (me && me.alive) { me.invuln = 9; me.lives = 3; } }, 200); return true; })()');
  const fwd = 'JSON.stringify([__moonshot.render.cam.fwd.x, __moonshot.render.cam.fwd.y, __moonshot.render.cam.fwd.z, __moonshot.render.cam.up.x, __moonshot.render.cam.up.y, __moonshot.render.cam.up.z])';
  const turnOf = async (key, code) => {
    const a = JSON.parse(await p.eval(fwd));
    await holdKey(p, key, code, 450);
    await sleep(80);
    const b = JSON.parse(await p.eval(fwd));
    // Signed angle about the up direction.
    const cr = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return Math.atan2(cr[0] * b[3] + cr[1] * b[4] + cr[2] * b[5], a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
  };
  const tz = await turnOf('z', 'KeyZ'), tc = await turnOf(',', 'Comma'), tx = await turnOf('x', 'KeyX'), tp = await turnOf('.', 'Period');
  check(`keys: Z and comma turn the view one way, X and full stop the other (${[tz, tc, tx, tp].map((v) => v.toFixed(2)).join(', ')} rad)`,
    Math.abs(tz) > 0.3 && Math.sign(tz) === Math.sign(tc) && Math.abs(tc) > 0.3 && Math.sign(tx) === -Math.sign(tz) && Math.sign(tp) === Math.sign(tx) && Math.abs(tp) > 0.3);
  await p.eval('(() => { window.__ev = { jump: 0, catchOpen: 0 }; __moonshot.host.on("events", (evs) => { for (const e of evs) if (e.seat === __moonshot.client.seat && window.__ev[e.type] !== undefined) window.__ev[e.type]++; }); return true; })()');
  await holdKey(p, ' ', 'Space', 300);
  await sleep(700);
  await p.key('e', 'KeyE');
  await sleep(500);
  const ev = await p.eval('window.__ev');
  check(`keys: Space jumps, E catches (${JSON.stringify(ev)})`, ev.jump >= 1 && ev.catchOpen >= 1);
  await sleep(1300);
  const hand = '(() => { const st = __moonshot.host.state, me = st.players[__moonshot.client.seat]; return JSON.stringify(me.hand); })()';
  await p.eval('(() => { const st = __moonshot.host.state, s = __moonshot.client.seat, me = st.players[s]; for (const r of st.rocks) { if (me.carried >= 2) break; if (r.mode === "ground") { r.mode = "held"; r.holder = s; me.carried++; me.hand.push(r.id); } } return me.hand.length; })()');
  await sleep(300);
  const h0 = await p.eval(hand);
  await p.key('q', 'KeyQ');
  await sleep(300);
  const h1 = await p.eval(hand);
  check(`keys: Q swaps the rocks in hand (${h0} -> ${h1})`, JSON.parse(h0).length === 2 && JSON.stringify(JSON.parse(h0).reverse()) === h1);
  await p.key('m', 'KeyM');
  await sleep(200);
  const muted = await p.eval('__moonshot.audio.muted');
  await p.key('m', 'KeyM');
  await sleep(200);
  check('keys: M mutes and unmutes', muted === true && (await p.eval('__moonshot.audio.muted')) === false);
  await p.key('h', 'KeyH');
  await sleep(200);
  const helpOn = await p.eval('!document.querySelector("#help").classList.contains("hidden")');
  await p.key('h', 'KeyH');
  await sleep(200);
  check('keys: H opens and closes help', helpOn && (await p.eval('document.querySelector("#help").classList.contains("hidden")')));
  await p.key('p', 'KeyP');
  await sleep(300);
  const t0 = await p.eval('__moonshot.view.time');
  await sleep(400);
  const paused = (await p.eval('__moonshot.view.time')) === t0 && /PAUSED/.test(await p.eval('document.querySelector("#status").textContent'));
  await p.key('p', 'KeyP');
  await sleep(400);
  check('keys: P pauses and resumes', paused && (await p.eval('__moonshot.view.time')) > t0);
  const ep = await p.eval('__moonshot.client._epoch');
  await p.key('r', 'KeyR');
  await p.waitFor(`__moonshot.client._epoch !== ${ep} && __moonshot.view.phase === "play"`, 10000).catch(() => null);
  check('keys: R restarts', (await p.eval('__moonshot.client._epoch')) !== ep);
  // Out: V watches the next player; Enter skips to the round's end (only computer players are left).
  await p.eval('clearInterval(window.__keep); true');
  await sleep(600);
  await p.eval(KNOCK(-1));
  await p.waitFor('!__moonshot.view.players[__moonshot.client.seat].alive', 6000);
  await sleep(600);
  const watched = 'JSON.stringify([...document.querySelectorAll(".pchip")].map((e, i) => e.classList.contains("watch") ? e.title : null).filter((x) => x))';
  const w0 = await p.eval(watched);
  await p.key('v', 'KeyV');
  await sleep(300);
  const w1 = await p.eval(watched);
  check(`keys: V watches the next player (${w0} -> ${w1})`, w0 !== w1 && JSON.parse(w1).length === 1);
  const watchBtn = await p.eval('!document.querySelector("#btn-watch").classList.contains("hidden")');
  check('keys: the "watch the next player" button shows while out', watchBtn);
  await p.key('Enter', 'Enter');
  const skipped = await p.waitFor('!!__moonshot.host.lastSkip && __moonshot.view.phase !== "play"', 15000).then(() => true, () => false);
  check('keys: Enter skips to the end of a round only computer players are left in', skipped);
  const errs = await p.eval('__moonshot.errors');
  check('keys: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await p.close();
}

/**
 * In a page: puts the players for the names check (a boulder ahead of you with a player behind it,
 * one where only his head shows over the horizon, two in the open close together, a fourth wherever)
 * and keeps everyone still. Needs a world with a boulder (standard).
 */
const NAMES_STAGE = `(async () => {
  const sight = await import('./src/render/sightline.js');
  const sim = await import('./src/sim/index.js');
  const st = __moonshot.host.state, me = __moonshot.client.seat, W = __moonshot.render.world, cam = __moonshot.render.cam;
  const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const walk = (u, d, units) => { const a = units / W.radius; return norm([u[0] * Math.cos(a) + d[0] * Math.sin(a), u[1] * Math.cos(a) + d[1] * Math.sin(a), u[2] * Math.cos(a) + d[2] * Math.sin(a)]); };
  const tang = (u, v) => { const k = v[0] * u[0] + v[1] * u[1] + v[2] * u[2]; return norm([v[0] - u[0] * k, v[1] - u[1] * k, v[2] - u[2] * k]); };
  const bo = W.cover.find((f) => f.type === 'boulder');
  const c = norm(bo.at);
  const d = tang(c, Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]);
  const mine = walk(c, d, -5.5);
  const dm = tang(mine, d);
  const pos = { [me]: mine };
  const others = st.players.map((p, i) => i).filter((i) => i !== me);
  pos[others[0]] = walk(c, tang(c, d), bo.radius + 0.5);
  const rt = norm([dm[1] * mine[2] - dm[2] * mine[1], dm[2] * mine[0] - dm[0] * mine[2], dm[0] * mine[1] - dm[1] * mine[0]]);
  pos[others[1]] = walk(walk(mine, dm, 3), rt, 1.6);
  pos[others[2]] = walk(walk(mine, dm, 3.2), rt, 2.4);
  // Where only the head shows over the horizon from the camera as it is now.
  const cp = __moonshot.render.camera.position;
  for (let k = 5; k < 40; k += 0.1) {
    const q = walk(walk(mine, dm, k), rt, -2.5);
    const vis = sight.SIGHT.BODY.map((hh) => { const r = W.radius + sim.height(W, q) + hh; return sight.lineOfSight(W, cp.x, cp.y, cp.z, q[0] * r, q[1] * r, q[2] * r); });
    if (!vis[0] && !vis[1] && vis[2]) { pos[others[3] !== undefined ? others[3] : others[2]] = q; break; }
  }
  clearInterval(window.__stg);
  const keep = () => { for (const [s, u] of Object.entries(pos)) { const pl = st.players[s]; pl.u = u.slice(); pl.target = null; pl.path = null; pl.aiming = false; pl.alive = true; pl.lives = Math.max(1, pl.lives); pl.invuln = 0; if (Number(s) !== me) pl.bot = null; } };
  keep();
  window.__stg = setInterval(keep, 50);
  cam.fwd.set(dm[0], dm[1], dm[2]);
  return JSON.stringify({ behind: others[0], horizon: others[3] });
})()`;

/**
 * In a page, for `ms`: each frame, every label shown against the sight test run afresh on what is
 * drawn (a label may lag a test by up to 0.1 s: longer is a failure), labels against the controls and
 * each other. Returns the longest time any label showed a hidden player, overlaps, and how often each
 * player was hidden and labelled.
 */
const NAMES_WATCH = (ms) => `(async () => {
  const sight = await import('./src/render/sightline.js');
  const W = __moonshot.render.world, R = __moonshot.render;
  const P = [0, 0, 0], o = {};
  const onScreen = (x, y, z) => { P[0] = x; P[1] = y; P[2] = z; R.project(P, o); return o.z < 1 && o.z > -1 && o.x >= 0 && o.x <= R.width && o.y >= 0 && o.y <= R.height; };
  const sel = '#topbar, #pad, #turn, #stick, #gauge, #radar-wrap, #board, #feed, #status-row, #count, #help, #standings, #winner, #btn-seq-skip, #game-menu, #coach-x';
  const res = { worst: 0, ctl: [], overlap: 0, hidden: {}, shown: {}, frames: 0 };
  const since = {};
  const t0 = performance.now();
  while (performance.now() - t0 < ${ms}) {
    await new Promise((r) => requestAnimationFrame(r));
    const v = __moonshot.view, cp = R.camera.position, now = performance.now();
    const ctrls = [...document.querySelectorAll(sel)].filter((e) => !e.classList.contains('hidden') && e.offsetParent !== null).map((e) => [e.id || e.className, e.getBoundingClientRect()]);
    const boxes = [];
    v.players.forEach((pl, s) => {
      if (s === __moonshot.client.seat || !pl.alive) return;
      const vis = sight.bodyInSight(W, cp.x, cp.y, cp.z, pl.u, pl.alt || 0, onScreen, null);
      const lab = __moonshot.names(s);
      if (!vis) res.hidden[s] = (res.hidden[s] || 0) + 1;
      if (lab.shown) { res.shown[s] = (res.shown[s] || 0) + 1; boxes.push(lab.box); }
      if (lab.shown && !vis) { if (since[s] == null) since[s] = now; res.worst = Math.max(res.worst, now - since[s]); } else since[s] = null;
      if (lab.shown) for (const [id, r] of ctrls) if (lab.box[0] < r.right && r.left < lab.box[2] && lab.box[1] < r.bottom && r.top < lab.box[3]) res.ctl.push(id);
    });
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i], b = boxes[j]; if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) res.overlap++; }
    res.frames++;
  }
  res.ctl = [...new Set(res.ctl)];
  return JSON.stringify(res);
})()`;

/** Names over other players (see the top of this file) at four sizes. */
async function namesCheck(browser, base, shot) {
  const p = await browser.newPage();
  for (const [w, hgt, touch] of [[844, 390, true], [740, 360, true], [640, 360, true], [1280, 720, false]]) {
    const tag = `${w}x${hgt}`;
    await p.setSize(w, hgt, { touch });
    await p.goto(`${base}?name=Names`);
    await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
    await p.eval("localStorage.setItem('moonshot.coached', '1'); true");
    await p.goto(`${base}?solo=1&players=5&seed=8&world=standard&level=easy&mode=lms`);
    await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
    await sleep(600);
    const who = JSON.parse(await p.eval(NAMES_STAGE));
    await sleep(1200);
    await shot(p, `names-${tag}`);
    // Turn the camera all the way round one way, then back: players go behind the boulder, over the horizon, off screen and back.
    const watch = p.eval(NAMES_WATCH(5600));
    await sleep(200);
    await holdKey(p, 'z', 'KeyZ', 2600);
    await holdKey(p, 'x', 'KeyX', 2600);
    const r = JSON.parse(await watch);
    const hid = Object.values(r.hidden).reduce((a, b) => a + b, 0), shown = Object.values(r.shown).reduce((a, b) => a + b, 0);
    check(`names ${tag}: a label never shows a player the sight test calls hidden (longest ${r.worst.toFixed(0)} ms; ${r.frames} frames, hidden ${hid} times, labelled ${shown}; behind the boulder seat ${who.behind}: hidden ${r.hidden[who.behind] || 0}, labelled ${r.shown[who.behind] || 0})`,
      r.worst <= 120 && hid > 0 && shown > 0 && (r.hidden[who.behind] || 0) > 0);
    check(`names ${tag}: no label overlaps a control or another label`, r.ctl.length === 0 && r.overlap === 0, `${r.ctl.join(', ')} overlaps ${r.overlap}`);
  }
  // Turned off in the settings: none.
  await p.eval("(() => { __moonshot.settings.open(); return true; })()");
  await sleep(200);
  await p.eval("(() => { const b = [...document.querySelectorAll('#settings .seg-btn')].find((e) => e.closest('.set-line').textContent.includes('PLAYER NAMES') && e.textContent === 'OFF'); b.click(); __moonshot.settings.close(); return true; })()");
  await sleep(600);
  const anyShown = await p.eval('[0, 1, 2, 3, 4].some((s) => __moonshot.names(s).shown)');
  await p.eval("(() => { const pr = JSON.parse(localStorage.getItem('moonshot.prefs') || '{}'); pr.names = true; localStorage.setItem('moonshot.prefs', JSON.stringify(pr)); return true; })()");
  check('names: the setting "Player names" off shows none', !anyShown);
  const errs = await p.eval('__moonshot.errors');
  check('names: no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await p.close();
}
