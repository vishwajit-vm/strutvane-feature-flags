/**
 * `DatabaseFeatureStore`: overrides in the two tables of RFC-0034 §6, through the framework's ORM.
 *
 * - **Global place** → `feature_flag_overrides` (`global: true` in a tenancy app).
 * - **Tenant place** → `tenant_feature_flag_overrides` (`t.tenant()`): every statement runs inside
 *   `runWithTenant(<place tenant>)`, so the ORM pins the tenant column on reads and fills it on
 *   inserts, and PostgreSQL's RESTRICTIVE row-level security (ADR-0007) is the second lock.
 * - **Ids** are UUIDv7 strings from the framework's `IdGenerator`: time-ordered, so "newest first"
 *   is "highest id first", and they reveal nothing about how many overrides exist.
 *
 * **Exact comparison, in code.** Flag names, scopes and scope ids must compare byte for byte: the
 * users `Ab1` and `ab1` must never share an override. SQLite and PostgreSQL compare text exactly;
 * MySQL and MariaDB's default collations fold case and accents, and framework 0.5.8 can't give a
 * plain string column a binary collation (RFC-0034 §11). So every row the database returns is
 * matched again in code, exactly, and on a case-folding engine an override whose id differs from an
 * existing one only by case is refused (`feature_flags_unavailable`) rather than written over the
 * other one. (MySQL and MariaDB are not supported in 0.1 until the store contract has run there.)
 *
 * Failure scenarios, named:
 * - **Two writers set one override at once:** the unique `(…, flag, scope_type, scope_id)` index
 *   decides. The insert runs in its own savepoint (a nested transaction), so on PostgreSQL the
 *   duplicate doesn't abort the outer transaction; the loser re-reads the winner's row and updates
 *   it (last write wins, and a retry is safe).
 * - **The place is another tenant than the current context:** refused with
 *   `feature_flags_tenant_mismatch` before any statement (the service checks it too).
 * - **A table is missing** (the migration hasn't run): {@link MissingTableError} before any
 *   statement; reads then resolve from code, and the admin API answers `503`.
 *
 * @module
 */
import { currentTenant, max, runWithTenant } from '@strutvane/framework/database'
import { FeatureFlagsError, isUniqueViolation } from '../errors.ts'
import { GLOBAL_TABLE, TENANT_TABLE } from '../names.ts'
import { type OverrideRow, type RowModel, type RowQuery, rowModel } from '../orm.ts'
import type { OverrideScope } from '../scope.ts'
import {
  type FeatureStore,
  type LoadKeys,
  MAX_LOAD_ROWS,
  MissingTableError,
  type OverrideListQuery,
  type OverridePage,
  type OverrideRecord,
  type Place,
  type StoreSetResult,
} from './types.ts'

/** How many rows `purge` reads per batch. */
export const PURGE_BATCH = 500

/**
 * What the database store needs.
 *
 * @example
 * new DatabaseFeatureStore({ ids: app.make(IdGeneratorToken) })
 */
export interface DatabaseStoreOptions {
  /** Override ids: the framework's UUIDv7 generator (`IdGeneratorToken`). */
  readonly ids: () => string
  /** The model of a table (default: the real ORM `Model`; tests pass a case-folding engine). */
  readonly model?: (table: string) => RowModel
}

/**
 * The database store.
 *
 * @example
 * const store = new DatabaseFeatureStore({ ids: uuidv7 })
 * await store.set({ table: 'tenant', tenant }, 'new-checkout', 'tenant', '', 'true', false)
 */
export class DatabaseFeatureStore implements FeatureStore {
  readonly #ids: () => string
  readonly #model: (table: string) => RowModel

  constructor(options: DatabaseStoreOptions) {
    this.#ids = options.ids
    this.#model = options.model ?? rowModel
  }

  async load(place: Place, keys: LoadKeys): Promise<OverrideRecord[]> {
    if (keys.flags.length === 0) return []
    const own = place.table === 'global' ? 'global' : 'tenant'
    const plan = place.table === 'global' ? keys.plan : undefined
    const { user } = keys
    return this.#in(place, async (model) => {
      const rows = await model
        .query()
        .whereIn('flag', keys.flags)
        .where((group) => {
          group.where('scope_type', own)
          if (plan !== undefined)
            group.orWhere((q) => q.where('scope_type', 'plan').where('scope_id', plan))
          if (user !== undefined)
            group.orWhere((q) => q.where('scope_type', 'user').where('scope_id', user))
        })
        .limit(MAX_LOAD_ROWS)
        .get()
      const flags = new Set(keys.flags)
      // Matched again exactly: a case-folding collation may return `Ab1`'s row for `ab1`.
      return rows
        .map(recordOf)
        .filter(
          (record) =>
            flags.has(record.flag) &&
            (record.scope === own ||
              (record.scope === 'plan' && record.scopeId === plan) ||
              (record.scope === 'user' && record.scopeId === user)),
        )
    })
  }

  async set(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
    value: string,
    locked: boolean | undefined,
  ): Promise<StoreSetResult> {
    const global = place.table === 'global'
    return this.#in(place, (model) =>
      model.transaction(async () => {
        const existing = await match(model, flag, scope, scopeId)
        if (existing !== undefined) return update(existing, value, locked, global)
        const lock = global && locked === true
        try {
          // Its own savepoint: a duplicate must not abort an outer transaction (PostgreSQL).
          const created = await model.transaction(() =>
            model.forceCreate({
              id: this.#ids(),
              flag,
              scope_type: scope,
              scope_id: scopeId,
              value,
              ...(global ? { locked: lock } : {}),
            }),
          )
          return { record: recordOf(created), previous: undefined, changed: true }
        } catch (error) {
          if (!isUniqueViolation(error)) throw error
          const winner = await match(model, flag, scope, scopeId)
          if (winner === undefined)
            // The index matched a row this exact key doesn't: an id differing only by case on a
            // case-folding engine. Refused, never written over the other row.
            throw new FeatureFlagsError('feature_flags_unavailable', {
              message:
                'An override whose id differs only by letter case already exists; this database compares ids without case.',
            })
          return update(winner, value, locked, global)
        }
      }),
    )
  }

  async remove(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): Promise<string | undefined> {
    return this.#in(place, async (model) => {
      const existing = await match(model, flag, scope, scopeId)
      if (existing === undefined) return undefined
      await existing.delete()
      return String(existing['value'])
    })
  }

  async list(place: Place, query: OverrideListQuery): Promise<OverridePage> {
    return this.#in(place, async (model) => {
      let builder: RowQuery = model.query()
      if (query.flag !== undefined) builder = builder.where('flag', query.flag)
      if (query.scope !== undefined) builder = builder.where('scope_type', query.scope)
      if (query.cursor !== undefined) builder = builder.where('id', '<', query.cursor)
      const rows = await builder
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .get()
      const data = rows.slice(0, query.limit).map(recordOf)
      const last = data.at(-1)
      return { data, next: rows.length > query.limit && last !== undefined ? last.id : undefined }
    })
  }

  async find(place: Place, id: string): Promise<OverrideRecord | undefined> {
    return this.#in(place, async (model) => {
      const row = await model.query().where('id', id).first()
      const record = row === undefined ? undefined : recordOf(row)
      return record?.id === id ? record : undefined
    })
  }

  async latest(place: Place, flags: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const out = new Map<string, string>()
    if (flags.length === 0) return out
    return this.#in(place, async (model) => {
      // One grouped statement for the whole page (at most 100 flags).
      const rows = await model
        .query()
        .whereIn('flag', flags)
        .aggregate(
          { by: { flag: 'flag' }, values: { latest: max('updated_at') } },
          { maxGroups: flags.length },
        )
      const wanted = new Set(flags)
      for (const row of rows) {
        const name = String(row['flag'])
        const at = isoOf(row['latest'])
        if (wanted.has(name) && at !== null) out.set(name, at)
      }
      return out
    })
  }

  async purge(place: Place, stale: (flag: string) => boolean): Promise<number> {
    return this.#in(place, async (model) => {
      let removed = 0
      let after: string | undefined
      // Row by row in batches of PURGE_BATCH: the ORM has no bulk delete (RFC-0034 §11 gap 5).
      for (;;) {
        let builder = model.query()
        if (after !== undefined) builder = builder.where('id', '>', after)
        const rows = await builder.orderBy('id', 'asc').limit(PURGE_BATCH).get()
        for (const row of rows)
          if (stale(String(row['flag']))) {
            await row.delete()
            removed += 1
          }
        const last = rows.at(-1)
        if (rows.length < PURGE_BATCH || last === undefined) return removed
        after = String(last['id'])
      }
    })
  }

  /**
   * Run `work` on the place's model, inside the place's tenant for the tenant table; refused when
   * the table is missing or the place is another tenant than the current context.
   */
  #in<T>(place: Place, work: (model: RowModel) => Promise<T>): Promise<T> {
    const table = place.table === 'global' ? GLOBAL_TABLE : TENANT_TABLE
    const model = this.#model(table)
    try {
      if (!hasTable(model)) return Promise.reject(new MissingTableError(table))
    } catch (error) {
      return Promise.reject(error)
    }
    if (place.table === 'global') return work(model)
    const active = currentTenant()
    if (active !== undefined && active.toLowerCase() !== place.tenant.toLowerCase())
      return Promise.reject(new FeatureFlagsError('feature_flags_tenant_mismatch'))
    return active !== undefined ? work(model) : runWithTenant(place.tenant, () => work(model))
  }
}

/**
 * Is the model's table in the app's schema snapshot (its migration has run)? Only the ORM's
 * `unknown_table` answer for a registered snapshot means "missing": anything else (no snapshot
 * registered yet, any other error) is rethrown, so the view treats it as a store failure and
 * answers defaults instead of skipping overrides that do exist.
 */
function hasTable(model: RowModel): boolean {
  try {
    model.info()
    return true
  } catch (error) {
    const code = (error as { readonly code?: unknown } | null)?.code
    const message = error instanceof Error ? error.message : ''
    if (code === 'unknown_table' && !message.includes('No schema is registered')) return false
    throw error
  }
}

/** The row of exactly this key (compared in code too: see the module docs). */
async function match(
  model: RowModel,
  flag: string,
  scope: OverrideScope,
  scopeId: string,
): Promise<OverrideRow | undefined> {
  const rows = await model
    .query()
    .where('flag', flag)
    .where('scope_type', scope)
    .where('scope_id', scopeId)
    .limit(2)
    .get()
  return rows.find(
    (row) =>
      String(row['flag']) === flag &&
      String(row['scope_type']) === scope &&
      String(row['scope_id']) === scopeId,
  )
}

/** Update a row; `locked` undefined keeps its lock (tenant rows are never locked). */
async function update(
  row: OverrideRow,
  value: string,
  requested: boolean | undefined,
  global: boolean,
): Promise<StoreSetResult> {
  const before = recordOf(row)
  const locked = global && (requested ?? before.locked)
  if (before.value === value && before.locked === locked)
    return { record: before, previous: before.value, changed: false }
  Object.assign(row, global ? { value, locked } : { value })
  await row.save()
  return { record: recordOf(row), previous: before.value, changed: true }
}

/** A row as an {@link OverrideRecord} (ids as strings, times as ISO 8601). */
function recordOf(row: OverrideRow): OverrideRecord {
  const locked = row['locked']
  return Object.freeze({
    id: String(row['id']),
    flag: String(row['flag']),
    scope: String(row['scope_type']) as OverrideScope,
    scopeId: String(row['scope_id']),
    value: String(row['value']),
    // SQLite and MySQL hand booleans back as 1 / 0.
    locked: locked === true || locked === 1 || locked === '1',
    createdAt: isoOf(row['created_at']),
    updatedAt: isoOf(row['updated_at']),
  })
}

function isoOf(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  return null
}
