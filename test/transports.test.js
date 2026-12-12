// Tests for the transports: the memory link keeps the reliable lane in order under jitter, loses
// and reorders only on the fast lane, cuts big messages into parts and puts them back, and a
// transport with no fast lane sends fast messages reliably. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryPair, memoryLink, MAX_MESSAGE } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';

test('memory link: reliable messages arrive in order, after the delay, never lost', () => {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay: 100, jitter: 40, loss: 0.5, seed: 3 });
  const [a, b] = link.pair();
  const got = [];
  b.onmessage = (m) => got.push([m.n, sched.now()]);
  for (let i = 0; i < 200; i++) { sched.runUntil(i * 5); a.send({ n: i }); }
  sched.runUntil(5000);
  assert.deepEqual(got.map((g) => g[0]), Array.from({ length: 200 }, (_, i) => i));
  assert.ok(got.every(([n, t]) => t - n * 5 >= 60 - 1e-9), 'none early');
});

test('memory link: the fast lane loses about the set share and may reorder', () => {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay: 100, jitter: 40, loss: 0.05, seed: 9 });
  const [a, b] = link.pair();
  const got = [];
  b.onmessage = (m) => got.push(m.n);
  for (let i = 0; i < 2000; i++) { sched.runUntil(i * 2); a.sendFast({ n: i }); }
  sched.runUntil(10000);
  const lost = 2000 - got.length;
  assert.equal(lost, link.lost);
  assert.ok(lost > 60 && lost < 140, `lost ${lost} of 2000`);
  assert.ok(got.some((n, i) => i > 0 && n < got[i - 1]), 'some arrive out of order');
});

test('memory link: big messages are cut up and put back; a big fast message goes reliably', () => {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay: 10, loss: 1, seed: 1 });
  const [a, b] = link.pair(2048);
  const got = [];
  b.onmessage = (m) => got.push(m);
  const big = { t: 'big', s: 'x'.repeat(10000), u: 'é'.repeat(3000) };
  a.send(big);
  a.sendFast(big); // too big for one fast message: sent reliably, so it is not lost
  a.sendFast({ t: 'small' }); // the fast lane loses everything here (loss 1)
  sched.runUntil(1000);
  assert.deepEqual(got, [big, big]);
});

test('memoryPair has no fast lane: sendFast is delivered like send, at once', () => {
  const [a, b] = memoryPair();
  const got = [];
  b.onmessage = (m) => got.push(m.n);
  a.sendFast({ n: 1 }); a.send({ n: 2 }); a.sendFast({ n: 3 });
  assert.deepEqual(got, [1, 2, 3]);
  let closed = false;
  b.onclose = () => { closed = true; };
  a.close();
  assert.ok(closed && !a.open && !b.open);
  assert.ok(MAX_MESSAGE > 2048);
});
