/**
 * `defineFlag`: a feature flag declared in code, with a typed value.
 *
 * A flag is either a **boolean** flag or a **variant** flag (one of 2–20 fixed names). Its type
 * follows the declaration, so `Feature.value(checkoutTheme)` is `'control' | 'blue' | 'green'`, and a
 * default outside the variants does not compile. Every definition is also checked when it is
 * created (a JavaScript caller, or a value computed at run time, gets the same guarantees) and is
 * deep-frozen: what the provider registers can't change afterwards.
 *
 * @module
 */
import { FeatureFlagsError } from './errors.ts'
import { FLAG_NAME, MAX_FLAG_NAME, VARIANT_NAME } from './names.ts'
import { deepFreeze, isPlainObject } from './objects.ts'

/** A flag's value: a boolean, or a variant name. */
export type FlagValue = boolean | string

/** Who a rollout counts: users or tenants. */
export type RolloutBy = 'user' | 'tenant'

/**
 * The scope a flag's `resolve` function sees: ids only, already checked, and the plan the app's
 * plan resolver gave (or the scope named).
 *
 * @example
 * const scope: ResolvedScope = { user: '42', tenant: undefined, plan: 'pro' }
 */
export interface ResolvedScope {
  readonly user: string | undefined
  readonly tenant: string | undefined
  readonly plan: string | undefined
}

/**
 * A flag's own resolver: answer a value to decide, or `undefined` to let the rollout and the default
 * decide. A throw, or a value the flag doesn't accept, is skipped (and logged).
 *
 * @example
 * const resolve: FlagResolver<boolean> = ({ plan }) => (plan === 'enterprise' ? true : undefined)
 */
export type FlagResolver<V extends FlagValue> = (
  scope: ResolvedScope,
) => V | undefined | Promise<V | undefined>

/**
 * A rollout as stored on a flag, in basis points (1/100 of a percent), so bucket comparisons are
 * integer comparisons.
 *
 * @example
 * const rollout: FlagRollout = { by: 'user', salt: 'new-checkout', percentBp: 2000, weightsBp: {} }
 */
export interface FlagRollout {
  readonly by: RolloutBy
  /** The hashing salt (default: the flag name). */
  readonly salt: string
  /** Boolean flags: the share of keys that get `true`, 0–10,000. */
  readonly percentBp: number
  /** Variant flags: each variant's share, in the declared variant order. */
  readonly weightsBp: Readonly<Record<string, number>>
}

/** What every flag has. */
interface FlagBase<V extends FlagValue> {
  readonly name: string
  readonly default: V
  readonly description: string | undefined
  /** May the browser read it (`GET /api/_features`)? */
  readonly client: boolean
  /**
   * May a tenant change it for itself (tenant and per-tenant user overrides)? `false` by default:
   * with tenancy on, tenant-table overrides of any other flag are refused and ignored, so a tenant
   * admin can never lift a plan gate or a platform kill switch (RFC-0034 §4).
   */
  readonly tenantOverridable: boolean
  readonly rollout: FlagRollout | undefined
  readonly resolve: FlagResolver<V> | undefined
}

/**
 * A boolean flag.
 *
 * @example
 * const flag: BooleanFlag = defineFlag('new-checkout', { default: false })
 */
export interface BooleanFlag extends FlagBase<boolean> {
  readonly kind: 'boolean'
  readonly variants: readonly []
}

/**
 * A variant flag: one of a fixed list of names.
 *
 * @example
 * const flag: VariantFlag<'a' | 'b'> = defineFlag('theme', { variants: ['a', 'b'], default: 'a' })
 */
export interface VariantFlag<V extends string> extends FlagBase<V> {
  readonly kind: 'variant'
  readonly variants: readonly V[]
}

/** Any flag. */
export type Flag = BooleanFlag | VariantFlag<string>

/**
 * The value type of a flag.
 *
 * @example
 * type Theme = FlagValueOf<typeof checkoutTheme> // 'control' | 'blue' | 'green'
 */
export type FlagValueOf<F> = F extends BooleanFlag
  ? boolean
  : F extends VariantFlag<infer V>
    ? V
    : never

/**
 * The options of a boolean flag.
 *
 * @example
 * const options: BooleanFlagOptions = { default: false, rollout: { by: 'user', percent: 20 } }
 */
export interface BooleanFlagOptions {
  readonly default: boolean
  readonly variants?: never
  /** Plain text, at most 200 characters. */
  readonly description?: string
  readonly client?: boolean
  /** May a tenant override it for itself and its users? Default `false`. */
  readonly tenantOverridable?: boolean
  readonly rollout?: {
    readonly by: RolloutBy
    /** 0–100, at most two decimals. */
    readonly percent: number
    readonly salt?: string
  }
  readonly resolve?: FlagResolver<boolean>
}

/**
 * The options of a variant flag.
 *
 * @example
 * const options: VariantFlagOptions<readonly ['a', 'b']> = { variants: ['a', 'b'], default: 'a' }
 */
export interface VariantFlagOptions<V extends readonly string[]> {
  readonly variants: V
  readonly default: NoInfer<V[number]>
  readonly description?: string
  readonly client?: boolean
  /** May a tenant override it for itself and its users? Default `false`. */
  readonly tenantOverridable?: boolean
  readonly rollout?: {
    readonly by: RolloutBy
    /** Each variant's share, 0–100 with at most two decimals; together at most 100. */
    readonly weights: Readonly<Partial<Record<NoInfer<V[number]>, number>>>
    readonly salt?: string
  }
  readonly resolve?: FlagResolver<NoInfer<V[number]>>
}

/** The most variants one flag may have. */
export const MAX_VARIANTS = 20

/** The longest description. */
export const MAX_DESCRIPTION = 200

const SALT: RegExp = /^[A-Za-z0-9_.:-]{1,64}$/
const BOOLEAN_KEYS = [
  'default',
  'description',
  'client',
  'tenantOverridable',
  'rollout',
  'resolve',
] as const
const VARIANT_KEYS = ['variants', ...BOOLEAN_KEYS] as const

/**
 * Declare a feature flag. Throws `feature_flags_invalid_definition` (naming the flag and the
 * setting) for a wrong name, default, variant list or rollout.
 *
 * @example
 * export const newCheckout = defineFlag('new-checkout', {
 *   default: false,
 *   client: true,
 *   rollout: { by: 'user', percent: 20 },
 * })
 * export const theme = defineFlag('checkout-theme', { variants: ['control', 'blue'], default: 'control' })
 */
export function defineFlag<const V extends readonly [string, string, ...string[]]>(
  name: string,
  options: VariantFlagOptions<V>,
): VariantFlag<V[number]>
export function defineFlag(name: string, options: BooleanFlagOptions): BooleanFlag
export function defineFlag(name: string, options: unknown): Flag {
  if (typeof name !== 'string' || name.length > MAX_FLAG_NAME || !FLAG_NAME.test(name))
    throw definition(
      '(name)',
      'a lowercase name of words joined by -, _ or . (at most 64 characters)',
      typeof name === 'string' ? name : undefined,
    )
  if (!isPlainObject(options)) throw definition(name, 'options as an object')
  const variant = Object.hasOwn(options, 'variants')
  const allowed: readonly string[] = variant ? VARIANT_KEYS : BOOLEAN_KEYS
  for (const key of Object.keys(options))
    if (!allowed.includes(key))
      throw definition(name, `only these options: ${allowed.join(', ')} (not ${key.slice(0, 32)})`)
  const description = descriptionOf(name, options['description'])
  const client = options['client'] ?? false
  if (typeof client !== 'boolean') throw definition(name, 'client as true or false')
  const tenantOverridable = options['tenantOverridable'] ?? false
  if (typeof tenantOverridable !== 'boolean')
    throw definition(name, 'tenantOverridable as true or false')
  const resolve = options['resolve']
  if (resolve !== undefined && typeof resolve !== 'function')
    throw definition(name, 'resolve as a function')
  if (!variant) {
    const fallback = options['default']
    if (typeof fallback !== 'boolean') throw definition(name, 'a default of true or false')
    return deepFreeze({
      name,
      kind: 'boolean',
      variants: [],
      default: fallback,
      description,
      client,
      tenantOverridable,
      rollout: booleanRollout(name, options['rollout']),
      resolve: resolve as FlagResolver<boolean> | undefined,
    } satisfies BooleanFlag)
  }
  const variants = variantsOf(name, options['variants'])
  const fallback = options['default']
  if (typeof fallback !== 'string' || !variants.includes(fallback))
    throw definition(name, 'a default that is one of its variants')
  return deepFreeze({
    name,
    kind: 'variant',
    variants,
    default: fallback,
    description,
    client,
    tenantOverridable,
    rollout: variantRollout(name, variants, options['rollout']),
    resolve: resolve as FlagResolver<string> | undefined,
  } satisfies VariantFlag<string>)
}

/**
 * Does `value` fit `flag` (a boolean for a boolean flag, one of its variants otherwise)?
 *
 * @example
 * accepts(theme, 'blue') // true
 */
export function accepts(flag: Flag, value: unknown): value is FlagValue {
  return flag.kind === 'boolean'
    ? typeof value === 'boolean'
    : typeof value === 'string' && flag.variants.includes(value)
}

/**
 * A value as the stores keep it: `true` / `false`, or the variant name.
 *
 * @example
 * encodeValue(true) // 'true'
 */
export function encodeValue(value: FlagValue): string {
  return typeof value === 'boolean' ? String(value) : value
}

/**
 * A stored value back as the flag's value, or `undefined` when it no longer fits the flag (a variant
 * was removed, the flag changed kind).
 *
 * @example
 * decodeValue(newCheckout, 'true') // true
 */
export function decodeValue(flag: Flag, stored: unknown): FlagValue | undefined {
  if (typeof stored !== 'string') return undefined
  if (flag.kind === 'boolean')
    return stored === 'true' ? true : stored === 'false' ? false : undefined
  return flag.variants.includes(stored) ? stored : undefined
}

function descriptionOf(name: string, raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_DESCRIPTION ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
    /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(raw)
  )
    throw definition(name, `a description of plain text (at most ${MAX_DESCRIPTION} characters)`)
  return raw
}

function variantsOf(name: string, raw: unknown): readonly string[] {
  if (
    !Array.isArray(raw) ||
    raw.length < 2 ||
    raw.length > MAX_VARIANTS ||
    !raw.every((item) => typeof item === 'string' && VARIANT_NAME.test(item)) ||
    new Set(raw).size !== raw.length
  )
    throw definition(
      name,
      `2 to ${MAX_VARIANTS} different variants, each a lowercase name (letters, digits, _ and -, at most 32)`,
    )
  return [...(raw as string[])]
}

function booleanRollout(name: string, raw: unknown): FlagRollout | undefined {
  if (raw === undefined) return undefined
  const { by, salt, rest } = rolloutBase(name, raw, ['by', 'percent', 'salt'])
  return { by, salt, percentBp: share(name, 'rollout.percent', rest['percent']), weightsBp: {} }
}

function variantRollout(
  name: string,
  variants: readonly string[],
  raw: unknown,
): FlagRollout | undefined {
  if (raw === undefined) return undefined
  const { by, salt, rest } = rolloutBase(name, raw, ['by', 'weights', 'salt'])
  const weights = rest['weights']
  if (!isPlainObject(weights)) throw definition(name, 'rollout.weights as { variant: percent }')
  const weightsBp: Record<string, number> = Object.create(null) as Record<string, number>
  let total = 0
  // Kept in the declared variant order: the bucket walk depends on it, not on the object's order.
  for (const key of Object.keys(weights))
    if (!variants.includes(key))
      throw definition(
        name,
        `rollout.weights naming its own variants only (not ${key.slice(0, 32)})`,
      )
  for (const variant of variants) {
    if (!Object.hasOwn(weights, variant)) continue
    const bp = share(name, `rollout.weights.${variant}`, weights[variant])
    weightsBp[variant] = bp
    total += bp
  }
  if (total > 10_000) throw definition(name, 'rollout.weights adding up to at most 100')
  return { by, salt, percentBp: 0, weightsBp }
}

function rolloutBase(
  name: string,
  raw: unknown,
  keys: readonly string[],
): { by: RolloutBy; salt: string; rest: Readonly<Record<string, unknown>> } {
  if (!isPlainObject(raw)) throw definition(name, 'rollout as an object')
  for (const key of Object.keys(raw))
    if (!keys.includes(key))
      throw definition(name, `rollout with only ${keys.join(', ')} (not ${key.slice(0, 32)})`)
  const by = raw['by']
  if (by !== 'user' && by !== 'tenant') throw definition(name, "rollout.by as 'user' or 'tenant'")
  const salt = raw['salt'] ?? name
  if (typeof salt !== 'string' || !SALT.test(salt))
    throw definition(name, 'rollout.salt of 1 to 64 letters, digits, _ . : or -')
  return { by, salt, rest: raw }
}

/** A share in percent (0–100, at most two decimals) as basis points. */
function share(name: string, setting: string, raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100)
    throw definition(name, `${setting} from 0 to 100`)
  const bp = Math.round(raw * 100)
  if (Math.abs(raw * 100 - bp) > 1e-6)
    throw definition(name, `${setting} with at most two decimals`)
  return bp
}

function definition(name: string, expected: string, shown?: string): FeatureFlagsError {
  const label = shown === undefined ? name : `"${shown.slice(0, MAX_FLAG_NAME)}"`
  return new FeatureFlagsError('feature_flags_invalid_definition', {
    message: `Feature flag ${label}: needs ${expected}.`,
  })
}
