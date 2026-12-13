// The room outliving its host (0.0.08), end to end in headless Edge: a host and two guests in a
// running match, and then:
//   a. the host leaves on purpose (Leave): both guests are in the same match again within 3 s, one
//      of them hosting, lives, scores and round wins unchanged; after the "NEW HOST" hold a walk and
//      a throw by the other guest work; nobody moves faster than walking on any page;
//   b. (a second room) the host's page is closed without warning (its renderer crashed, so it says
//      nothing): the same within 15 s;
//   c. the old host opens the page again, presses Rejoin and gets his seat back (not as the host);
//   d. a fourth page joins by the code after the hand-over (the new host has taken the room's code:
//      how long after the hand-over that was);
//   e. (a third room) in the lobby, the host leaves and the heir can change the settings and start;
//   f. a page that knows only the room code opens made-up addresses (the old "-g1" form, and others)
//      in the rooms of a to d: nobody ever connects to them;
//   g. (a fourth room) the heir cannot reach the host while the host is alive ("no route"): he does
//      not take over, the room is not split, and once his link is back he rejoins as a guest;
//   h. (a fifth room) the host's page is closed without warning and, before the heir's check, another
//      page that knows the code takes it and answers as a host: the heir still takes over, the guests
//      end up with him, and that page receives no hello and no token from anyone who was in the room;
//   i. (a sixth room, four pages) the host's and the heir's pages vanish together, and a room member
//      registers the heir's freed address and answers there as a host: nobody who was in the room
//      sends him a hello;
//   w. a code nobody hosts is refused: how long it takes.
// It also reports what the knock (src/net/knock.js) costs: on the hand-over in a, and on a guest's
// reconnection after d.
// With --shots=<folder>: screenshots at 844x390 and 1280x720 of the NEW HOST countdown, the menu with
// the Rejoin button and the lobby after a hand-over.
// It prints PASS or FAIL per step and exits with 1 if any failed.
//
// Usage: node tools/handover.mjs [--local | --online] [--only=a,b,c,d,e,f,g,h,i,w] [--shots=<folder>] [--base=<url>]
//   --local   (default) BroadcastChannel between the pages (one browser profile; no internet needed)
//   --online  the real PeerJS broker; runs a, d, f and w (the others are the same code over either link)
//   --only    some of the scenarios (b is needed before c and d)
// All pages share one browser profile, so they share the player token, as tabs of one browser do; the
// host tells their seats apart (a seat is only given back while its person is not connected).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, launchBrowser, randomCode, sleep } from './pair.mjs';

const args = process.argv.slice(2);
const arg = (k) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
const ONLINE = args.includes('--online');
const MODE = ONLINE ? 'online' : 'local';
const ONLY = (arg('only') || (ONLINE ? 'a,d,f,w' : 'a,b,c,d,e,f,g,h,i,w')).split(',');
const SHOTS = arg('shots');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return ok;
};

/** The room as each page sees it: screen, generation, hosting, seat, match number, ready. */
const STATE = `JSON.stringify((() => { const m = window.__moonshot; if (!m) return null; const c = m.client;
  return { screen: m.screen, room: m.room, hosting: !!m.host, seat: c ? c.seat : -2, status: c ? c.status : '', gen: c ? c.gen : -1,
    n: c ? c._matchNo : -1, ready: !!(c && c.view && c.view.ready), hold: c && c.view ? c.view.hold : 0, overlay: m.overlay }; })())`;
const state = async (p) => JSON.parse(await p.eval(STATE));
/** Lives, scores and round wins on the host page's simulation. */
const TALLY = 'JSON.stringify(__moonshot.host.state.players.map((p) => [p.lives, p.score, p.wins]))';

/**
 * Records every player's drawn position on a page for `ms` (and the host's truth there, if it
 * hosts); returns the top speed (units a second over 0.25 s windows, players on the ground only).
 */
const RECORD = (ms) => `new Promise((done) => { const out = []; const t0 = performance.now();
  const tick = () => { const m = __moonshot, v = m.view, h = m.host; if (v && v.ready) out.push([performance.now() - t0, v.players.map((p) => (p.alive && !p.air ? p.u.slice() : null)), h && h.state ? h.state.players.map((p) => (p.alive && !p.air ? p.u.slice() : null)) : null]);
    if (performance.now() - t0 < ${ms}) setTimeout(tick, 50); else done(JSON.stringify({ out, R: m.render.world ? m.render.world.radius : 10 })); };
  tick(); })`;
function topSpeed({ out, R }, k) {
  let mx = 0;
  for (let i = 5; i < out.length; i++) {
    const a = out[i - 5], b = out[i];
    if (!a[k] || !b[k]) continue;
    for (let s = 0; s < Math.min(a[k].length, b[k].length); s++) {
      const p = a[k][s], q = b[k][s];
      if (!p || !q) continue;
      const d = R * Math.acos(Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]));
      mx = Math.max(mx, d / ((b[0] - a[0]) / 1000));
    }
  }
  return mx;
}

/** A room: a host page plus guests (one per size after the first), all in a running match of people only. */
async function roomWithMatch(browser, base, code, sizes) {
  const pages = [];
  for (const sz of sizes) { const p = await browser.newPage(); await p.setSize(sz[0], sz[1], { touch: !!sz[2] }); pages.push(p); }
  const [host, ...guests] = pages;
  const wait = ONLINE ? 40000 : 12000;
  await host.goto(`${base}?${MODE}=host&code=${code}&name=Host`);
  await host.waitFor('window.__moonshot && __moonshot.screen === "lobby" && __moonshot.client && __moonshot.client.lobby', wait);
  // A seat each, a long round: nobody but the people (no computer player to knock someone out).
  await host.eval(`__moonshot.client.setCfg({ seats: ${pages.length}, roundTime: 240 })`);
  await sleep(300);
  const names = ['Ann', 'Bob', 'Cid', 'Dee'];
  for (let i = 0; i < guests.length; i++) {
    await guests[i].goto(`${base}?${MODE}=join&code=${code}&name=${names[i]}&auto=1`);
    await guests[i].waitFor('window.__moonshot && __moonshot.screen === "lobby" && __moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', wait);
  }
  await host.waitFor('__moonshot.client.lobby.can', 8000);
  await host.eval('__moonshot.client.start()');
  for (const p of pages) await p.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
  await sleep(1500);
  return { host, g1: guests[0], g2: guests[1], g3: guests[2], pages };
}

/** Crashes a page: no hand-over, no goodbye (a crashed page never answers, so nothing waits for one). */
async function crash(p) {
  try { p.ws.send(JSON.stringify({ id: 999999, method: 'Page.crash' })); } catch { /* gone */ }
  await sleep(300);
  try { p.ws.close(); } catch { /* gone */ }
}

/** The page's last attempt that got in (src/main.js, __moonshot.attempts): its timings in ms. */
const lastIn = async (p) => { const a = await p.eval('__moonshot.attempts()'); return a.filter((x) => x.result === 'welcome').pop() || null; };

/**
 * After the host went: both guests back in the same match within `limitMs`, one hosting, at the next
 * generation, the tally unchanged; after the hold, a walk and a throw by the other guest, and the
 * walking-speed check on every page. Returns { newHost, other }.
 */
async function afterHost(label, g1, g2, t0, tally, limitMs, shots = null) {
  let s1 = null, s2 = null, ok = false;
  const end = t0 + limitMs + 15000;
  while (Date.now() < end) {
    [s1, s2] = [await state(g1).catch(() => null), await state(g2).catch(() => null)];
    if (s1 && s2 && s1.screen === 'game' && s2.screen === 'game' && s1.status === 'playing' && s2.status === 'playing' && s1.ready && s2.ready
      && s1.gen >= 1 && s1.gen === s2.gen && s1.n === s2.n && (s1.hosting !== s2.hosting)) { ok = true; break; }
    await sleep(100);
  }
  const took = Date.now() - t0;
  check(`${label}: both guests are in the same match again, one of them hosting, within ${limitMs / 1000} s`, ok && took <= limitMs,
    `${(took / 1000).toFixed(1)} s; ${JSON.stringify({ g1: s1 && { hosting: s1.hosting, gen: s1.gen, n: s1.n, seat: s1.seat }, g2: s2 && { hosting: s2.hosting, gen: s2.gen, n: s2.n, seat: s2.seat } })}`);
  if (!ok) return null;
  const newHost = s1.hosting ? g1 : g2, other = s1.hosting ? g2 : g1;
  // The NEW HOST countdown, as both see it (the screenshots are taken now, during the hold).
  const holds = [await newHost.eval('__moonshot.view.hold'), await other.eval('__moonshot.view.hold')];
  const shown = await other.eval('(() => { const e = document.querySelector("#count, .count"); return e ? e.textContent.replace(/\\s+/g, " ").trim() : ""; })()').catch(() => '');
  check(`${label}: the NEW HOST countdown shows on both pages`, holds.every((x) => x > 0.2) || /NEW HOST/.test(shown), `holds ${holds.map((x) => x.toFixed(2)).join(', ')}; "${shown}"`);
  if (shots) await shots(newHost, other);
  const after = await newHost.eval(TALLY);
  check(`${label}: lives, scores and round wins unchanged`, after === tally, `${tally} -> ${after}`);
  await other.waitFor('__moonshot.view.hold === 0 && __moonshot.view.phase === "play"', 6000);
  await newHost.waitFor('__moonshot.view.hold === 0', 6000);
  await sleep(300);
  // A walk by the other guest moves him on the new host; both walk while every page records.
  const S = await other.eval('__moonshot.client.seat');
  const u0 = JSON.parse(await newHost.eval(`JSON.stringify(__moonshot.host.state.players[${S}].u)`));
  const walk = '(() => { const c = __moonshot.client, u = c.view.players[c.seat].u; return c.walk([-u[0] + 0.2, -u[1] + 0.3, -u[2]]); })()';
  await other.eval(walk);
  await newHost.eval(walk);
  const recs = await Promise.all([newHost.eval(RECORD(3000)), other.eval(RECORD(3000))]);
  const u1 = JSON.parse(await newHost.eval(`JSON.stringify(__moonshot.host.state.players[${S}].u)`));
  const R = await newHost.eval('__moonshot.render.world.radius');
  const moved = Math.hypot(u1[0] - u0[0], u1[1] - u0[1], u1[2] - u0[2]) * R;
  check(`${label}: a walk by the other guest moves him on the new host`, moved > 2, `${moved.toFixed(2)} units`);
  const speeds = recs.map((r) => JSON.parse(r));
  const drawn = Math.max(topSpeed(speeds[0], 1), topSpeed(speeds[1], 1)), hosted = topSpeed(speeds[0], 2);
  check(`${label}: nobody moves faster than walking on any page after the hand-over`, drawn > 2 && drawn < 3.6 && hosted < 3.6, `drawn ${drawn.toFixed(2)} u/s, on the new host ${hosted.toFixed(2)} u/s`);
  // A throw by the other guest makes his rock on the new host.
  await newHost.eval('(() => { window.__hoThrows = []; __moonshot.host.on("events", (evs) => { for (const e of evs) if (e.type === "thrown") window.__hoThrows.push(e.seat); }); return true; })()');
  const seq = await other.eval(`(() => { const c = __moonshot.client; const u = c.view.players[c.seat].u;
    const a = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]; const d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2];
    return c.throwRock([a[0] - u[0] * d, a[1] - u[1] * d, a[2] - u[2] * d], 7); })()`);
  let threw = false;
  try { await newHost.waitFor(`window.__hoThrows.includes(${S})`, 4000); threw = true; } catch { /* reported */ }
  check(`${label}: a throw by the other guest makes his rock on the new host`, threw, `command ${seq}`);
  return { newHost, other };
}

/**
 * (f) A page that knows only the room code opens made-up addresses: the old "-g1" and "-g2" forms
 * and an invented joiner id (a PeerJS id on the real broker, or a channel between tabs), and counts
 * anyone who connects to them. Returns { page, count() }.
 */
async function spyOn(browser, base, code) {
  const p = await browser.newPage();
  await p.setSize(480, 320);
  await p.goto(`${base}?name=Spy`);
  await p.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
  const names = [`moonshot-v1-${code}-g1`, `moonshot-v1-${code}-g2`, `moonshot-v1-j-madeup${code.toLowerCase()}`];
  await p.eval(`(() => { window.__spy = 0; window.__spyKeep = [];
    for (const n of ${JSON.stringify(names)}) {
      if (${ONLINE}) { const peer = new Peer(n, { debug: 0 }); peer.on('connection', () => { window.__spy++; }); window.__spyKeep.push(peer); }
      else { const ch = new BroadcastChannel(n); ch.onmessage = (e) => { if (e.data && e.data.to === 'host') window.__spy++; }; window.__spyKeep.push(ch); }
    }
    return true; })()`);
  return { page: p, count: () => p.eval('window.__spy') };
}

async function main() {
  const server = arg('base') ? null : await startServer();
  const base = arg('base') || server.base;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const shot = async (p, name) => { if (SHOTS) { await p.shot(join(SHOTS, `${name}.png`)); console.log(`SHOT  ${name}.png`); } };
  const browser = await launchBrowser();
  console.log(`hand-over check: ${MODE}, ${base}${SHOTS ? `, pictures in ${SHOTS}` : ''}`);
  const errorsOf = async (pages) => {
    const out = [];
    for (const p of pages) { if (!p) continue; out.push(...p.errors); try { out.push(...(await p.eval('__moonshot.errors'))); } catch { /* closed */ } }
    return out;
  };
  const all = [];
  try {
    // ---- a. The host leaves on purpose -------------------------------------------------------------
    if (ONLY.includes('a')) {
      const code = randomCode();
      const r = await roomWithMatch(browser, base, code, [[1000, 640], [844, 390, true], [1280, 720]]);
      all.push(...r.pages);
      const spy = ONLY.includes('f') ? await spyOn(browser, base, code) : null;
      if (spy) all.push(spy.page);
      const tally = await r.host.eval(TALLY);
      const t0 = Date.now();
      const leaverSeat = await r.host.eval('__moonshot.client.seat');
      await r.host.eval('__moonshot.leave()');
      const ho = await afterHost('a. host leaves on purpose', r.g1, r.g2, t0, tally, 3000, async (nh, other) => {
        for (const p of [nh, other]) {
          const sz = await p.eval('innerWidth + "x" + innerHeight');
          await shot(p, `newhost-countdown-${sz}`);
        }
      });
      const hs = await state(r.host);
      check('a. the old host is back at the menu', hs.screen === 'menu', JSON.stringify(hs));
      if (ho) {
        // 0.0.10: Leave keeps the room for Rejoin: the menu offers it at once (no reload) and it puts
        // the host back on his seat as an ordinary player of the room his heir now hosts.
        const label = await r.host.eval('(() => { const b = document.querySelector("#btn-rejoin"); return b ? b.textContent : ""; })()');
        check('a. after Leave the menu shows "Rejoin" with the room\'s code', label.includes(`Rejoin ${code}`), `"${label}"`);
        if (label.includes(`Rejoin ${code}`)) {
          await r.host.press('#btn-rejoin');
          let got = null;
          try {
            await r.host.waitFor('__moonshot.screen === "game" && __moonshot.client && __moonshot.client.status === "playing"', 15000);
            got = await state(r.host);
          } catch (e) { got = { error: e.message }; }
          const owner = got && !got.error ? await r.host.eval('__moonshot.client.owner') : null;
          check('a. Rejoin puts the leaver back on his seat, as an ordinary player', !!got && got.seat === leaverSeat && owner === false && !got.hosting, JSON.stringify({ got, leaverSeat, owner }));
        }
      }
      if (ho) { const t = await lastIn(ho.other); if (t) console.log(`INFO  knock on the hand-over: connected ${t.connectMs} ms, proof ${t.proofMs} ms, in ${t.welcomeMs} ms (the knock added ${t.proofMs - t.connectMs} ms)`); }
      if (spy) { await sleep(500); const n = await spy.count(); check('f. (room a) nobody connected to the made-up addresses ("-g1", "-g2", an invented joiner id)', n === 0, `${n} connections`); }
      if (ho) {
        const errs = await errorsOf(r.pages);
        check('a. no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
      }
      for (const p of all) await p.close().catch(() => {});
      all.length = 0;
    }

    // ---- b. The host's page vanishes; c. he comes back with Rejoin; d. a fourth page joins ------------
    let code2 = null, b = null;
    if (ONLY.includes('b') || ONLY.includes('d')) {
      code2 = randomCode();
      b = await roomWithMatch(browser, base, code2, [[1000, 640], [1000, 640], [1000, 640]]);
      all.push(...b.pages);
      if (ONLY.includes('f')) { b.spy = await spyOn(browser, base, code2); all.push(b.spy.page); }
    }
    let tHand = 0;
    let after = null;
    if (ONLY.includes('b')) {
      const tally = await b.host.eval(TALLY);
      const hostSeat = await b.host.eval('__moonshot.client.seat');
      const t0 = Date.now();
      tHand = t0;
      // Crashed: no hand-over, no goodbye; the guests notice by the heartbeat (10 s). (A crashed page
      // never answers, so the order is sent without waiting for one.)
      try { b.host.ws.send(JSON.stringify({ id: 999999, method: 'Page.crash' })); } catch { /* gone */ }
      await sleep(500);
      try { b.host.ws.close(); } catch { /* gone */ }
      // (Never spoken to again: a closed page would leave a request unanswered.)
      all.splice(all.indexOf(b.host), 1);
      b.pages[0] = null;
      b.host = null;
      after = await afterHost('b. host page closed without warning', b.g1, b.g2, t0, tally, 15000);
      if (after && ONLY.includes('c')) {
        // c. The old host opens the page again: the menu offers Rejoin, which gives his seat back.
        const back = await browser.newPage();
        all.push(back);
        await back.setSize(844, 390, { touch: true });
        await back.goto(`${base}?name=Host`);
        await back.waitFor('window.__moonshot && __moonshot.screen === "menu"', 10000);
        const label = await back.eval('(() => { const b = document.querySelector("#btn-rejoin"); return b ? b.textContent : ""; })()');
        check('c. the menu shows "Rejoin" with the room\'s code', label.includes(`Rejoin ${code2}`), `"${label}"`);
        await shot(back, 'menu-rejoin-844x390');
        if (SHOTS) {
          await back.setSize(1280, 720);
          await sleep(300);
          await shot(back, 'menu-rejoin-1280x720');
          await back.setSize(844, 390, { touch: true });
          await sleep(300);
        }
        await back.press('#btn-rejoin');
        let got = null;
        try {
          await back.waitFor('__moonshot.screen === "game" && __moonshot.client && __moonshot.client.status === "playing"', 15000);
          got = await state(back);
        } catch (e) { got = { error: e.message }; }
        const owner = got && !got.error ? await back.eval('__moonshot.client.owner') : null;
        check('c. Rejoin gets the old host his seat back, as a guest', !!got && got.seat === hostSeat && owner === false && !got.hosting, JSON.stringify({ got, hostSeat, owner }));
        const kind = await after.newHost.eval(`__moonshot.host.state.players[${hostSeat}].kind`);
        check('c. his seat is a person\'s again on the new host', kind === 'human', kind);
      }
    }
    if (ONLY.includes('d') && b) {
      if (!ONLY.includes('b')) {
        // Online: a hand-over on purpose first (the brief's a), then the fourth page.
        const tally = await b.host.eval(TALLY);
        const t0 = Date.now();
        tHand = t0;
        await b.host.eval('__moonshot.leave()');
        after = await afterHost('a/d. host leaves on purpose', b.g1, b.g2, t0, tally, 3000);
      }
      if (after) {
        // The new host takes the room's code as soon as the broker lets him (the old host's page gone).
        let held = null;
        // (The page notes when it took over and when it got the code; the check looks only now.)
        try { held = ((await after.newHost.waitFor('__moonshot.room && __moonshot.room.holdsCode && __moonshot.room.codeAfterMs >= 0 && __moonshot.room.codeAfterMs + 1', ONLINE ? 90000 : 15000, 100)) - 1) / 1000; } catch { held = null; }
        check('d. the new host holds the room\'s code', held !== null, held !== null ? `${held.toFixed(1)} s after taking the room over` : 'never');
        const fourth = await browser.newPage();
        all.push(fourth);
        await fourth.setSize(1000, 640);
        const t0 = Date.now();
        await fourth.goto(`${base}?${MODE}=join&code=${code2}&name=Dee`);
        let st = null;
        try {
          await fourth.waitFor('__moonshot.screen === "game" && __moonshot.client && __moonshot.client.status === "playing"', ONLINE ? 40000 : 15000);
          st = await state(fourth);
        } catch (e) { st = { error: e.message, ...(await state(fourth).catch(() => ({}))) }; }
        const gen = await after.newHost.eval('__moonshot.host.gen');
        check('d. a fourth page joins by the code after the hand-over', !!st && !st.error && st.gen === gen && gen >= 1, `${((Date.now() - t0) / 1000).toFixed(1)} s; ${JSON.stringify(st)}`);
        // A guest's link drops and he comes back to the (new) host: he knocks first.
        await after.other.eval('__moonshot.cutLink()');
        let back = false;
        try { await after.other.waitFor('__moonshot.screen === "game" && __moonshot.client && __moonshot.client.status === "playing"', ONLINE ? 40000 : 15000); back = true; } catch { /* reported */ }
        const t = back ? await lastIn(after.other) : null;
        check('d. a guest whose link dropped comes back (knocking first)', back && !!t && t.proofMs >= 0, JSON.stringify(t));
        if (t) console.log(`INFO  knock on a reconnection: connected ${t.connectMs} ms, proof ${t.proofMs} ms, in ${t.welcomeMs} ms (the knock added ${t.proofMs - t.connectMs} ms)`);
      }
      if (b.spy) { const n = await b.spy.count(); check('f. (rooms b to d) nobody connected to the made-up addresses', n === 0, `${n} connections`); }
      const errs = await errorsOf(all.filter((p) => p && p !== b.host && (!b.spy || p !== b.spy.page)));
      check('b-d. no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
    }
    for (const p of all) if (p) await p.close().catch(() => {});
    all.length = 0;

    // ---- g. The heir cannot reach a host who is alive: no take-over, no split -------------------------
    if (ONLY.includes('g')) {
      const code = randomCode();
      const r = await roomWithMatch(browser, base, code, [[1000, 640], [1000, 640], [1000, 640]]);
      all.push(...r.pages);
      const heir = (await r.g1.eval('__moonshot.client.heirYou')) ? r.g1 : r.g2;
      const other = heir === r.g1 ? r.g2 : r.g1;
      const hostAddr = await heir.eval('__moonshot.room.hostAddr');
      // As a network in between would: the heir's link to the host dies and the host's address gives "no route".
      await heir.eval(`__moonshot.block(${JSON.stringify(hostAddr)}, 'no-route')`);
      await heir.eval('__moonshot.cutLink()');
      let heirHosted = false, mostHosts = 0, otherOk = true;
      for (let i = 0; i < 24; i++) {
        const st = [await state(r.host), await state(heir), await state(other)];
        heirHosted = heirHosted || st[1].hosting;
        mostHosts = Math.max(mostHosts, st.filter((x) => x.hosting).length);
        if (i > 6) otherOk = otherOk && st[2].status === 'playing' && st[2].room && st[2].room.hostAddr === hostAddr;
        await sleep(500);
      }
      const hostStill = (await state(r.host)).hosting;
      check('g. the heir who cannot reach a live host does not take over', !heirHosted && hostStill, `heir hosted: ${heirHosted}; host still hosting: ${hostStill}`);
      check('g. the room is not split: one page hosts, the other guest stays in its match', mostHosts === 1 && otherOk, `most pages hosting at once: ${mostHosts}; other guest with the host: ${otherOk}`);
      await heir.eval('__moonshot.unblock()');
      let back = false;
      try { await heir.waitFor('__moonshot.screen === "game" && __moonshot.client && __moonshot.client.status === "playing" && !__moonshot.host', 20000); back = true; } catch { /* reported */ }
      const rs = await state(heir);
      check('g. once his link is back, the heir rejoins the same host as a guest', back && rs.room && rs.room.hostAddr === hostAddr && !rs.hosting, JSON.stringify(rs.room));
      const errs = await errorsOf(r.pages);
      check('g. no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
      for (const p of all) await p.close().catch(() => {});
      all.length = 0;
    }

    // ---- h. A stranger takes the code when the host's page vanishes ----------------------------------
    if (ONLY.includes('h')) {
      const code = randomCode();
      const r = await roomWithMatch(browser, base, code, [[1000, 640], [1000, 640], [1000, 640]]);
      all.push(...r.pages);
      const heirPage = (await r.g1.eval('__moonshot.client.heirYou')) ? r.g1 : r.g2;
      const other = heirPage === r.g1 ? r.g2 : r.g1;
      await crash(r.host);
      all.splice(all.indexOf(r.host), 1);
      // Another page that knows the code hosts it (the game's own page: it answers everyone as a host).
      const evil = await browser.newPage();
      all.push(evil);
      await evil.setSize(800, 500);
      await evil.goto(`${base}?${MODE}=host&code=${code}&name=Evil`);
      await evil.waitFor('window.__moonshot && __moonshot.host', 10000);
      await evil.eval(`(() => { const h = __moonshot.host; window.__heard = { knocks: 0, hellos: 0, tokens: [] };
        const om = h._onMessage.bind(h); h._onMessage = (peer, m) => { if (!peer.owner && m && m.t === 'knock') window.__heard.knocks++; if (!peer.owner && m && m.t === 'hello') { window.__heard.hellos++; window.__heard.tokens.push(String(m.token || '')); } return om(peer, m); };
        return true; })()`);
      let ok = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        const a = await state(heirPage), b = await state(other);
        if (a.hosting && b.status === 'playing' && b.room && a.room && b.room.hostAddr === a.room.hostAddr) { ok = true; break; }
        await sleep(300);
      }
      check('h. a stranger at the code: the heir still takes over and the other guest is with him', ok, `${((Date.now() - t0) / 1000).toFixed(1)} s after the crash`);
      const heard = JSON.parse(await evil.eval('JSON.stringify(window.__heard)'));
      check('h. the stranger received no hello and no token from the room', heard.hellos === 0 && heard.tokens.length === 0, `knocks ${heard.knocks}, hellos ${heard.hellos}`);
      const errs = await errorsOf([heirPage, other]);
      check('h. no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
      for (const p of all) await p.close().catch(() => {});
      all.length = 0;
    }

    // ---- i. A room member at the heir's freed address ---------------------------------------------
    if (ONLY.includes('i')) {
      const code = randomCode();
      const r = await roomWithMatch(browser, base, code, [[900, 560], [900, 560], [900, 560], [900, 560]]);
      all.push(...r.pages);
      const guests = [r.g1, r.g2, r.g3];
      let heir = null;
      for (const g of guests) if (await g.eval('__moonshot.client.heirYou')) heir = g;
      const rest = guests.filter((g) => g !== heir);
      const member = rest[0];
      const next = await member.eval('__moonshot.client.next');
      // The host's page and the heir's vanish together; the member takes the heir's freed address and
      // answers there as a host would (a made-up proof, a welcome to anything).
      await crash(r.host); await crash(heir);
      all.splice(all.indexOf(r.host), 1); all.splice(all.indexOf(heir), 1);
      await member.eval(`(() => { window.__fake = { knocks: 0, hellos: 0, tokens: [] }; const ch = new BroadcastChannel(${JSON.stringify(next)});
        ch.onmessage = ({ data }) => { if (!data || data.to !== 'host') return;
          if (data.kind === 'open') ch.postMessage({ to: data.from, kind: 'accepted' });
          else if (data.kind === 'data' && data.body) { const m = data.body;
            if (m.t === 'knock') { __fake.knocks++; ch.postMessage({ to: data.from, kind: 'data', body: { t: 'proof', mac: 'f'.repeat(64) } }); ch.postMessage({ to: data.from, kind: 'data', body: { t: 'welcome', v: 7, ok: true, you: 1, lobby: { seats: [] }, rules: {}, started: false, chat: [] } }); }
            if (m.t === 'hello') { __fake.hellos++; __fake.tokens.push(String(m.token || '')); } } };
        window.__fakeCh = ch; return true; })()`);
      await sleep(22000);
      const fake = JSON.parse(await member.eval('JSON.stringify(window.__fake)'));
      check('i. a member at the freed next address: tried, but nobody from the room sent him a hello', fake.knocks > 0 && fake.hellos === 0, `knocks ${fake.knocks}, hellos ${fake.hellos}`);
      for (const p of all) await p.close().catch(() => {});
      all.length = 0;
    }

    // ---- w. A wrong code: refused, and how long that takes -------------------------------------------
    if (ONLY.includes('w')) {
      const p = await browser.newPage();
      all.push(p);
      await p.setSize(1000, 640);
      const t0 = Date.now();
      await p.goto(`${base}?${MODE}=join&code=${randomCode()}&name=Wes`);
      let text = '';
      try { text = await p.waitFor('__moonshot.overlay === "failed" && document.querySelector(".ov-text").textContent', ONLINE ? 40000 : 15000); } catch (e) { text = e.message; }
      check(`w. a code nobody hosts is refused (${((Date.now() - t0) / 1000).toFixed(1)} s from opening the page)`, /No game/.test(text), text);
      await p.close().catch(() => {});
      all.splice(all.indexOf(p), 1);
    }

    // ---- e. In the lobby: the host leaves, the heir changes a setting and starts ------------------------
    if (ONLY.includes('e')) {
      const code = randomCode();
      const host = await browser.newPage(), g1 = await browser.newPage(), g2 = await browser.newPage();
      all.push(host, g1, g2);
      await host.setSize(1000, 640); await g1.setSize(844, 390, { touch: true }); await g2.setSize(1280, 720);
      await host.goto(`${base}?${MODE}=host&code=${code}&name=Host`);
      await host.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 12000);
      for (const [p, n] of [[g1, 'Ann'], [g2, 'Bob']]) {
        await p.goto(`${base}?${MODE}=join&code=${code}&name=${n}`);
        await p.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 12000);
        await sleep(200);
      }
      await host.eval('__moonshot.client.chat("back in a minute")');
      await sleep(400);
      const t0 = Date.now();
      await host.eval('__moonshot.leave()');
      let heir = null, other = null;
      try {
        await g1.waitFor('__moonshot.screen === "lobby" && __moonshot.client && __moonshot.client.status === "lobby" && __moonshot.client.gen === 1', 8000);
        await g2.waitFor('__moonshot.screen === "lobby" && __moonshot.client && __moonshot.client.status === "lobby" && __moonshot.client.gen === 1', 8000);
        heir = (await g1.eval('!!__moonshot.host')) ? g1 : g2;
        other = heir === g1 ? g2 : g1;
      } catch (e) { check('e. both guests are back in the lobby at the next generation', false, e.message); }
      if (heir) {
        check('e. both guests are back in the lobby, one of them hosting', true, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
        const hostTag = await other.eval('[...document.querySelectorAll(".seat.human")].filter((e) => e.querySelector(".tag")).map((e) => e.querySelector(".nm").textContent).join(",")');
        const heirName = await heir.eval('__moonshot.client.lobby.seats[__moonshot.client.seat].name');
        check('e. the lobby shows who hosts now', hostTag === heirName, `HOST mark on "${hostTag}", the heir is "${heirName}"`);
        const chatOk = await other.eval('__moonshot.client.chatLines.some((l) => l.text === "back in a minute") && __moonshot.client.chatLines.some((l) => l.sys && /host now/.test(l.text))');
        check('e. the chat carried over and says who hosts now', chatOk);
        await sleep(500);
        for (const p of [heir, other]) await shot(p, `lobby-after-handover-${await p.eval('innerWidth + "x" + innerHeight')}`);
        // The heir changes the settings by pressing them, the other readies, the heir starts.
        await heir.press('#set-mode .seg-btn[data-v="respawn"]');
        await other.waitFor('__moonshot.client.lobby.cfg.mode === "respawn"', 4000).then(() => check('e. the heir changes a setting (the mode) and everyone sees it', true), (e) => check('e. the heir changes a setting (the mode) and everyone sees it', false, e.message));
        await other.press('#lobby-action');
        await heir.waitFor('__moonshot.client.lobby.can', 6000).catch(() => {});
        await heir.press('#lobby-action');
        let started = false;
        try { await other.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready', 10000); started = true; } catch { /* reported */ }
        check('e. the heir starts the match', started);
      }
      const errs = await errorsOf(all);
      check('e. no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
    }
  } catch (e) {
    check('the check ran', false, e.stack || e.message);
  } finally {
    for (const p of all) if (p) await p.close().catch(() => {});
    await browser.close();
    if (server) server.stop();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `${failed} step(s) FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
