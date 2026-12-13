// Tests for the computer players' levels (0.0.06), from all-computer matches: over 200 rounds of
// one against one on the standard world, hard beats normal and normal beats easy in 65-80% of
// rounds; and against a person who stands still beside three computer players of one level, easy
// takes at least 60 s on average (40 trials) to land three hits, normal at least 30 s. Prints the
// table. Deterministic (fixed seeds), so the numbers only change when the code does. Run with:
// npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { C, createMatch, step, ticksFor } from '../src/sim/index.js';

/** Share of rounds level a wins against level b, one against one on standard (seats alternate). */
function duel(a, b, rounds, seed0) {
  let wa = 0, secs = 0;
  for (let k = 0; k < rounds; k++) {
    const swap = k % 2 === 1;
    const seats = swap ? [{ kind: 'bot', level: b }, { kind: 'bot', level: a }] : [{ kind: 'bot', level: a }, { kind: 'bot', level: b }];
    const st = createMatch({ seed: seed0 + k * 7, seats, rules: { countdown: 0, roundTime: 240, world: 'standard', worldSeed: 1 + (k % 20) } });
    let steps = 0;
    while (st.phase === 'play' && steps < ticksFor(400)) { step(st, null); steps++; }
    secs += steps * C.DT;
    const A = st.winners.includes(swap ? 1 : 0), B = st.winners.includes(swap ? 0 : 1);
    wa += A && B ? 0.5 : A ? 1 : 0;
  }
  return { share: wa / rounds, mean: secs / rounds };
}

/**
 * Seconds until a person who never moves has taken three hits (meteors not counted) from three
 * computer players of one level, on standard; the average over `trials` (a trial is cut at 300 s).
 */
function idle(level, trials, seed0) {
  let sum = 0;
  for (let k = 0; k < trials; k++) {
    const seats = [{ kind: 'human' }, { kind: 'bot', level }, { kind: 'bot', level }, { kind: 'bot', level }];
    const st = createMatch({ seed: seed0 + k * 13, seats, rules: { countdown: 0, roundTime: 1e6, lives: 9, world: 'standard', worldSeed: 1 + (k % 20) } });
    let hits = 0, steps = 0;
    while (steps < ticksFor(300) && hits < 3 && st.phase === 'play') {
      for (const e of step(st, null)) if (e.type === 'hit' && e.seat === 0 && !e.meteor) hits++;
      steps++;
    }
    sum += hits >= 3 ? steps * C.DT : 300;
  }
  return sum / trials;
}

test('levels: hard beats normal and normal beats easy in 65-80% of 200 one-against-one rounds on standard', () => {
  const hn = duel('hard', 'normal', 200, 1000);
  const ne = duel('normal', 'easy', 200, 5000);
  console.log('  level calibration, 200 rounds of 1 against 1 on standard:');
  console.log(`    hard beats normal   ${(hn.share * 100).toFixed(1)}%   (rounds average ${hn.mean.toFixed(0)} s)`);
  console.log(`    normal beats easy   ${(ne.share * 100).toFixed(1)}%   (rounds average ${ne.mean.toFixed(0)} s)`);
  assert.ok(hn.share >= 0.65 && hn.share <= 0.8, `hard vs normal ${hn.share}`);
  assert.ok(ne.share >= 0.65 && ne.share <= 0.8, `normal vs easy ${ne.share}`);
});

test('levels: a person standing still takes three hits from three easy ones in 60 s or more on average, from normal in 30 s or more', () => {
  const easy = idle('easy', 40, 9000), normal = idle('normal', 40, 9000), hard = idle('hard', 40, 9000);
  console.log('  a person standing still, three computer players, average time to three hits (40 trials):');
  console.log(`    easy ${easy.toFixed(1)} s   normal ${normal.toFixed(1)} s   hard ${hard.toFixed(1)} s`);
  assert.ok(easy >= 60, `easy ${easy}`);
  assert.ok(normal >= 30, `normal ${normal}`);
});
