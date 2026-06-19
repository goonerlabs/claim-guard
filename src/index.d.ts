export interface ClaimStore {
  get(key: string): Promise<unknown> | unknown;
  set(key: string, value: unknown): Promise<void> | void;
}

export declare class MemoryStore implements ClaimStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export interface ClaimGuardOptions {
  /** Minimum gap between consecutive claims, in ms. */
  cooldownMs?: number;
  /** Rolling window length, in ms (used with maxPerWindow). */
  windowMs?: number;
  /** Max claims allowed within `windowMs`. */
  maxPerWindow?: number;
  /** Global pool budget; claims are denied once `total` would be exceeded. */
  pool?: { total: number };
  /** Pluggable async store (default: in-memory). */
  store?: ClaimStore;
  /** Injectable clock (default: Date.now). */
  now?: () => number;
}

export type Decision =
  | { allowed: true }
  | { allowed: false; reason: 'cooldown'; retryAfterMs: number }
  | { allowed: false; reason: 'window_cap'; retryAfterMs: number }
  | { allowed: false; reason: 'pool_exhausted'; remaining: number };

export interface ClaimGuard {
  check(identity: string, opts?: { amount?: number }): Promise<Decision>;
  record(identity: string, opts?: { amount?: number }): Promise<{ t: number; amount: number }>;
  claim(identity: string, opts?: { amount?: number }): Promise<Decision>;
  /** Refund pool budget reserved by a claim whose payout failed. No-op without a pool. */
  release(identity: string, opts?: { amount?: number }): Promise<void>;
  poolRemaining(): Promise<number>;
}

export declare function createClaimGuard(options?: ClaimGuardOptions): ClaimGuard;
