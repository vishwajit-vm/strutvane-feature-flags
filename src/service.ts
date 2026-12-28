/**
 * `FeatureFlags`: the service behind `Feature` and `features()`, bound to `FeatureFlagsToken`.
 *
 * App code is trusted like the ORM (and like Laravel Pennant): the service checks input (flag
 * names, values, scopes, targets) but **not permissions**. The HTTP API checks permissions and the
 * request's context before calling it.
 *
 * Failure scenarios, named:
 * - **An undeclared flag:** `feature_flags_unknown_flag` (a typo must surface in tests).
 * - **A value the flag doesn't accept, or an invalid target:** `feature_flags_validation_failed`.
 * - **A target in another tenant than the current context:** `feature_flags_tenant_mismatch`.
 * - **The store fails on a write:** the error propagates (the HTTP API answers `503` and logs the
 *   error name); nothing is emitted.
 * - **An event listener fails:** logged; the write stands.
 *
 * @module
 */
import type { ActorStamp, Logger, ValidationIssue } from '@strutvane/framework/contracts'
import type { EventBus } from '@strutvane/framework/core'
import {
  accepts,
  type BooleanFlag,
  decodeValue,
  encodeValue,
  type Flag,
  type FlagValue,
  type FlagValueOf,
  type VariantFlag,
} from './define.ts'
import { invalid, issue } from './errors.ts'
import { emit, FEATURE_EVENTS } from './events.ts'
import type { FlagRegistry } from './registry.ts'
import {
  checkScope,
  checkTarget,
  type FeatureScope,
  type OverrideTarget,
  type ScopeRules,
  type StoredTarget,
  userId,
} from './scope.ts'
import type {
  FeatureStore,
  OverrideListQuery,
  OverridePage,
  OverrideRecord,
  Place,
} from './store/types.ts'
import { LogThrottle } from './throttle.ts'
import { type Explained, type PlanResolver, pick, ScopedFeatures, type ViewDeps } from './view.ts'

/**
 * What the service needs.
 *
 * @example
 * new FeatureFlags({ registry, store, tenancy: false, plans: null, logger, now: Date.now })
 */
export interface FeatureFlagsOptions {
  readonly registry: FlagRegistry
  readonly store: FeatureStore
  readonly tenancy: boolean
  readonly plans: readonly string[] | null
  readonly logger: Logger
  readonly now: () => number
  /** The app's plan resolver, looked up per view (so one bound late is used). */
  readonly planResolver?: () => PlanResolver | undefined
  /** The event bus, looked up per change. */
  readonly events?: () => EventBus<Record<string, unknown>> | undefined
}

/**
 * Options of a write.
 *
 * @example
 * const options: WriteOptions = { actor: { id: '7', type: 'user' } }
 */
export interface WriteOptions {
  /** Who made the change (stamped on the event). */
  readonly actor?: ActorStamp
}

/**
 * What `set` stored.
 *
 * @example
 * const result: SetResult = { record, previous: undefined }
 */
export interface SetResult {
  readonly record: OverrideRecord
  /** The value it replaced (as the flag's value), `undefined` when there was no override. */
  readonly previous: FlagValue | undefined
}

/**
 * Options of `purge`.
 *
 * @example
 * const options: PurgeOptions = { flags: ['old-banner'], tenant: '0193…' }
 */
export interface PurgeOptions {
  /** Purge these flags (declared or not). Default: every flag that is no longer declared. */
  readonly flags?: readonly string[]
  /** Also purge this tenant's overrides (tenancy only). Default: the current tenant, if any. */
  readonly tenant?: string
}

/**
 * What `purge` removed.
 *
 * @example
 * const result: PurgeResult = { removed: 3, tenantPurged: false }
 */
export interface PurgeResult {
  readonly removed: number
  /** Whether a tenant's overrides were purged too (tenancy on, with a tenant). */
  readonly tenantPurged: boolean
}

/**
 * The feature flags service (see the module docs).
 *
 * @example
 * const flags = app.make(FeatureFlagsToken)
 * if (await flags.active(newCheckout, { user: user.id })) { … }
 */
export class FeatureFlags {
  readonly #options: FeatureFlagsOptions
  readonly #deps: ViewDeps
  readonly #requests = new WeakMap<object, ScopedFeatures>()

  constructor(options: FeatureFlagsOptions) {
    this.#options = options
    this.#deps = {
      registry: options.registry,
      store: options.store,
      tenancy: options.tenancy,
      plans: options.plans,
      logger: options.logger,
      throttle: new LogThrottle(options.now),
      planResolver: options.planResolver ?? (() => undefined),
    }
  }

  /** The declared flags. */
  get registry(): FlagRegistry {
    return this.#options.registry
  }

  /** Does the app use tenancy (tenant and per-tenant user overrides)? */
  get tenancy(): boolean {
    return this.#options.tenancy
  }

  /** The scope rules (tenancy, allowed plans). */
  get rules(): ScopeRules {
    return { tenancy: this.#options.tenancy, plans: this.#options.plans }
  }

  /**
   * A view of every flag for one scope, cached for as long as you keep it.
   *
   * @throws FeatureFlagsError `feature_flags_validation_failed`, `feature_flags_tenant_mismatch`
   * @example
   * const view = flags.for({ user: 42, tenant })
   */
  for(scope?: FeatureScope): ScopedFeatures {
    return new ScopedFeatures(this.#deps, checkScope(scope, this.rules))
  }

  /**
   * The view for one request (kept for the request's lifetime): the signed-in user, the request's
   * tenant, the plan resolver's plan.
   *
   * @example
   * const view = flags.forRequest(ctx)
   */
  forRequest(ctx: { readonly user: { readonly id: string | number } | null }): ScopedFeatures {
    let view = this.#requests.get(ctx)
    if (view === undefined) {
      view = this.for(this.#requestScope(ctx.user))
      this.#requests.set(ctx, view)
    }
    return view
  }

  /**
   * The signed-in user as a scope. An id the identity layer issues in a shape user overrides can't
   * hold answers as "no user" (logged at most once a minute) rather than failing every request of
   * that user: their flags then resolve without user overrides or a user rollout.
   */
  #requestScope(user: { readonly id: string | number } | null): FeatureScope {
    if (user === null) return {}
    const issues: ValidationIssue[] = []
    const id = userId(user.id, ['user'], issues)
    if (id !== undefined) return { user: id }
    if (this.#deps.throttle.allow('request:user-id'))
      this.#options.logger.warn(
        'feature-flags: a signed-in user id has a shape user overrides cannot hold; answering without a user',
        {},
      )
    return {}
  }

  /**
   * A flag's value for a scope.
   *
   * @example
   * await flags.value(checkoutTheme, { tenant })
   */
  value<F extends Flag>(flag: F, scope?: FeatureScope): Promise<FlagValueOf<F>>
  value(flag: string, scope?: FeatureScope): Promise<FlagValue>
  async value(flag: Flag | string, scope?: FeatureScope): Promise<FlagValue> {
    return this.for(scope)
      .explain(flag)
      .then((answer) => answer.value)
  }

  /**
   * Is a boolean flag on for a scope?
   *
   * @example
   * await flags.active(newCheckout, { user: 42 })
   */
  async active(flag: BooleanFlag | string, scope?: FeatureScope): Promise<boolean> {
    return this.for(scope).active(flag)
  }

  /**
   * Is a variant flag on this variant for a scope?
   *
   * @example
   * await flags.is(checkoutTheme, 'blue', { tenant })
   */
  async is<F extends VariantFlag<string>>(
    flag: F,
    variant: FlagValueOf<F>,
    scope?: FeatureScope,
  ): Promise<boolean> {
    return this.for(scope).is(flag, variant)
  }

  /**
   * A flag's value and where it came from.
   *
   * @example
   * await flags.explain(newCheckout, { user: 42 }) // { value: true, source: 'rollout' }
   */
  async explain(flag: Flag | string, scope?: FeatureScope): Promise<Explained> {
    return this.for(scope).explain(flag)
  }

  /**
   * Set an override (trusted code: no permission check). Emits `feature_flag.changed`.
   *
   * @throws FeatureFlagsError `feature_flags_unknown_flag`, `feature_flags_validation_failed`,
   * `feature_flags_tenant_required`, `feature_flags_tenant_mismatch`
   * @example
   * await flags.set(checkoutTheme, { scope: 'tenant' }, 'blue')
   */
  set<F extends Flag>(
    flag: F,
    target: OverrideTarget,
    value: FlagValueOf<F>,
    options?: WriteOptions,
  ): Promise<SetResult>
  set(
    flag: string,
    target: OverrideTarget,
    value: FlagValue,
    options?: WriteOptions,
  ): Promise<SetResult>
  async set(
    flag: Flag | string,
    target: OverrideTarget,
    value: FlagValue,
    options: WriteOptions = {},
  ): Promise<SetResult> {
    const definition = pick(this.registry, flag)
    if (!accepts(definition, value)) throw invalid([issue(['value'], 'invalid_value')])
    const stored = checkTarget(target, this.rules)
    const { record, previous } = await this.#options.store.set(
      placeOf(stored),
      definition.name,
      stored.scope,
      stored.id,
      encodeValue(value),
    )
    const before = previous === undefined ? undefined : decodeValue(definition, previous)
    await emit(
      this.#options.events?.(),
      this.#options.logger,
      FEATURE_EVENTS.changed,
      {
        flag: definition.name,
        scope: stored.scope,
        scopeId: stored.id,
        value,
        previous: before ?? null,
      },
      { tenantId: stored.tenant, actor: options.actor },
    )
    return { record, previous: before }
  }

  /**
   * Remove an override (idempotent). Emits `feature_flag.cleared` when there was one.
   *
   * @returns whether an override was removed
   * @example
   * await flags.forget(newCheckout, { scope: 'user', user: 42 })
   */
  async forget(
    flag: Flag | string,
    target: OverrideTarget,
    options: WriteOptions = {},
  ): Promise<boolean> {
    const definition = pick(this.registry, flag)
    const stored = checkTarget(target, this.rules)
    const previous = await this.#options.store.remove(
      placeOf(stored),
      definition.name,
      stored.scope,
      stored.id,
    )
    if (previous === undefined) return false
    await emit(
      this.#options.events?.(),
      this.#options.logger,
      FEATURE_EVENTS.cleared,
      {
        flag: definition.name,
        scope: stored.scope,
        scopeId: stored.id,
        previous: decodeValue(definition, previous) ?? null,
      },
      { tenantId: stored.tenant, actor: options.actor },
    )
    return true
  }

  /**
   * Turn a boolean flag on for a target (an override).
   *
   * @example
   * await flags.activate(newCheckout, { scope: 'tenant' })
   */
  activate(
    flag: BooleanFlag | string,
    target: OverrideTarget,
    options?: WriteOptions,
  ): Promise<SetResult> {
    return this.set(flag as string, target, true, options)
  }

  /**
   * Turn a boolean flag off for a target (an override).
   *
   * @example
   * await flags.deactivate(newCheckout, { scope: 'global' })
   */
  deactivate(
    flag: BooleanFlag | string,
    target: OverrideTarget,
    options?: WriteOptions,
  ): Promise<SetResult> {
    return this.set(flag as string, target, false, options)
  }

  /**
   * One page of the overrides in a place, newest first (the admin API's list).
   *
   * @example
   * await flags.overrides({ table: 'global' }, { limit: 50 })
   */
  overrides(place: Place, query: OverrideListQuery): Promise<OverridePage> {
    return this.#options.store.list(place, query)
  }

  /**
   * One override by id in a place.
   *
   * @example
   * await flags.override({ table: 'global' }, 3)
   */
  override(place: Place, id: number): Promise<OverrideRecord | undefined> {
    return this.#options.store.find(place, id)
  }

  /**
   * Remove overrides of flags that are no longer declared (or of the given flags) from the global
   * table and, with tenancy, from one tenant's overrides. Emits `feature_flags.purged`.
   *
   * @example
   * await flags.purge() // every undeclared flag
   * await flags.purge({ flags: ['old-banner'], tenant })
   */
  async purge(options: PurgeOptions = {}): Promise<PurgeResult> {
    const given = options.flags === undefined ? undefined : new Set(options.flags)
    const stale = (name: string): boolean =>
      given === undefined ? this.registry.get(name) === undefined : given.has(name)
    const purged = new Set<string>()
    const tracked = (name: string): boolean => {
      const yes = stale(name)
      if (yes) purged.add(name)
      return yes
    }
    let removed = await this.#options.store.purge({ table: 'global' }, tracked)
    let tenantPurged = false
    if (this.tenancy) {
      const tenant = checkScope(
        options.tenant === undefined ? {} : { tenant: options.tenant },
        this.rules,
      ).tenant
      if (tenant !== undefined) {
        removed += await this.#options.store.purge({ table: 'tenant', tenant }, tracked)
        tenantPurged = true
      }
    }
    if (removed > 0)
      await emit(this.#options.events?.(), this.#options.logger, FEATURE_EVENTS.purged, {
        flags: [...purged].sort(),
        removed,
      })
    return { removed, tenantPurged }
  }
}

/** The store place of a checked target. */
function placeOf(target: StoredTarget): Place {
  return target.table === 'tenant' && target.tenant !== undefined
    ? { table: 'tenant', tenant: target.tenant }
    : { table: 'global' }
}
