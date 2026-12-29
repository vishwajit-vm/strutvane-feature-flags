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
 * const view: FlagView = { name: 'new-checkout', kind: 'boolean', variants: [], default: false, client: true, tenantOverridable: false, description: null, rollout: null, resolver: false, updatedAt: '2026-12-28T10:00:00.000Z' }
 */
export interface FlagView {
  readonly name: string
  readonly kind: 'boolean' | 'variant'
  readonly variants: readonly string[]
  readonly default: FlagValue
  readonly client: boolean
  /** May a tenant override it for itself and its users? */
  readonly tenantOverridable: boolean
  readonly description: string | null
  /** `percent` for boolean flags, `weights` (percent per variant) for variant flags. */
  readonly rollout: {
    readonly by: 'user' | 'tenant'
    readonly percent?: number
    readonly weights?: Readonly<Record<string, number>>
  } | null
  /** Does the flag decide in code too (a `resolve` function)? */
  readonly resolver: boolean
  /**
   * The newest change of one of its overrides in the caller's context, else the time the app
   * booted (ISO 8601): RFC-0016's `table-timeline` screen needs a time on every row.
   */
  readonly updatedAt: string
}

/**
 * The admin view of a flag.
 *
 * @example
 * flagView(newCheckout, '2026-12-28T10:00:00.000Z').rollout // { by: 'user', percent: 20 }
 */
export function flagView(flag: Flag, updatedAt: string): FlagView {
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
    tenantOverridable: flag.tenantOverridable,
    description: flag.description ?? null,
    rollout: shown,
    resolver: flag.resolve !== undefined,
    updatedAt,
  }
}

/**
 * An override as the admin API shows it. `stale` is `true` when resolution ignores it: its flag is
 * no longer declared, its value no longer fits (`value` is then the stored text), or it is a tenant
 * or per-tenant user override of a flag not declared `tenantOverridable` (tenancy on).
 * `node strut features:purge` removes overrides of undeclared flags.
 *
 * @example
 * const view: OverrideView = { id: '0193…', flag: 'new-checkout', scope: 'user', scopeId: '42', value: true, locked: false, stale: false, createdAt: null, updatedAt: null }
 */
export interface OverrideView {
  readonly id: string
  readonly flag: string
  readonly scope: OverrideScope
  /** `null` for global and tenant overrides (they have no id). */
  readonly scopeId: string | null
  readonly value: FlagValue
  /** A locked global override (the kill switch). */
  readonly locked: boolean
  readonly stale: boolean
  readonly createdAt: string | null
  readonly updatedAt: string | null
}

/**
 * The admin view of an override.
 *
 * @example
 * overrideView(record, registry, { tenantTable: false })
 */
export function overrideView(
  record: OverrideRecord,
  registry: FlagRegistry,
  where: {
    /** Did it come from the tenant table of a tenancy app? */
    readonly tenantTable: boolean
    /**
     * The scopes resolution reads in this place: a row of another scope (a global-table `user`
     * row written before tenancy was turned on) is ignored, so it is shown stale.
     */
    readonly scopes?: readonly string[]
  },
): OverrideView {
  const flag = registry.get(record.flag)
  const value = flag === undefined ? undefined : decodeValue(flag, record.value)
  const ignored =
    (where.tenantTable && flag !== undefined && !flag.tenantOverridable) ||
    (where.scopes !== undefined && !where.scopes.includes(record.scope))
  return {
    id: record.id,
    flag: record.flag,
    scope: record.scope,
    scopeId: record.scopeId === '' ? null : record.scopeId,
    value: value ?? record.value,
    locked: record.locked,
    stale: value === undefined || ignored,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}
