// The `.env` reader's coverage-cap contract: the one place the boot range is judged.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readConfig } from '../src/config.ts';

function withCap(value: string | undefined, body: (cap: number) => void): void {
  const before = process.env.COVERAGE_CAP;
  if (value === undefined) delete process.env.COVERAGE_CAP;
  else process.env.COVERAGE_CAP = value;
  try {
    body(readConfig().coverageCap);
  } finally {
    if (before === undefined) delete process.env.COVERAGE_CAP;
    else process.env.COVERAGE_CAP = before;
  }
}

test('COVERAGE_CAP defaults to 10 and accepts the whole-percent range 10..50', () => {
  withCap(undefined, (cap) => assert.strictEqual(cap, 10));
  withCap('10', (cap) => assert.strictEqual(cap, 10));
  withCap('50', (cap) => assert.strictEqual(cap, 50));
  withCap('25', (cap) => assert.strictEqual(cap, 25));
});

test('COVERAGE_CAP below 10, above 50 or fractional refuses boot and names the range', () => {
  const before = process.env.COVERAGE_CAP;
  try {
    for (const bad of ['9', '51', '0', '100', '10.5', 'abc']) {
      process.env.COVERAGE_CAP = bad;
      assert.throws(() => readConfig(), /COVERAGE_CAP must be a whole percentage between 10 and 50/);
    }
  } finally {
    if (before === undefined) delete process.env.COVERAGE_CAP;
    else process.env.COVERAGE_CAP = before;
  }
});

test('MOCK_FRAME_MS defaults to a slower 500 ms capture frame and accepts 100..10000', () => {
  const before = process.env.MOCK_FRAME_MS;
  try {
    delete process.env.MOCK_FRAME_MS;
    assert.strictEqual(readConfig().mockFrameMs, 500);
    for (const [raw, expected] of [['100', 100], ['250', 250], ['1000', 1000], ['10000', 10000]] as const) {
      process.env.MOCK_FRAME_MS = raw;
      assert.strictEqual(readConfig().mockFrameMs, expected);
    }
    for (const bad of ['99', '10001', '0', '500.5', 'slow']) {
      process.env.MOCK_FRAME_MS = bad;
      assert.throws(() => readConfig(), /MOCK_FRAME_MS/);
    }
  } finally {
    if (before === undefined) delete process.env.MOCK_FRAME_MS;
    else process.env.MOCK_FRAME_MS = before;
  }
});
