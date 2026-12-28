/**
 * `DatabaseFeatureStore`: overrides in the two tables of RFC-0034 §6, through the framework's ORM.
 *
 * - **Global place** → `feature_flag_overrides` (`global: true` in a tenancy app).
 * - **Tenant place** → `tenant_feature_flag_overrides` (`t.tenant()`): every statement runs inside
 *   `runWithTenant(<place tenant>)`, so the ORM pins the tenant column on reads and fills it on
 *   inserts, and PostgreSQL's RESTRICTIVE row-level security (ADR-0007) is the second lock.
 *
 * Failure scenarios, named:
 * - **Two writers set one override at once:** the unique `(…, flag, scope_type, scope_id)` index
 *   decides. The insert runs in its own savepoint (a nested transaction), so on PostgreSQL the
 *   duplicate doesn't abort the outer transaction; the loser re-reads the winner's row and updates
 *   it (last write wins, and a retry is safe).
 * - **The place is another tenant than the current context:** refused with
 *   `feature_flags_tenant_mismatch` before any statement (the service checks it too).
 * - **A table is missing** (the migration hasn't run): the ORM throws; the service turns that into
 *   `feature_flags_unavailable` and logs the error name.
 *
 * @module
 */
import { currentTenant, runWithTenant } from '@strutvane/framework/database'
import { FeatureFlagsError, isUniqueViolation } from '../errors.ts'
import { GLOBAL_TABLE, TENANT_TABLE } from '../names.ts'
import { type OverrideRow, type RowModel, type RowQuery, rowModel } from '../orm.ts'
import type { OverrideScope } from '../scope.ts'
import {
  type FeatureStore,
  type LoadKeys,
  MAX_LOAD_ROWS,
  type OverrideListQuery,
  type OverridePage,
  type OverrideRecord,
  type Place,
} from './types.ts'

/** How many rows `purge` reads per batch. */
export const PURGE_BATCH = 500

/**
 * The database store.
 *
 * @example
 * const store = new DatabaseFeatureStore()
 * await store.set({ table: 'tenant', tenant }, 'new-checkout', 'tenant', '', 'true')
 */
export class DatabaseFeatureStore implements FeatureStore {
  async load(place: Place, keys: LoadKeys): Promise<OverrideRecord[]> {
    if (keys.flags.length === 0) return []
    return this.#in(place, async (model) => {
      const rows = await model
        .query()
        .whereIn('flag', keys.flags)
        .where((group) => {
          group.where('scope_type', place.table === 'global' ? 'global' : 'tenant')
          if (keys.plan !== undefined && place.table === 'global') {
            const plan = keys.plan
            group.orWhere((q) => q.where('scope_type', 'plan').where('scope_id', plan))
          }
          if (keys.user !== undefined) {
            const user = keys.user
            group.orWhere((q) => q.where('scope_type', 'user').where('scope_id', user))
          }
        })
        .limit(MAX_LOAD_ROWS)
        .get()
      return rows.map(recordOf)
    })
  }

  async set(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
    value: string,
  ): Promise<{ readonly record: OverrideRecord; readonly previous: string | undefined }> {
    return this.#in(place, (model) =>
      model.transaction(async () => {
        const existing = await match(model, flag, scope, scopeId)
        if (existing !== undefined) return update(existing, value)
        try {
          // Its own savepoint: a duplicate must not abort an outer transaction (PostgreSQL).
          const created = await model.transaction(() =>
            model.forceCreate({ flag, scope_type: scope, scope_id: scopeId, value }),
          )
          return { record: recordOf(created), previous: undefined }
        } catch (error) {
          if (!isUniqueViolation(error)) throw error
          const winner = await match(model, flag, scope, scopeId)
          if (winner === undefined) throw error
          return update(winner, value)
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

  async find(place: Place, id: number): Promise<OverrideRecord | undefined> {
    return this.#in(place, async (model) => {
      const row = await model.query().where('id', id).first()
      return row === undefined ? undefined : recordOf(row)
    })
  }

  async purge(place: Place, stale: (flag: string) => boolean): Promise<number> {
    return this.#in(place, async (model) => {
      let removed = 0
      let after = 0
      // Row by row in batches of PURGE_BATCH: the ORM has no bulk delete (RFC-0034 §11 gap 5).
      for (;;) {
        const rows = await model
          .query()
          .where('id', '>', after)
          .orderBy('id', 'asc')
          .limit(PURGE_BATCH)
          .get()
        for (const row of rows)
          if (stale(String(row['flag']))) {
            await row.delete()
            removed += 1
          }
        const last = rows.at(-1)
        if (rows.length < PURGE_BATCH || last === undefined) return removed
        after = Number(last['id'])
      }
    })
  }

  /** Run `work` on the place's model, inside the place's tenant for the tenant table. */
  #in<T>(place: Place, work: (model: RowModel) => Promise<T>): Promise<T> {
    if (place.table === 'global') return work(rowModel(GLOBAL_TABLE))
    const active = currentTenant()
    if (active !== undefined && active.toLowerCase() !== place.tenant.toLowerCase())
      return Promise.reject(new FeatureFlagsError('feature_flags_tenant_mismatch'))
    const model = rowModel(TENANT_TABLE)
    return active !== undefined ? work(model) : runWithTenant(place.tenant, () => work(model))
  }
}

function match(
  model: RowModel,
  flag: string,
  scope: OverrideScope,
  scopeId: string,
): Promise<OverrideRow | undefined> {
  return model
    .query()
    .where('flag', flag)
    .where('scope_type', scope)
    .where('scope_id', scopeId)
    .first()
}

async function update(
  row: OverrideRow,
  value: string,
): Promise<{ readonly record: OverrideRecord; readonly previous: string | undefined }> {
  const previous = String(row['value'])
  Object.assign(row, { value })
  await row.save()
  return { record: recordOf(row), previous }
}

/** A row as an {@link OverrideRecord} (ids as numbers, times as ISO 8601). */
function recordOf(row: OverrideRow): OverrideRecord {
  return Object.freeze({
    id: Number(row['id']),
    flag: String(row['flag']),
    scope: String(row['scope_type']) as OverrideScope,
    scopeId: String(row['scope_id']),
    value: String(row['value']),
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
