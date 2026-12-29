/**
 * Deterministic percentage rollouts (RFC-0034 §5).
 *
 * ```text
 * bucket = uint32( SHA-256( salt ‖ 0x00 ‖ by ‖ 0x00 ‖ key )[0..4] ) mod 10000
 * ```
 *
 * **Why SHA-256 and not a fast hash or `Math.random`:** the answer must be the same on every
 * process, machine and Node version, for the life of the flag, so a user never flips between two
 * experiences. SHA-256 is in every Node build, has no seed, and spreads ids evenly. Its cost (a
 * microsecond) is paid once per flag and scope view.
 *
 * **Monotonic:** a key with bucket `b` is in a rollout of `p` basis points when `b < p`, so raising
 * `p` only adds keys. **Independent per flag:** the salt defaults to the flag name.
 *
 * Rollouts are not access control: anyone who knows a flag's salt and their own id can compute
 * their bucket.
 *
 * @module
 */
import { createHash } from 'node:crypto'
import type { Flag, FlagRollout, FlagValue, ResolvedScope } from './define.ts'

/** The number of buckets: one per basis point. */
export const BUCKETS = 10_000

/**
 * The bucket (0–9,999) of `key` for a rollout counted `by` users or tenants, under `salt`.
 *
 * @example
 * bucketOf('new-checkout', 'user', '42') // always the same number
 */
export function bucketOf(salt: string, by: string, key: string): number {
  const digest = createHash('sha256').update(`${salt}\u0000${by}\u0000${key}`, 'utf8').digest()
  return digest.readUInt32BE(0) % BUCKETS
}

/**
 * The value a flag's rollout gives `scope`, or `undefined` when the rollout doesn't decide (no
 * rollout, or no key for it: the default then applies). A boolean rollout decides for every key
 * (`true` inside the share, `false` outside); a variant rollout gives the default outside every share.
 *
 * @example
 * rolloutValue(newCheckout, { user: '42', tenant: undefined, plan: undefined }) // true or false
 */
export function rolloutValue(flag: Flag, scope: ResolvedScope): FlagValue | undefined {
  const rollout: FlagRollout | undefined = flag.rollout
  if (rollout === undefined) return undefined
  // Tenant ids are UUIDs, which compare case-insensitively: one bucket per tenant, however spelled.
  const key = rollout.by === 'user' ? scope.user : scope.tenant?.toLowerCase()
  if (key === undefined) return undefined
  const bucket = bucketOf(rollout.salt, rollout.by, key)
  if (flag.kind === 'boolean') return bucket < rollout.percentBp
  let upper = 0
  for (const variant of flag.variants) {
    upper += rollout.weightsBp[variant] ?? 0
    if (bucket < upper) return variant
  }
  return undefined
}
