/**
 * `MemoryFeatureStore`: overrides in process memory, for tests and `APP_ENV=testing`.
 *
 * Same semantics as the database store (one override per key, tenants kept apart, idempotent
 * writes, UUIDv7 ids, exact comparison of names and ids), so app tests that use it exercise the
 * same resolution. It forgets everything when the process ends, which is why the provider allows
 * it only in testing, local and development.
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
  type StoreSetResult,
} from './types.ts'

/**
 * What the memory store needs.
 *
 * @example
 * new MemoryFeatureStore({ now: Date.now, ids: uuidv7 })
 */
export interface MemoryStoreOptions {
  /** The clock (epoch ms) used for `createdAt` / `updatedAt`. */
  readonly now: () => number
  /** Override ids: the framework's UUIDv7 generator (`IdGeneratorToken`). */
  readonly ids: () => string
}

/**
 * The in-memory store.
 *
 * @example
 * const store = new MemoryFeatureStore({ now: Date.now, ids: uuidv7 })
 * await store.set({ table: 'global' }, 'new-checkout', 'global', '', 'true', false)
 */
export class MemoryFeatureStore implements FeatureStore {
  readonly #places = new Map<string, Map<string, OverrideRecord>>()
  readonly #options: MemoryStoreOptions

  constructor(options: MemoryStoreOptions) {
    this.#options = options
  }

  async load(place: Place, keys: LoadKeys): Promise<OverrideRecord[]> {
    const flags = new Set(keys.flags)
    const out: OverrideRecord[] = []
    for (const row of this.#rows(place).values()) {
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
    locked: boolean | undefined,
  ): Promise<StoreSetResult> {
    const rows = this.#rows(place)
    const at = new Date(this.#options.now()).toISOString()
    const existing = this.#match(rows, flag, scope, scopeId)
    const lock = place.table === 'global' && (locked ?? existing?.locked ?? false)
    if (existing !== undefined) {
      if (existing.value === value && existing.locked === lock)
        return { record: existing, previous: existing.value, changed: false }
      const record: OverrideRecord = Object.freeze({
        ...existing,
        value,
        locked: lock,
        updatedAt: at,
      })
      rows.set(existing.id, record)
      return { record, previous: existing.value, changed: true }
    }
    const record: OverrideRecord = Object.freeze({
      id: this.#options.ids(),
      flag,
      scope,
      scopeId,
      value,
      locked: lock,
      createdAt: at,
      updatedAt: at,
    })
    rows.set(record.id, record)
    return { record, previous: undefined, changed: true }
  }

  async remove(
    place: Place,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): Promise<string | undefined> {
    const rows = this.#rows(place)
    const existing = this.#match(rows, flag, scope, scopeId)
    if (existing === undefined) return undefined
    rows.delete(existing.id)
    return existing.value
  }

  async list(place: Place, query: OverrideListQuery): Promise<OverridePage> {
    const { cursor } = query
    const rows = [...this.#rows(place).values()]
      .filter(
        (row) =>
          (query.flag === undefined || row.flag === query.flag) &&
          (query.scope === undefined || row.scope === query.scope) &&
          (cursor === undefined || row.id < cursor),
      )
      .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    const data = rows.slice(0, query.limit)
    const last = data.at(-1)
    return { data, next: rows.length > query.limit && last !== undefined ? last.id : undefined }
  }

  async find(place: Place, id: string): Promise<OverrideRecord | undefined> {
    return this.#rows(place).get(id)
  }

  async latest(place: Place, flags: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const wanted = new Set(flags)
    const out = new Map<string, string>()
    for (const row of this.#rows(place).values()) {
      if (!wanted.has(row.flag) || row.updatedAt === null) continue
      const seen = out.get(row.flag)
      if (seen === undefined || row.updatedAt > seen) out.set(row.flag, row.updatedAt)
    }
    return out
  }

  async purge(place: Place, stale: (flag: string) => boolean): Promise<number> {
    const rows = this.#rows(place)
    let removed = 0
    for (const [id, row] of rows)
      if (stale(row.flag)) {
        rows.delete(id)
        removed += 1
      }
    return removed
  }

  #rows(place: Place): Map<string, OverrideRecord> {
    // Tenant ids compare case-insensitively (UUIDs), like the database's tenant column does for
    // the ids the framework hands out.
    const key = place.table === 'global' ? 'global' : `tenant:${place.tenant.toLowerCase()}`
    let rows = this.#places.get(key)
    if (rows === undefined) {
      rows = new Map()
      this.#places.set(key, rows)
    }
    return rows
  }

  #match(
    rows: ReadonlyMap<string, OverrideRecord>,
    flag: string,
    scope: OverrideScope,
    scopeId: string,
  ): OverrideRecord | undefined {
    for (const row of rows.values())
      if (row.flag === flag && row.scope === scope && row.scopeId === scopeId) return row
    return undefined
  }
}
