/**
 * `MemoryFeatureStore`: overrides in process memory, for tests and `APP_ENV=testing`.
 *
 * Same semantics as the database store (one override per key, tenants kept apart, idempotent
 * writes), so app tests that use it exercise the same resolution. It forgets everything when the
 * process ends, which is why the provider refuses it in production.
 *
 * @module
 */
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

interface Bucket {
  next: number
  readonly rows: Map<number, OverrideRecord>
}

/**
 * The in-memory store.
 *
 * @example
 * const store = new MemoryFeatureStore()
 * await store.set({ table: 'global' }, 'new-checkout', 'global', '', 'true')
 */
export class MemoryFeatureStore implements FeatureStore {
  readonly #places = new Map<string, Bucket>()
  readonly #now: () => number

  /** @param now the clock (epoch ms) used for `createdAt` / `updatedAt` */
  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  async load(place: Place, keys: LoadKeys): Promise<OverrideRecord[]> {
    const flags = new Set(keys.flags)
    const out: OverrideRecord[] = []
    for (const row of this.#bucket(place).rows.values()) {
      if (!flags.has(row.flag)) continue
      const applies =
        row.scope === 'global' ||
        row.scope === 'tenant' ||
        (row.scope === 'plan' && keys.plan !== undefined && row.scopeId === keys.plan) ||
        (row.scope === 'user' && keys.user !== undefined && row.scopeId === keys.user)
      if (applies) out.push(row)
      if (out.length >= MAX_LOAD_ROWS) break
    }
    return out
  }

  async set(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
    value: string,
  ): Promise<{ readonly record: OverrideRecord; readonly previous: string | undefined }> {
    const bucket = this.#bucket(place)
    const at = new Date(this.#now()).toISOString()
    const existing = this.#match(bucket, flag, scope, scopeId)
    if (existing !== undefined) {
      const record: OverrideRecord = Object.freeze({ ...existing, value, updatedAt: at })
      bucket.rows.set(existing.id, record)
      return { record, previous: existing.value }
    }
    bucket.next += 1
    const record: OverrideRecord = Object.freeze({
      id: bucket.next,
      flag,
      scope,
      scopeId,
      value,
      createdAt: at,
      updatedAt: at,
    })
    bucket.rows.set(record.id, record)
    return { record, previous: undefined }
  }

  async remove(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): Promise<string | undefined> {
    const bucket = this.#bucket(place)
    const existing = this.#match(bucket, flag, scope, scopeId)
    if (existing === undefined) return undefined
    bucket.rows.delete(existing.id)
    return existing.value
  }

  async list(place: Place, query: OverrideListQuery): Promise<OverridePage> {
    const rows = [...this.#bucket(place).rows.values()]
      .filter(
        (row) =>
          (query.flag === undefined || row.flag === query.flag) &&
          (query.scope === undefined || row.scope === query.scope) &&
          (query.cursor === undefined || row.id < query.cursor),
      )
      .sort((a, b) => b.id - a.id)
    const data = rows.slice(0, query.limit)
    const last = data.at(-1)
    return { data, next: rows.length > query.limit && last !== undefined ? last.id : undefined }
  }

  async find(place: Place, id: number): Promise<OverrideRecord | undefined> {
    return this.#bucket(place).rows.get(id)
  }

  async purge(place: Place, stale: (flag: string) => boolean): Promise<number> {
    const bucket = this.#bucket(place)
    let removed = 0
    for (const [id, row] of bucket.rows)
      if (stale(row.flag)) {
        bucket.rows.delete(id)
        removed += 1
      }
    return removed
  }

  #bucket(place: Place): Bucket {
    // Tenant ids compare case-insensitively (UUIDs), like the database's tenant column does for
    // the ids the framework hands out.
    const key = place.table === 'global' ? 'global' : `tenant:${place.tenant.toLowerCase()}`
    let bucket = this.#places.get(key)
    if (bucket === undefined) {
      bucket = { next: 0, rows: new Map() }
      this.#places.set(key, bucket)
    }
    return bucket
  }

  #match(
    bucket: Bucket,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): OverrideRecord | undefined {
    for (const row of bucket.rows.values())
      if (row.flag === flag && row.scope === scope && row.scopeId === scopeId) return row
    return undefined
  }
}
