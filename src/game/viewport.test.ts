import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeViewportTransform,
  formatReplayCode,
  parseReplayCode,
  stepAccumulator,
} from './viewport';

test('fixed 60 Hz accumulator produces 60 ticks per second at 60Hz, 120Hz, and 144Hz', () => {
  for (const refreshHz of [30, 60, 120, 144]) {
    const dt = 1 / refreshHz;
    let rem = 0;
    let totalSteps = 0;
    for (let f = 0; f < refreshHz; f++) {
      const res = stepAccumulator(rem, dt);
      rem = res.remainder;
      totalSteps += res.steps;
    }
    // Within 1 tick due to floating remainder boundary
    assert.ok(
      totalSteps >= 59 && totalSteps <= 60,
      `refresh ${refreshHz}Hz yielded ${totalSteps} steps`,
    );
  }
});

test('accumulator clamps tab-switch hiccups cleanly', () => {
  const res = stepAccumulator(0, 5.0);
  assert.equal(res.steps, 3);
  assert.ok(res.remainder < 1 / 60);
});

test('responsive viewport centers logical 480x640 playfield across desktop and mobile', () => {
  const desktop = computeViewportTransform(1440, 900);
  assert.ok(Math.abs(desktop.playHeight - 900) < 0.01);
  assert.ok(desktop.offsetX > 0);
  assert.equal(desktop.offsetY, 0);

  const mobile = computeViewportTransform(390, 844);
  assert.ok(Math.abs(mobile.playWidth - 390) < 0.01);
  assert.equal(mobile.offsetX, 0);
  assert.ok(mobile.offsetY > 0);
});

test('replay code round-trips seed, ticks, and flap timestamps', () => {
  const input = { seed: 0x1ca5n, totalTicks: 251, flapTicks: [0, 53, 90, 127] };
  const encoded = formatReplayCode(input);
  assert.equal(encoded, 'EK1:1ca5:251:0,53,90,127');
  const decoded = parseReplayCode(encoded);
  assert.deepEqual(decoded, input);
  assert.equal(parseReplayCode('bad-token'), null);
});
