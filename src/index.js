'use strict';

/**
 * @goonerlabs/claim-guard
 *
 * Drain-resistant claim limiting for airdrops, faucets, and reward pools.
 * Enforces three independent rules per identity (wallet, phone, user id):
 *   - cooldown:     minimum gap between consecutive claims
 *   - window cap:   max number of claims within a rolling window
 *   - pool budget:  total amount the whole pool may ever pay out
 *
 * Zero dependencies. State lives in a pluggable async store (in-memory by
 * default); the clock is injectable so behaviour is fully testable.
 */

class MemoryStore {
  constructor() {
    this._m = new Map();
  }
  async get(key) {
    return this._m.has(key) ? this._m.get(key) : null;
  }
  async set(key, value) {
    this._m.set(key, value);
  }
}

const POOL_KEY = '__pool_consumed__';

function createClaimGuard(options) {
  const opts = options || {};
  const cooldownMs = opts.cooldownMs || 0;
  const windowMs = opts.windowMs || 0;
  const maxPerWindow = opts.maxPerWindow || 0;
  const poolTotal = opts.pool && opts.pool.total != null ? Number(opts.pool.total) : null;
  const store = opts.store || new MemoryStore();
  const now = opts.now || (() => Date.now());

  function prune(claims, t) {
    if (!windowMs) return claims.slice();
    return claims.filter((c) => t - c.t < windowMs);
  }

  function amountOf(o) {
    const a = o && o.amount != null ? Number(o.amount) : 1;
    if (!Number.isFinite(a) || a < 0) throw new RangeError('amount must be a non-negative number');
    return a;
  }

  async function evaluate(identity, amount, t) {
    const rec = (await store.get('claim:' + identity)) || { claims: [] };
    const claims = prune(rec.claims, t);

    if (cooldownMs && claims.length) {
      const since = t - claims[claims.length - 1].t;
      if (since < cooldownMs) {
        return { allowed: false, reason: 'cooldown', retryAfterMs: cooldownMs - since };
      }
    }
    if (maxPerWindow && windowMs && claims.length >= maxPerWindow) {
      return { allowed: false, reason: 'window_cap', retryAfterMs: claims[0].t + windowMs - t };
    }
    if (poolTotal != null) {
      const consumed = (await store.get(POOL_KEY)) || 0;
      if (consumed + amount > poolTotal) {
        return { allowed: false, reason: 'pool_exhausted', remaining: poolTotal - consumed };
      }
    }
    return { allowed: true };
  }

  /** Would a claim be allowed right now? Does not mutate state. */
  async function check(identity, o) {
    return evaluate(identity, amountOf(o), now());
  }

  /** Persist a claim (call after the payout actually succeeds). */
  async function record(identity, o) {
    const amount = amountOf(o);
    const t = now();
    const rec = (await store.get('claim:' + identity)) || { claims: [] };
    const claims = prune(rec.claims, t);
    claims.push({ t, amount });
    await store.set('claim:' + identity, { claims });
    if (poolTotal != null) {
      const consumed = (await store.get(POOL_KEY)) || 0;
      await store.set(POOL_KEY, consumed + amount);
    }
    return { t, amount };
  }

  /**
   * check() then record() if allowed. Convenient for single-process use; for a
   * distributed store wrap this behind a lock to keep it atomic.
   */
  async function claim(identity, o) {
    const res = await check(identity, o);
    if (res.allowed) await record(identity, o);
    return res;
  }

  /** How much of the pool budget is left (Infinity if no pool configured). */
  async function poolRemaining() {
    if (poolTotal == null) return Infinity;
    const consumed = (await store.get(POOL_KEY)) || 0;
    return poolTotal - consumed;
  }

  return { check, record, claim, poolRemaining };
}

module.exports = { createClaimGuard, MemoryStore };
