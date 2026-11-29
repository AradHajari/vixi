/** Per-key token bucket. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private ratePerSec: number, private burst: number) {}
  /** Returns 0 when allowed, otherwise ms until a token is available. `cost` tokens are taken at once (a byte budget). */
  take(key: string, now = Date.now(), cost = 1): number {
    if (this.ratePerSec <= 0) return 0;
    let b = this.buckets.get(key);
    if (!b) { b = { tokens: this.burst, at: now }; this.buckets.set(key, b); }
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 1000) * this.ratePerSec);
    b.at = now;
    if (b.tokens >= cost) { b.tokens -= cost; return 0; }
    return Math.ceil(((cost - b.tokens) / this.ratePerSec) * 1000);
  }
  /** True when `key` has no token left right now (nothing is taken). */
  empty(key: string, now = Date.now()): boolean {
    if (this.ratePerSec <= 0) return false;
    const b = this.buckets.get(key);
    return !!b && b.tokens + ((now - b.at) / 1000) * this.ratePerSec < 1;
  }
  /** Drop buckets that are full again (idle keys). */
  sweep(now = Date.now()) {
    for (const [k, b] of this.buckets) if (b.tokens + ((now - b.at) / 1000) * this.ratePerSec >= this.burst) this.buckets.delete(k);
  }
}
