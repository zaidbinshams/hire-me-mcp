const MAX_REMEMBERED = 10_000

/** Allows `limit` uses per key in each time window. Kept in memory, which is enough for a single server. */
export class RateLimiter {
  readonly #uses = new Map<string, { count: number; endsAt: number }>()
  readonly #limit: number
  readonly #windowMs: number
  readonly #now: () => number

  constructor(limit: number, windowMs: number, now: () => number = () => performance.now()) {
    this.#limit = limit
    this.#windowMs = windowMs
    this.#now = now
  }

  /** Counts one use. Returns 0 if it is allowed, or else how many seconds to wait. */
  hit(key: string): number {
    const now = this.#now()
    let use = this.#uses.get(key)
    if (!use || use.endsAt <= now) {
      if (this.#uses.size >= MAX_REMEMBERED) this.#forgetFinished(now)
      use = { count: 0, endsAt: now + this.#windowMs }
      this.#uses.set(key, use)
    }
    if (use.count >= this.#limit) return Math.ceil((use.endsAt - now) / 1000)
    use.count++
    return 0
  }

  #forgetFinished(now: number): void {
    for (const [key, { endsAt }] of this.#uses) if (endsAt <= now) this.#uses.delete(key)
  }
}
