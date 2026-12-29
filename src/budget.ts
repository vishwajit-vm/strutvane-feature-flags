/**
 * Time budgets for code the package calls but doesn't own: the app's plan resolver, a flag's own
 * `resolve()` (250 ms each, RFC-0034 §4) and the permission provider (2 s, §7.2).
 *
 * **Why one helper:** each of these must fail closed in the same way. A call that throws, hangs
 * or answers late gives way to a safe answer, and the timer never keeps the process alive. One
 * implementation means one place to get that right.
 *
 * @module
 */

/** The answer of a call that ran out of time (a symbol, so no real answer can be mistaken for it). */
export const TIMED_OUT: unique symbol = Symbol('timed out')

/**
 * Run `work` with a time budget: its answer, or {@link TIMED_OUT} when it takes longer than `ms`.
 * A synchronous throw becomes a rejection, like an asynchronous one. The timer is cleared when the
 * call settles and never keeps the process alive.
 *
 * @example
 * const plan = await withBudget(() => resolver(scope), 250)
 * if (plan === TIMED_OUT) logger.warn('the plan resolver took too long')
 */
export async function withBudget<T>(
  work: () => T | Promise<T>,
  ms: number,
): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
