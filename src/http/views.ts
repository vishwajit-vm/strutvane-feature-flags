/**
 * What the admin API shows of a flag and of an override.
 *
 * A flag's view carries its declaration only (the code is the source of truth): name, kind,
 * variants, default, whether the browser may read it, its description and its rollout. **Never**
 * the resolver function or the rollout's salt: a salt lets anyone compute which ids fall inside a
 * rollout.
 *
 * @module
 */
import { decodeValue, type Flag, type FlagValue } from '../define.ts'
import type { FlagRegistry } from '../registry.ts'
import type { OverrideScope } from '../scope.ts'
import type { OverrideRecord } from '../store/types.ts'

/**
 * A flag as the admin API shows it.
 *
 * @example
 * const view: FlagView = { name: 'new-checkout', kind: 'boolean', variants: [], default: false, client: true, description: null, rollout: null, resolver: false, updatedAt: null }
 */
export interface FlagView {
  readonly name: string
  readonly kind: 'boolean' | 'variant'
  readonly variants: readonly string[]
  readonly default: FlagValue
  readonly client: boolean
  readonly description: string | null
  /** `percent` for boolean flags, `weights` (percent per variant) for variant flags. */
  readonly rollout: {
    readonly by: 'user' | 'tenant'
    readonly percent?: number
    readonly weights?: Readonly<Record<string, number>>
  } | null
  /** Does the flag decide in code too (a `resolve` function)? */
  readonly resolver: boolean
  /** Always `null`: flags are declared in code (the screen contract needs a time column). */
  readonly updatedAt: null
}

/**
 * The admin view of a flag.
 *
 * @example
 * flagView(newCheckout).rollout // { by: 'user', percent: 20 }
 */
export function flagView(flag: Flag): FlagView {
  const rollout = flag.rollout
  let shown: FlagView['rollout'] = null
  if (rollout !== undefined) {
    if (flag.kind === 'boolean') shown = { by: rollout.by, percent: rollout.percentBp / 100 }
    else {
      const weights: Record<string, number> = {}
      for (const [variant, bp] of Object.entries(rollout.weightsBp)) weights[variant] = bp / 100
      shown = { by: rollout.by, weights }
    }
  }
  return {
    name: flag.name,
    kind: flag.kind,
    variants: [...flag.variants],
    default: flag.default,
    client: flag.client,
    description: flag.description ?? null,
    rollout: shown,
    resolver: flag.resolve !== undefined,
    updatedAt: null,
  }
}

/**
 * An override as the admin API shows it. `stale` is `true` when its flag is no longer declared or
 * its value no longer fits (it is then ignored; `node strut features:purge` removes it), and
 * `value` is the stored text in that case.
 *
 * @example
 * const view: OverrideView = { id: 1, flag: 'new-checkout', scope: 'user', scopeId: '42', value: true, stale: false, createdAt: null, updatedAt: null }
 */
export interface OverrideView {
  readonly id: number
  readonly flag: string
  readonly scope: OverrideScope
  /** `null` for global and tenant overrides (they have no id). */
  readonly scopeId: string | null
  readonly value: FlagValue
  readonly stale: boolean
  readonly createdAt: string | null
  readonly updatedAt: string | null
}

/**
 * The admin view of an override.
 *
 * @example
 * overrideView(record, registry)
 */
export function overrideView(record: OverrideRecord, registry: FlagRegistry): OverrideView {
  const flag = registry.get(record.flag)
  const value = flag === undefined ? undefined : decodeValue(flag, record.value)
  return {
    id: record.id,
    flag: record.flag,
    scope: record.scope,
    scopeId: record.scopeId === '' ? null : record.scopeId,
    value: value ?? record.value,
    stale: value === undefined,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}
