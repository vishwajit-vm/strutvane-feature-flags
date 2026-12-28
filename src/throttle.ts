/**
 * A log throttle: the same warning (by key) at most once per window, so a missing table or a broken
 * resolver can't flood the log with one line per request.
 *
 * @module
 */

/** The default window: one minute. */
export const THROTTLE_MS = 60_000

/**
 * Decides whether a keyed warning may be logged now.
 *
 * @example
 * const throttle = new LogThrottle(() => clock.now())
 * if (throttle.allow('read_failed')) logger.warn('feature-flags: a read failed')
 */
export class LogThrottle {
  readonly #now: () => number
  readonly #window: number
  readonly #last = new Map<string, number>()

  constructor(now: () => number, windowMs: number = THROTTLE_MS) {
    this.#now = now
    this.#window = windowMs
  }

  /**
   * `true` the first time `key` is seen, and again once the window has passed.
   *
   * @example
   * throttle.allow('stale:new-checkout')
   */
  allow(key: string): boolean {
    const now = this.#now()
    const last = this.#last.get(key)
    if (last !== undefined && now - last < this.#window) return false
    // Bounded: keys are flag names and fixed reasons, at most a few thousand.
    if (this.#last.size > 10_000) this.#last.clear()
    this.#last.set(key, now)
    return true
  }
}
