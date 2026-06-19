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
 * Concurrency: `claim()` / `record()` / `release()` are serialized in-process
 * (per identity, or globally while a pool budget is configured) so the default
 * in-memory store is correct under concurrent claims. A distributed store shared
 * across processes still needs atomic counters or an external lock for the pool.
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

  // A cap without a window would be silently ignored — fail fast instead.
  if (maxPerWindow && !windowMs) {
    throw new RangeError('maxPerWindow requires windowMs to be set');
  }

  // Validate the pool budget up front so a malformed value (NaN, negative,
  // non-number) can never silently disable the ceiling and fail OPEN.
  let poolTotal = null;
  if (opts.pool && opts.pool.total != null) {
    const tot = opts.pool.total;
    if (typeof tot !== 'number' || !Number.isFinite(tot) || tot < 0) {
      throw new RangeError('pool.total must be a non-negative finite number');
    }
    poolTotal = tot;
  }

  const store = opts.store || new MemoryStore();
  const now = opts.now || (() => Date.now());

  // ---- per-key in-process serialization ----
  const _locks = new Map();
  function withKeyLock(key, fn) {
    const prev = _locks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tracked = next.then(() => {}, () => {});
    _locks.set(key, tracked);
    tracked.then(() => {
      if (_locks.get(key) === tracked) _locks.delete(key);
    });
    return next;
  }
  function lockKeyFor(identity) {
    // With a pool, serialize every claim globally so two identities can't both
    // pass the budget check before either records. Otherwise serialize per
    // identity so unrelated identities still run concurrently.
    return poolTotal != null ? '__global__' : 'id:' + String(identity);
  }

  function clock() {
    const t = now();
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError('now() must return a finite number');
    }
    return t;
  }

  function amountOf(o) {
    if (!o || o.amount == null) return 1;
    const a = o.amount;
    if (typeof a !== 'number' || !Number.isFinite(a) || a < 0) {
      throw new RangeError('amount must be a non-negative finite number');
    }
    return a;
  }

  function prune(claims, t) {
    if (!windowMs) return claims.slice();
    return claims.filter((c) => t - c.t < windowMs);
  }

  async function _evaluate(identity, amount, t) {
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

  async function _record(identity, amount, t) {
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

  /** Would a claim be allowed right now? Does not mutate state. */
  async function check(identity, o) {
    return _evaluate(identity, amountOf(o), clock());
  }

  /** Persist a claim (call after the payout actually succeeds). */
  async function record(identity, o) {
    const amount = amountOf(o);
    return withKeyLock(lockKeyFor(identity), () => _record(identity, amount, clock()));
  }

  /**
   * check() then record() if allowed, atomically against other claims in this
   * process. For a distributed store, the per-process lock still applies but the
   * pool ceiling needs atomic store counters or an external lock across nodes.
   */
  async function claim(identity, o) {
    const amount = amountOf(o);
    return withKeyLock(lockKeyFor(identity), async () => {
      const t = clock();
      const res = await _evaluate(identity, amount, t);
      if (res.allowed) await _record(identity, amount, t);
      return res;
    });
  }

  /**
   * Refund pool budget reserved by a claim whose payout ultimately failed (use
   * after `claim()` if the on-chain transfer threw). No-op without a pool.
   */
  async function release(identity, o) {
    if (poolTotal == null) return;
    const amount = amountOf(o);
    return withKeyLock('__global__', async () => {
      const consumed = (await store.get(POOL_KEY)) || 0;
      await store.set(POOL_KEY, Math.max(0, consumed - amount));
    });
  }

  /** How much of the pool budget is left (Infinity if no pool configured). */
  async function poolRemaining() {
    if (poolTotal == null) return Infinity;
    const consumed = (await store.get(POOL_KEY)) || 0;
    return poolTotal - consumed;
  }

  return { check, record, claim, release, poolRemaining };
}

module.exports = { createClaimGuard, MemoryStore };
