/**
 * The store contract: where overrides live. Two implementations keep exactly the same semantics
 * (the same contract suite runs against both): {@link DatabaseFeatureStore} (the two tables of
 * RFC-0034 §6) and {@link MemoryFeatureStore} (process memory, for tests).
 *
 * A store checks nothing about permissions and trusts its inputs: the service checks targets,
 * values and flag names before calling it. What a store guarantees:
 * - one override per `(place, flag, scope, scopeId)` (a set on an existing one updates it);
 * - tenant places are separate (a tenant never reads or changes another's overrides);
 * - `set` and `remove` are idempotent.
 *
 * @module
 */
import type { OverrideScope } from '../scope.ts'

/**
 * Which table: the global one, or one tenant's part of the tenant table.
 *
 * @example
 * const place: Place = { table: 'tenant', tenant: '0193…' }
 */
export type Place =
  | { readonly table: 'global' }
  | { readonly table: 'tenant'; readonly tenant: string }

/**
 * One stored override, as the store and the admin API show it. `value` is the stored encoding
 * (`true` / `false` or a variant name).
 *
 * @example
 * const record: OverrideRecord = { id: '0193…', flag: 'new-checkout', scope: 'user', scopeId: '42', value: 'true', locked: false, createdAt: null, updatedAt: null }
 */
export interface OverrideRecord {
  /**
   * A UUIDv7 from the framework's `IdGenerator` (RFC-0034 §6): it appears in URLs, and an
   * auto-increment id would leak how many overrides other tenants hold. Time-ordered, so "newest
   * first" is "highest id first".
   */
  readonly id: string
  readonly flag: string
  readonly scope: OverrideScope
  readonly scopeId: string
  readonly value: string
  /** A locked global override wins over every other source (the kill switch). Global rows only. */
  readonly locked: boolean
  /** ISO 8601, or `null` when the engine didn't keep one. */
  readonly createdAt: string | null
  readonly updatedAt: string | null
}

/**
 * The overrides that can apply to one scope view, loaded at once. `plan` and `user` are included
 * only when given; global (or, in the tenant table, tenant) overrides always are.
 *
 * @example
 * const keys: LoadKeys = { flags: ['new-checkout'], user: '42', plan: 'pro' }
 */
export interface LoadKeys {
  readonly flags: readonly string[]
  readonly user?: string | undefined
  readonly plan?: string | undefined
}

/**
 * A page request for the admin list: newest first (by id), after `cursor` (an id).
 *
 * @example
 * const query: ListQuery = { flag: 'new-checkout', limit: 50 }
 */
export interface OverrideListQuery {
  readonly flag?: string | undefined
  readonly scope?: OverrideScope | undefined
  readonly cursor?: string | undefined
  readonly limit: number
}

/**
 * One page of overrides; `next` is the cursor of the next page, or `undefined` on the last one.
 *
 * @example
 * const page: OverridePage = { data: [], next: undefined }
 */
export interface OverridePage {
  readonly data: readonly OverrideRecord[]
  readonly next: string | undefined
}

/**
 * What `set` did: the stored override, the value it replaced, and whether anything changed
 * (setting the value and lock an override already holds writes nothing; RFC-0034 §4.4).
 *
 * @example
 * const result: StoreSetResult = { record, previous: undefined, changed: true }
 */
export interface StoreSetResult {
  readonly record: OverrideRecord
  readonly previous: string | undefined
  readonly changed: boolean
}

/**
 * A table the store needs is not in the app's schema (its migration hasn't run). Reads then fall
 * back to code (resolver, rollout, default), unlike any other store failure, which gives the
 * declared default only (RFC-0034 §12).
 *
 * @example
 * if (error instanceof MissingTableError) logger.warn('run node strut migrate', { table: error.table })
 */
export class MissingTableError extends Error {
  override readonly name = 'MissingTableError'
  /** The missing table. */
  readonly table: string

  constructor(table: string) {
    super(`The table ${table} is not in the schema; run node strut migrate.`)
    this.table = table
  }
}

/**
 * Where overrides live (see the module docs).
 *
 * @example
 * await store.set({ table: 'global' }, 'new-checkout', 'global', '', 'true')
 */
export interface FeatureStore {
  /**
   * Every override in `place` that can apply to `keys`: in the global table global overrides, plus
   * the plan's and the user's when given; in a tenant's place its tenant override, plus the user's.
   */
  load(place: Place, keys: LoadKeys): Promise<OverrideRecord[]>
  /**
   * Set (insert or update) one override; returns it, the value it replaced and whether anything
   * changed. `locked` is stored on global-table rows only (tenant rows are never locked);
   * `undefined` keeps an existing row's lock (a new row is unlocked), so a write that doesn't name
   * the lock can never disarm a kill switch by accident.
   */
  set(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
    value: string,
    locked: boolean | undefined,
  ): Promise<StoreSetResult>
  /** Remove one override; returns the value it held, or `undefined` when there was none. */
  remove(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): Promise<string | undefined>
  /** One page of the overrides in `place`, newest first. */
  list(place: Place, query: OverrideListQuery): Promise<OverridePage>
  /** One override by id in `place`, or `undefined` (also for an id of another place). */
  find(place: Place, id: string): Promise<OverrideRecord | undefined>
  /** The newest `updatedAt` (ISO 8601) of each of `flags` that has an override in `place`. */
  latest(place: Place, flags: readonly string[]): Promise<ReadonlyMap<string, string>>
  /** Remove every override in `place` whose flag `stale` says yes; returns how many. */
  purge(place: Place, stale: (flag: string) => boolean): Promise<number>
}

/** The longest page an admin list may ask for. */
export const MAX_PAGE_SIZE = 100

/** The default page size. */
export const DEFAULT_PAGE_SIZE = 50

/**
 * The most rows one `load` reads: every declared flag can have at most three applicable overrides
 * in one place (global, plan, user / tenant, user), so this bound is never reached by valid data;
 * it caps memory if a table was filled by hand.
 */
export const MAX_LOAD_ROWS = 2_000
