/**
 * `ScopedFeatures`: every flag's answer for one scope, resolved once and cached (RFC-0034 §4).
 *
 * A view loads **every override that can apply to its scope in at most two queries** (the global
 * table, and the tenant's part of the tenant table), asks the plan resolver once, and memoizes
 * each flag's answer. `Feature.forRequest(ctx)` keeps one view per request, so a page that checks
 * ten flags costs two queries, and the answers can't change half-way through the request.
 *
 * Resolution order (the first valid value wins): a **locked** global override (the platform's kill
 * switch) → user override → tenant override → plan override → global override → the flag's
 * `resolve()` → its rollout → its default. With tenancy on, user and tenant overrides (both kept in
 * the tenant table) apply only to flags declared `tenantOverridable: true`; for any other flag they
 * are ignored, so a tenant admin can never lift a plan gate or a lock.
 *
 * Failure scenarios, named (each logged by flag name and error name, at most once a minute):
 * - **The store fails during a read** (a lost connection, a timeout): every flag of the view gets
 *   its declared **default** only, never a resolver, a rollout or a guessed override, so a flag an
 *   operator killed with a global override can't come back for its rollout cohort.
 * - **A table is missing** (the migration hasn't run): flags resolve from code (resolver, rollout,
 *   default), as if no override existed.
 * - **A stored value no longer fits its flag:** ignored; resolution continues.
 * - **A flag's resolver throws, answers something else or takes longer than 250 ms:** skipped;
 *   resolution continues.
 * - **The plan resolver throws, hangs past 250 ms or answers an invalid plan:** no plan.
 *
 * @module
 */
import type { Logger } from '@strutvane/framework/contracts'
import { TIMED_OUT, withBudget } from './budget.ts'
import {
  accepts,
  type BooleanFlag,
  decodeValue,
  type Flag,
  type FlagValue,
  type FlagValueOf,
  type ResolvedScope,
  type VariantFlag,
} from './define.ts'
import { errorName, FeatureFlagsError } from './errors.ts'
import { PLAN_NAME } from './names.ts'
import type { FlagRegistry } from './registry.ts'
import { rolloutValue } from './rollout.ts'
import type { CheckedScope, OverrideScope } from './scope.ts'
import { type FeatureStore, MissingTableError, type OverrideRecord } from './store/types.ts'
import type { LogThrottle } from './throttle.ts'

/**
 * The app's plan resolver (bound to `FeaturePlanResolverToken`): the plan of a user or tenant, or
 * nothing.
 *
 * @example
 * const resolver: PlanResolver = async ({ tenant }) => (tenant === undefined ? undefined : 'pro')
 */
export type PlanResolver = (scope: {
  readonly user: string | undefined
  readonly tenant: string | undefined
}) => string | null | undefined | Promise<string | null | undefined>

/** The plan resolver's time budget. */
export const PLAN_TIMEOUT_MS = 250

/** The time budget of a flag's own `resolve()` (the same as the plan resolver's). */
export const RESOLVER_TIMEOUT_MS = 250

/** Where a flag's value came from. */
export type ValueSource = OverrideScope | 'resolver' | 'rollout' | 'default'

/**
 * A flag's value and why.
 *
 * @example
 * const why: Explained<boolean> = { value: true, source: 'tenant' }
 */
export interface Explained<V extends FlagValue = FlagValue> {
  readonly value: V
  readonly source: ValueSource
}

/** What a view needs from the service. */
export interface ViewDeps {
  readonly registry: FlagRegistry
  readonly store: FeatureStore
  readonly tenancy: boolean
  readonly plans: readonly string[] | null
  readonly logger: Logger
  readonly throttle: LogThrottle
  readonly planResolver: () => PlanResolver | undefined
}

/** The overrides of one flag that apply to the view, by scope. */
type Applicable = Partial<Record<OverrideScope, OverrideRecord>>

/**
 * What a view loaded: the applicable overrides, or why there are none. `code`: a table is missing
 * (resolve from code); `default`: the store failed (declared defaults only).
 */
interface Loaded {
  readonly overrides: ReadonlyMap<string, Applicable>
  readonly fallback: 'none' | 'code' | 'default'
}

/** Resolution order of overrides, most specific first (after a locked global override). */
const OVERRIDE_ORDER: readonly OverrideScope[] = ['user', 'tenant', 'plan', 'global']

/**
 * The registered definition for `flag` (a definition or a name).
 *
 * @throws FeatureFlagsError `feature_flags_unknown_flag` for an undeclared name, or a definition
 * that isn't the one registered under its name
 * @example
 * pick(registry, 'new-checkout') // newCheckout
 */
export function pick(registry: FlagRegistry, flag: Flag | string): Flag {
  const found =
    typeof flag === 'string' ? registry.get(flag) : registry.owns(flag) ? flag : undefined
  if (found === undefined)
    throw new FeatureFlagsError('feature_flags_unknown_flag', {
      message: `The feature flag ${JSON.stringify(typeof flag === 'string' ? flag.slice(0, 64) : flag.name)} is not declared (or not this definition).`,
    })
  return found
}

/**
 * Every flag's answer for one scope (see the module docs).
 *
 * @example
 * const view = features().for({ user: 42 })
 * if (await view.active(newCheckout)) { … }
 */
export class ScopedFeatures {
  readonly #deps: ViewDeps
  readonly #scope: CheckedScope
  #resolved: Promise<ResolvedScope> | undefined
  #overrides: Promise<Loaded> | undefined
  readonly #memo = new Map<string, Promise<Explained>>()

  constructor(deps: ViewDeps, scope: CheckedScope) {
    this.#deps = deps
    this.#scope = scope
  }

  /**
   * The scope this view answers for, with the plan resolved.
   *
   * @example
   * (await view.scope()).plan // 'pro'
   */
  scope(): Promise<ResolvedScope> {
    this.#resolved ??= this.#resolveScope()
    return this.#resolved
  }

  /**
   * A flag's value (typed from the definition).
   *
   * @example
   * await view.value(checkoutTheme) // 'control' | 'blue' | 'green'
   */
  value<F extends Flag>(flag: F): Promise<FlagValueOf<F>>
  value(flag: string): Promise<FlagValue>
  async value(flag: Flag | string): Promise<FlagValue> {
    return (await this.explain(flag)).value
  }

  /**
   * Is a boolean flag on?
   *
   * @throws FeatureFlagsError `feature_flags_unknown_flag` for a variant flag named by string
   * @example
   * await view.active(newCheckout)
   */
  async active(flag: BooleanFlag | string): Promise<boolean> {
    const definition = pick(this.#deps.registry, flag)
    if (definition.kind !== 'boolean')
      throw new FeatureFlagsError('feature_flags_unknown_flag', {
        message: `The feature flag ${definition.name} has variants: use is() or value().`,
      })
    return (await this.explain(definition)).value === true
  }

  /**
   * Is a variant flag on this variant?
   *
   * @example
   * await view.is(checkoutTheme, 'blue')
   */
  async is<F extends VariantFlag<string>>(flag: F, variant: FlagValueOf<F>): Promise<boolean> {
    return (await this.explain(flag)).value === variant
  }

  /**
   * A flag's value and where it came from (support: "why does this user see the new checkout?").
   *
   * @example
   * await view.explain(newCheckout) // { value: true, source: 'rollout' }
   */
  explain(flag: Flag | string): Promise<Explained> {
    let definition: Flag
    try {
      definition = pick(this.#deps.registry, flag)
    } catch (error) {
      // A promise either way: an unknown flag rejects, like every other failure here.
      return Promise.reject(error)
    }
    let answer = this.#memo.get(definition.name)
    if (answer === undefined) {
      answer = this.#explain(definition)
      this.#memo.set(definition.name, answer)
    }
    return answer
  }

  /**
   * Every declared flag's value, by name.
   *
   * @example
   * await view.all() // { 'new-checkout': true, 'checkout-theme': 'blue' }
   */
  all(): Promise<Record<string, FlagValue>> {
    return this.#values(this.#deps.registry.all())
  }

  /**
   * The values of the flags declared `client: true` only: what the browser may see.
   *
   * @example
   * await view.client() // { 'new-checkout': true }
   */
  client(): Promise<Record<string, FlagValue>> {
    return this.#values(this.#deps.registry.all().filter((flag) => flag.client))
  }

  async #values(flags: readonly Flag[]): Promise<Record<string, FlagValue>> {
    // In parallel: a slow resolver costs its 250 ms budget once per view, not once per flag.
    const answers = await Promise.all(flags.map((flag) => this.explain(flag)))
    const out: Record<string, FlagValue> = Object.create(null) as Record<string, FlagValue>
    flags.forEach((flag, index) => {
      const answer = answers[index]
      if (answer !== undefined) out[flag.name] = answer.value
    })
    return out
  }

  async #explain(flag: Flag): Promise<Explained> {
    const loaded = await this.#loadOverrides()
    if (loaded.fallback === 'default') return { value: flag.default, source: 'default' }
    const applicable = loaded.overrides.get(flag.name) ?? {}
    const lock = applicable.global
    if (lock?.locked === true) {
      const value = decodeValue(flag, lock.value)
      if (value !== undefined) return { value, source: 'global' }
    }
    // With tenancy on, tenant-table overrides count only for flags a tenant may override.
    const tenantRows = !this.#deps.tenancy || flag.tenantOverridable
    for (const scope of OVERRIDE_ORDER) {
      if ((scope === 'user' || scope === 'tenant') && !tenantRows) continue
      const record = applicable[scope]
      if (record === undefined) continue
      const value = decodeValue(flag, record.value)
      if (value !== undefined) return { value, source: scope }
      this.#warn(`stale:${flag.name}`, 'feature-flags: a stored override no longer fits its flag', {
        flag: flag.name,
        scope,
      })
    }
    const scope = await this.scope()
    const decided = await this.#resolver(flag, scope)
    if (decided !== undefined) return { value: decided, source: 'resolver' }
    const rolled = rolloutValue(flag, scope)
    if (rolled !== undefined) return { value: rolled, source: 'rollout' }
    return { value: flag.default, source: 'default' }
  }

  /** The flag's own resolver's answer within its budget, or `undefined` (skipped, logged). */
  async #resolver(flag: Flag, scope: ResolvedScope): Promise<FlagValue | undefined> {
    const resolve = flag.resolve
    if (resolve === undefined) return undefined
    try {
      const value: unknown = await withBudget(() => resolve(scope), RESOLVER_TIMEOUT_MS)
      if (value === undefined) return undefined
      if (value === TIMED_OUT) {
        this.#warn(`resolver:${flag.name}`, 'feature-flags: a flag resolver took too long', {
          flag: flag.name,
          budgetMs: RESOLVER_TIMEOUT_MS,
        })
        return undefined
      }
      if (accepts(flag, value)) return value
      this.#warn(
        `resolver:${flag.name}`,
        'feature-flags: a flag resolver answered a value the flag does not accept',
        { flag: flag.name },
      )
    } catch (error) {
      this.#warn(`resolver:${flag.name}`, 'feature-flags: a flag resolver failed', {
        flag: flag.name,
        error: errorName(error),
      })
    }
    return undefined
  }

  #loadOverrides(): Promise<Loaded> {
    this.#overrides ??= this.#load()
    return this.#overrides
  }

  async #load(): Promise<Loaded> {
    const { store, tenancy, registry } = this.#deps
    const flags = registry.names()
    const map = new Map<string, Applicable>()
    if (flags.length === 0) return { overrides: map, fallback: 'none' }
    const scope = await this.scope()
    const add = (records: readonly OverrideRecord[]): void => {
      for (const record of records) {
        const entry = map.get(record.flag) ?? {}
        entry[record.scope] = record
        map.set(record.flag, entry)
      }
    }
    // Each table on its own: a missing table holds no rows, so the other table's overrides (a
    // locked global kill switch among them) still apply. Any other failure gives the defaults.
    const reads: (() => Promise<OverrideRecord[]>)[] = [
      () =>
        store.load(
          { table: 'global' },
          { flags, plan: scope.plan, user: tenancy ? undefined : scope.user },
        ),
    ]
    const tenant = scope.tenant
    if (tenancy && tenant !== undefined)
      reads.push(() => store.load({ table: 'tenant', tenant }, { flags, user: scope.user }))
    let missing = 0
    for (const read of reads) {
      try {
        add(await read())
      } catch (error) {
        if (error instanceof MissingTableError) {
          missing += 1
          this.#warn(
            `load:table:${error.table}`,
            'feature-flags: a table is missing; flags resolve from code',
            {
              table: error.table,
            },
          )
          continue
        }
        // Overrides exist but can't be read: the declared default only, never a rollout or a
        // resolver that a (possibly locked) global override was holding back.
        this.#warn('load', 'feature-flags: overrides could not be read; flags use their defaults', {
          error: errorName(error),
        })
        return { overrides: new Map(), fallback: 'default' }
      }
    }
    return { overrides: map, fallback: missing === reads.length ? 'code' : 'none' }
  }

  async #resolveScope(): Promise<ResolvedScope> {
    const { user, tenant, plan } = this.#scope
    if (plan !== undefined) return { user, tenant, plan: plan ?? undefined }
    const resolver = this.#deps.planResolver()
    if (resolver === undefined) return { user, tenant, plan: undefined }
    return { user, tenant, plan: await this.#askPlan(resolver, { user, tenant }) }
  }

  async #askPlan(
    resolver: PlanResolver,
    scope: { readonly user: string | undefined; readonly tenant: string | undefined },
  ): Promise<string | undefined> {
    try {
      const answer: unknown = await withBudget(() => resolver(scope), PLAN_TIMEOUT_MS)
      if (answer === undefined || answer === null) return undefined
      if (answer === TIMED_OUT) {
        this.#warn('plan:timeout', 'feature-flags: the plan resolver took too long; no plan', {
          budgetMs: PLAN_TIMEOUT_MS,
        })
        return undefined
      }
      const plans = this.#deps.plans
      if (
        typeof answer === 'string' &&
        PLAN_NAME.test(answer) &&
        (plans === null || plans.includes(answer))
      )
        return answer
      this.#warn(
        'plan:invalid',
        'feature-flags: the plan resolver answered an invalid plan; no plan',
        {},
      )
      return undefined
    } catch (error) {
      this.#warn('plan:error', 'feature-flags: the plan resolver failed; no plan', {
        error: errorName(error),
      })
      return undefined
    }
  }

  #warn(key: string, message: string, fields: Readonly<Record<string, unknown>>): void {
    if (this.#deps.throttle.allow(key)) this.#deps.logger.warn(message, fields)
  }
}
