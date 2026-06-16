'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createClaimGuard, MemoryStore } = require('../src/index.js');

test('cooldown blocks rapid re-claims and clears after the gap', async () => {
  let clock = 0;
  const g = createClaimGuard({ cooldownMs: 100, now: () => clock });
  assert.deepStrictEqual(await g.claim('u'), { allowed: true });
  const r = await g.check('u');
  assert.strictEqual(r.allowed, false);
  assert.strictEqual(r.reason, 'cooldown');
  assert.strictEqual(r.retryAfterMs, 100);
  clock = 100;
  assert.strictEqual((await g.check('u')).allowed, true);
});

test('window cap blocks after N claims and recovers as the window slides', async () => {
  let clock = 0;
  const g = createClaimGuard({ maxPerWindow: 2, windowMs: 1000, now: () => clock });
  await g.claim('u');
  clock = 10;
  await g.claim('u');
  clock = 20;
  const r = await g.check('u');
  assert.strictEqual(r.reason, 'window_cap');
  assert.strictEqual(r.retryAfterMs, 980); // oldest(0) + 1000 - now(20)
  clock = 1001; // first claim falls out of the window
  assert.strictEqual((await g.check('u')).allowed, true);
});

test('pool budget blocks over-draw and reports remaining', async () => {
  const g = createClaimGuard({ pool: { total: 100 } });
  assert.strictEqual((await g.claim('a', { amount: 60 })).allowed, true);
  const r = await g.check('b', { amount: 60 });
  assert.strictEqual(r.reason, 'pool_exhausted');
  assert.strictEqual(r.remaining, 40);
  assert.strictEqual((await g.claim('b', { amount: 40 })).allowed, true);
  assert.strictEqual(await g.poolRemaining(), 0);
});

test('check() does not consume state', async () => {
  const g = createClaimGuard({ cooldownMs: 100 });
  await g.check('u');
  await g.check('u');
  assert.strictEqual((await g.claim('u')).allowed, true);
});

test('per-identity isolation', async () => {
  const g = createClaimGuard({ cooldownMs: 1000, now: () => 0 });
  assert.strictEqual((await g.claim('alice')).allowed, true);
  assert.strictEqual((await g.claim('bob')).allowed, true);
  assert.strictEqual((await g.check('alice')).reason, 'cooldown');
});

test('works with an external store implementation', async () => {
  const store = new MemoryStore();
  let clock = 0;
  const g = createClaimGuard({ cooldownMs: 50, store, now: () => clock });
  await g.claim('u');
  // a fresh guard sharing the same store sees the recorded claim
  const g2 = createClaimGuard({ cooldownMs: 50, store, now: () => clock });
  assert.strictEqual((await g2.check('u')).reason, 'cooldown');
});

test('negative amounts are rejected', async () => {
  const g = createClaimGuard({ pool: { total: 10 } });
  await assert.rejects(() => g.check('u', { amount: -1 }), RangeError);
});
