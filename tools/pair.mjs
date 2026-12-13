// Two players, two headless Edge pages: a check that online play works end to end. One page hosts
// a room, the other joins it by code; both ready up and the host starts (the page option ?auto=1
// does that). Then it checks, from each page's window.__moonshot, that:
//   1. the host's room opens and the guest gets in;
//   2. both are in the same match, at round 1, the guest in a person's seat;
//   3. a walk commanded on the guest moves his player on the host;
//   4. a throw commanded on the guest makes a rock of his on the host;
//   5. a chat line sent from each page reaches the other;
//   6. closing the guest's page turns his seat into a computer player on the host within 12 s;
//   7. neither page showed an error.
// It prints PASS or FAIL per step, then what it measured (the round trip, the fast lane, and on a
// failed connection the browser's ICE states), and exits with 1 if any step failed.
//
// Usage: node tools/pair.mjs [--local | --online] [--relay] [--base=http://localhost:5173/]
//   --local    BroadcastChannel between the two pages (one browser profile; no internet needed)
//   --online   real PeerJS: the public broker, STUN, and the relay, over the internet
//   --relay    with --online: connections go through the relay or not at all (?relay=only)
//   --base     a server already running; without it the check starts tools/serve.mjs itself on a
//              spare port, bound to this computer only, and stops it at the end
// Modelled on tools/realshot.mjs: the browser is driven over its debugging port, no packages.
// The helpers (startServer, launchBrowser, a page's eval/waitFor/shot/input) are exported for
// other checks.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts tools/serve.mjs on a spare port (this computer only). Returns { base, stop() }. */
export async function startServer() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const port = 9600 + Math.floor(Math.random() * 300);
    const child = spawn(process.execPath, [join(ROOT, 'tools', 'serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const ok = await new Promise((res) => {
      const t = setTimeout(() => res(false), 4000);
      child.stdout.on('data', (d) => { if (String(d).includes('Dev server')) { clearTimeout(t); res(true); } });
      child.on('exit', () => { clearTimeout(t); res(false); });
    });
    if (ok) return { base: `http://localhost:${port}/`, port, stop: () => { try { child.kill(); } catch { /* gone */ } } };
    try { child.kill(); } catch { /* gone */ }
  }
  throw new Error('could not start tools/serve.mjs');
}

/** One page, driven over its own debugging connection. */
class Page {
  constructor(ws, id) {
    this.ws = ws;
    this.id = id;
    this.nextId = 1;
    this.waiting = new Map();
    this.errors = [];
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.waiting.has(msg.id)) { this.waiting.get(msg.id)(msg); this.waiting.delete(msg.id); }
      if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') this.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    };
  }

  send(method, params = {}) {
    return new Promise((res) => {
      const id = this.nextId++;
      this.waiting.set(id, res);
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch { this.waiting.delete(id); res({ error: { message: 'closed' } }); }
    });
  }

  /** Sets the page's size (CSS pixels); `touch` makes it a phone: touch input, mobile layout. */
  async setSize(width, height, { touch = false, dpr = 1 } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: dpr, mobile: touch,
      ...(touch ? { screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } } : {}),
    });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 0 });
    this.touch = touch;
  }

  async goto(url) { await this.send('Page.navigate', { url }); }

  /** Evaluates an expression in the page; returns its value (promises are awaited). */
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.error) throw new Error(r.error.message);
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result.result.value;
  }

  /** Polls an expression until it is truthy; returns its value, or throws after `timeoutMs`. */
  async waitFor(expr, timeoutMs = 10000, everyMs = 150) {
    const end = Date.now() + timeoutMs;
    let last = null;
    for (;;) {
      try { last = await this.eval(expr); } catch (e) { last = `threw: ${e.message}`; }
      if (last && !(typeof last === 'string' && last.startsWith('threw:'))) return last;
      if (Date.now() > end) throw new Error(`timed out waiting for ${expr} (last: ${JSON.stringify(last)})`);
      await sleep(everyMs);
    }
  }

  async shot(path) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(r.result.data, 'base64'));
  }

  // ---- Trusted input (as a person's: the page cannot tell it from a real one) ------------------
  async mouse(type, x, y, buttons = 1) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : buttons, clickCount: 1, pointerType: 'mouse' });
  }
  async click(x, y) { await this.mouse('mouseMoved', x, y, 0); await this.mouse('mousePressed', x, y); await this.mouse('mouseReleased', x, y); }
  async touchAt(type, x, y) {
    await this.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
  }
  /** Several fingers at once: `points` is [{ id, x, y }] (the fingers down after this event). */
  async touches(type, points) {
    await this.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((q) => ({ x: q.x, y: q.y, id: q.id, radiusX: 4, radiusY: 4, force: 1 })) });
  }
  async tap(x, y) { await this.touchAt('touchStart', x, y); await sleep(30); await this.touchAt('touchEnd', x, y); }
  /** A press here, use the page's own buttons and fields: it clicks (or taps) the element's middle. */
  async press(selector) {
    const box = await this.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
    if (!box) throw new Error(`nothing to press at ${selector}`);
    if (this.touch) await this.tap(box.x, box.y); else await this.click(box.x, box.y);
    return box;
  }
  /** A drag from (x0, y0) to (x1, y1) in `steps` moves, by mouse or by finger. */
  async drag(x0, y0, x1, y1, steps = 8, stepMs = 16) {
    if (this.touch) {
      await this.touchAt('touchStart', x0, y0);
      for (let i = 1; i <= steps; i++) { await sleep(stepMs); await this.touchAt('touchMove', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); }
      await sleep(stepMs);
      await this.touchAt('touchEnd', x1, y1);
    } else {
      await this.mouse('mouseMoved', x0, y0, 0);
      await this.mouse('mousePressed', x0, y0);
      for (let i = 1; i <= steps; i++) { await sleep(stepMs); await this.mouse('mouseMoved', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); }
      await sleep(stepMs);
      await this.mouse('mouseReleased', x1, y1);
    }
  }
  async key(key, code = key, text = '') {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text, windowsVirtualKeyCode: key === 'Enter' ? 13 : key === 'Escape' ? 27 : 0 });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: key === 'Enter' ? 13 : key === 'Escape' ? 27 : 0 });
  }
  async type(text) { await this.send('Input.insertText', { text }); }

  async close() {
    await this.send('Page.close');
    try { this.ws.close(); } catch { /* gone */ }
  }
}

/** Starts headless Edge. Returns { newPage(), close() }. Every page shares one browser profile. */
export async function launchBrowser({ width = 1280, height = 720, gpu = false } = {}) {
  const port = 9300 + Math.floor(Math.random() * 280);
  const profile = mkdtempSync(join(tmpdir(), 'edge-pair-'));
  const proc = spawn(EDGE, [
    '--headless=new', ...(gpu ? ['--ignore-gpu-blocklist', '--enable-gpu'] : ['--disable-gpu']),
    '--no-first-run', '--mute-audio', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore' });
  const http = `http://127.0.0.1:${port}`;
  let first = null;
  for (let i = 0; i < 80 && !first; i++) {
    try {
      const list = await (await fetch(`${http}/json/list`)).json();
      first = list.find((t) => t.type === 'page') || null;
    } catch { /* not up yet */ }
    if (!first) await sleep(250);
  }
  if (!first) { proc.kill(); throw new Error('Edge did not start'); }
  const pages = [];
  const open = async (target) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const page = new Page(ws, target.id);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    pages.push(page);
    return page;
  };
  // Every page after the first gets a window of its own: a tab behind another is hidden, and a
  // hidden page's animation frames stop and its timers slow down, which is not what is checked.
  const version = await (await fetch(`${http}/json/version`)).json();
  const browserWs = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { browserWs.onopen = res; browserWs.onerror = rej; });
  let bId = 1;
  const bWait = new Map();
  browserWs.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && bWait.has(msg.id)) { bWait.get(msg.id)(msg); bWait.delete(msg.id); } };
  const bSend = (method, params = {}) => new Promise((res) => { const id = bId++; bWait.set(id, res); browserWs.send(JSON.stringify({ id, method, params })); });
  let usedFirst = false;
  return {
    async newPage() {
      if (!usedFirst) { usedFirst = true; return open(first); }
      const made = await bSend('Target.createTarget', { url: 'about:blank', newWindow: true });
      const targetId = made.result && made.result.targetId;
      for (let i = 0; i < 40; i++) {
        const list = await (await fetch(`${http}/json/list`)).json();
        const t = list.find((x) => x.id === targetId);
        if (t) return open(t);
        await sleep(100);
      }
      throw new Error('the new window did not appear');
    },
    async close() {
      for (const p of pages) { try { p.ws.close(); } catch { /* gone */ } }
      try { browserWs.close(); } catch { /* gone */ }
      proc.kill();
      await sleep(600);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold a file */ }
    },
  };
}

/** A room code from the game's alphabet. */
export function randomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c = '';
  for (let i = 0; i < 5; i++) c += letters[Math.floor(Math.random() * letters.length)];
  return c;
}

async function main() {
  const args = process.argv.slice(2);
  const online = args.includes('--online');
  const relay = args.includes('--relay');
  const baseArg = (args.find((a) => a.startsWith('--base=')) || '').slice(7);
  const mode = online ? 'online' : 'local';
  const results = [];
  const step = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  };
  const server = baseArg ? null : await startServer();
  const base = baseArg || server.base;
  const browser = await launchBrowser();
  const code = randomCode();
  const extra = relay ? '&relay=only' : '';
  const joinWait = online ? 30000 : 8000;
  console.log(`pair check: ${mode}${relay ? ' (relay only)' : ''}, room ${code}, ${base}`);
  let host = null, guest = null;
  try {
    host = await browser.newPage();
    guest = await browser.newPage();
    for (const p of [host, guest]) await p.setSize(1000, 640);

    // 1. The room opens and the guest gets in.
    await host.goto(`${base}?${mode}=host&code=${code}&name=Host&auto=1${extra}`);
    let opened = false;
    try { await host.waitFor('window.__moonshot && __moonshot.screen === "lobby"', joinWait); opened = true; } catch (e) { /* reported below */ }
    step('the host opens a room', opened, opened ? '' : await host.eval('JSON.stringify({ screen: __moonshot.screen, overlay: __moonshot.overlay, text: (document.querySelector(".ov-text") || {}).textContent, ice: __moonshot.ice() })').catch((e) => e.message));
    if (!opened) throw new Error('stop');
    const t0 = Date.now();
    await guest.goto(`${base}?${mode}=join&code=${code}&name=Guest&auto=1${extra}`);
    let joined = false;
    try { await guest.waitFor('window.__moonshot && (__moonshot.screen === "lobby" || __moonshot.screen === "game")', joinWait); joined = true; } catch { /* reported */ }
    step('the guest joins by code', joined, joined ? `${Date.now() - t0} ms` : await guest.eval('JSON.stringify({ screen: __moonshot.screen, overlay: __moonshot.overlay, text: (document.querySelector(".ov-text") || {}).textContent, ice: __moonshot.ice() })').catch((e) => e.message));
    if (!joined) throw new Error('stop');

    // 2. The same match, round 1.
    let same = false, detail = '';
    try {
      await host.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready', 15000);
      await guest.waitFor('__moonshot.screen === "game" && __moonshot.view && __moonshot.view.ready', 15000);
      const g = await guest.eval('JSON.stringify({ seat: __moonshot.client.seat, round: __moonshot.view.round, n: __moonshot.view.players.length })');
      const hs = await host.eval('JSON.stringify({ round: __moonshot.view.round, kinds: __moonshot.host.state.players.map((p) => p.kind), seed: __moonshot.host.state.seed })');
      const gi = JSON.parse(g), hi = JSON.parse(hs);
      detail = `guest seat ${gi.seat + 1}, rounds ${hi.round}/${gi.round}, seats ${hi.kinds.join(',')}`;
      same = gi.seat >= 0 && gi.round === 1 && hi.round === 1 && hi.kinds[gi.seat] === 'human' && gi.n === hi.kinds.length;
    } catch (e) { detail = e.message; }
    step('both are in the same match at round 1', same, detail);
    const S = await guest.eval('__moonshot.client.seat');

    // 3. A walk on the guest moves him on the host.
    let walked = false;
    try {
      await guest.waitFor('__moonshot.view.phase === "play"', 8000);
      await sleep(300);
      const u0 = JSON.parse(await host.eval(`JSON.stringify(__moonshot.host.state.players[${S}].u)`));
      await guest.eval('(() => { const c = __moonshot.client; const u = c.view.players[c.seat].u; return c.walk([-u[0], -u[1] + 0.3, -u[2]]); })()');
      await sleep(1500);
      const u1 = JSON.parse(await host.eval(`JSON.stringify(__moonshot.host.state.players[${S}].u)`));
      const d = Math.hypot(u1[0] - u0[0], u1[1] - u0[1], u1[2] - u0[2]) * 10;
      walked = d > 1;
      detail = `moved ${d.toFixed(2)} units on the host`;
    } catch (e) { detail = e.message; }
    step('a walk commanded on the guest appears on the host', walked, detail);

    // 4. A throw on the guest makes his rock on the host.
    let threw = false;
    try {
      await host.eval('(() => { window.__pairThrows = []; __moonshot.host.on("events", (evs) => { for (const e of evs) if (e.type === "thrown") window.__pairThrows.push(e.seat); }); return true; })()');
      const seq = await guest.eval(`(() => { const c = __moonshot.client; const u = c.view.players[c.seat].u;
        const a = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]; const d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2];
        return c.throwRock([a[0] - u[0] * d, a[1] - u[1] * d, a[2] - u[2] * d], 7); })()`);
      await host.waitFor(`window.__pairThrows.includes(${S})`, 4000);
      threw = true;
      detail = `command ${seq}`;
    } catch (e) { detail = e.message; }
    step('a throw commanded on the guest appears on the host', threw, detail);

    // 5. Chat both ways.
    let chatted = false;
    try {
      await guest.eval('__moonshot.client.chat("hello from the guest")');
      await host.eval('__moonshot.client.chat("hello from the host")');
      await host.waitFor('__moonshot.client.chatLines.some((l) => l.text === "hello from the guest" && l.name === "Guest")', 4000);
      await guest.waitFor('__moonshot.client.chatLines.some((l) => l.text === "hello from the host" && l.name === "Host")', 4000);
      chatted = true;
    } catch (e) { detail = e.message; }
    step('a chat line from each page reaches the other', chatted, chatted ? '' : detail);

    // What the link was like.
    await sleep(2000);
    const info = await guest.eval('JSON.stringify({ rtt: Math.round(__moonshot.client.rtt), lanes: __moonshot.lanes() })');
    const hostLanes = await host.eval('JSON.stringify([...__moonshot.host.peers.values()].filter((p) => !p.owner).map((p) => p.conn.lanes ? p.conn.lanes() : null))');
    console.log(`INFO  guest round trip ${JSON.parse(info).rtt} ms; guest lanes ${JSON.stringify(JSON.parse(info).lanes)}`);
    console.log(`INFO  host's lanes to the guest ${hostLanes}`);
    if (online) console.log(`INFO  ICE ${await guest.eval('JSON.stringify(__moonshot.ice())')}`);

    // 6. The guest's page closes: a computer player takes his seat on the host.
    let replaced = false;
    const tc = Date.now();
    await guest.close();
    guest = null;
    try {
      await host.waitFor(`__moonshot.host.state.players[${S}].kind === "bot"`, 12000, 100);
      replaced = true;
      detail = `after ${((Date.now() - tc) / 1000).toFixed(1)} s`;
    } catch (e) { detail = e.message; }
    step('closing the guest\'s page gives his seat to a computer player within 12 s', replaced, detail);

    // 7. No errors on either page.
    const hostErrs = (await host.eval('__moonshot.errors').catch(() => [])) || [];
    const errs = [...host.errors, ...hostErrs];
    step('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) {
    if (e.message !== 'stop') { step('the check ran', false, e.message); }
  } finally {
    if (guest && guest.errors.length) console.log(`guest page errors: ${guest.errors.slice(0, 3).join(' | ')}`);
    await browser.close();
    if (server) server.stop();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `${failed} step(s) FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
