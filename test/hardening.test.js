'use strict';

// Regression tests for the 0.1.1 hardening pass.
const { test } = require('node:test');
const assert = require('node:assert');
const { createClaimGuard } = require('../src/index.js');

test('concurrent claims cannot over-drain the pool (default store)', async () => {
  const g = createClaimGuard({ pool: { total: 10 } }); // funds exactly one claim of 10
  const results = await Promise.all(
    Array.from({ length: 50 }, () => g.claim('whale', { amount: 10 }))
  );
  assert.strictEqual(results.filter((r) => r.allowed).length, 1);
  assert.strictEqual(await g.poolRemaining(), 0);
});

test('concurrent claims cannot exceed the window cap', async () => {
  const g = createClaimGuard({ maxPerWindow: 3, windowMs: 1000, now: () => 0 });
  const results = await Promise.all(Array.from({ length: 20 }, () => g.claim('u')));
  assert.strictEqual(results.filter((r) => r.allowed).length, 3);
});

test('concurrent claims respect the cooldown', async () => {
  const g = createClaimGuard({ cooldownMs: 1000, now: () => 0 });
  const results = await Promise.all(Array.from({ length: 10 }, () => g.claim('u')));
  assert.strictEqual(results.filter((r) => r.allowed).length, 1);
});

test('a NaN / non-finite / non-number pool.total throws instead of failing open', () => {
  assert.throws(() => createClaimGuard({ pool: { total: NaN } }), RangeError);
  assert.throws(() => createClaimGuard({ pool: { total: Infinity } }), RangeError);
  assert.throws(() => createClaimGuard({ pool: { total: -5 } }), RangeError);
  assert.throws(() => createClaimGuard({ pool: { total: '100' } }), RangeError);
});

test('maxPerWindow without windowMs is rejected at construction', () => {
  assert.throws(() => createClaimGuard({ maxPerWindow: 3 }), RangeError);
});

test('a non-finite clock throws instead of silently bypassing limits', async () => {
  const g = createClaimGuard({ cooldownMs: 100, now: () => NaN });
  await assert.rejects(() => g.claim('u'), RangeError);
});

test('a non-number amount is rejected', async () => {
  const g = createClaimGuard({ pool: { total: 100 } });
  await assert.rejects(() => g.check('u', { amount: '5' }), RangeError);
  await assert.rejects(() => g.check('u', { amount: [] }), RangeError);
});

test('release() refunds reserved budget and never goes negative or above the ceiling', async () => {
  const g = createClaimGuard({ pool: { total: 100 } });
  await g.claim('u', { amount: 30 });
  assert.strictEqual(await g.poolRemaining(), 70);
  await g.release('u', { amount: 30 }); // payout failed -> refund
  assert.strictEqual(await g.poolRemaining(), 100);
  await g.release('u', { amount: 1000 }); // over-refund is clamped
  assert.strictEqual(await g.poolRemaining(), 100);
});
