/**
 * Exact comparison on a case-folding engine (RFC-0034 §6, §13): MySQL and MariaDB's default
 * collations compare `Ab1` and `ab1` as equal, and framework 0.5.8 can't give a plain string
 * column a binary collation. The database store therefore matches every row again in code. This
 * suite runs the store against a small in-memory engine that folds case exactly like those
 * collations do (in WHERE, IN and the unique index), so the guarantee is tested without a MySQL
 * server. The store contract on a real MySQL server is a follow-up (README: MySQL unsupported in
 * 0.1).
 */
import { uuidv7 } from '@strutvane/framework/core'
import { describe, expect, it } from 'vitest'
import type { OverrideRow, RowModel, RowQuery } from '../src/orm.ts'
import { DatabaseFeatureStore } from '../src/store/database.ts'
import { MissingTableError } from '../src/store/types.ts'

type Data = Record<string, unknown>
type Predicate = (row: Data) => boolean

const fold = (value: unknown): unknown => (typeof value === 'string' ? value.toLowerCase() : value)
const same = (a: unknown, b: unknown): boolean => fold(a) === fold(b)
const UNIQUE = ['flag', 'scope_type', 'scope_id'] as const

/** A table in a case-insensitive engine: WHERE, IN and the unique index fold case. */
class FoldingTable {
  readonly rows: Data[] = []

  model(): RowModel {
    const table = this
    return {
      table: 'feature_flag_overrides',
      query: () => new FoldingQuery(table),
      async forceCreate(input) {
        const data: Data = {
          locked: false,
          ...input,
          created_at: new Date(),
          updated_at: new Date(),
        }
        if (table.rows.some((row) => UNIQUE.every((key) => same(row[key], data[key]))))
          throw Object.assign(new Error('duplicate'), { name: 'UniqueViolationError' })
        table.rows.push(data)
        return table.row(data)
      },
      transaction: (work) => work(),
      info: () => ({ columns: new Map() }),
    }
  }

  row(data: Data): OverrideRow {
    const table = this
    return new Proxy(data, {
      get(target, key) {
        if (key === 'save') return async () => undefined
        if (key === 'delete')
          return async () => {
            table.rows.splice(table.rows.indexOf(target), 1)
          }
        return target[key as string]
      },
    }) as unknown as OverrideRow
  }
}

class FoldingQuery implements RowQuery {
  readonly #table: FoldingTable
  readonly #filters: Predicate[] = []
  #limit = Number.POSITIVE_INFINITY

  constructor(table: FoldingTable) {
    this.#table = table
  }

  where(...args: unknown[]): RowQuery {
    this.#filters.push(predicate(args))
    return this
  }

  orWhere(group: (query: RowQuery) => void): RowQuery {
    const last = this.#filters.pop() ?? (() => false)
    const inner = new FoldingQuery(this.#table)
    group(inner)
    this.#filters.push((row) => last(row) || inner.matches(row))
    return this
  }

  whereIn(column: string, values: readonly unknown[]): RowQuery {
    this.#filters.push((row) => values.some((value) => same(row[column], value)))
    return this
  }

  whereNotIn(column: string, values: readonly unknown[]): RowQuery {
    this.#filters.push((row) => !values.some((value) => same(row[column], value)))
    return this
  }

  orderBy(): RowQuery {
    return this
  }

  limit(count: number): RowQuery {
    this.#limit = count
    return this
  }

  matches(row: Data): boolean {
    return this.#filters.every((filter) => filter(row))
  }

  async get(): Promise<OverrideRow[]> {
    return this.#table.rows
      .filter((row) => this.matches(row))
      .slice(0, this.#limit)
      .map((row) => this.#table.row(row))
  }

  async first(): Promise<OverrideRow | undefined> {
    return (await this.get())[0]
  }

  async aggregate(): Promise<readonly Readonly<Record<string, unknown>>[]> {
    return []
  }
}

function predicate(args: readonly unknown[]): Predicate {
  const [first, second, third] = args
  if (typeof first === 'function') {
    return (row) => {
      const inner = new FoldingQuery(new FoldingTable())
      ;(first as (query: RowQuery) => void)(inner)
      return inner.matches(row)
    }
  }
  const column = String(first)
  if (args.length === 3) {
    const op = String(second)
    return (row) =>
      op === '<'
        ? String(row[column]) < String(third)
        : op === '>'
          ? String(row[column]) > String(third)
          : same(row[column], third)
  }
  return (row) => same(row[column], second)
}

const global = { table: 'global' } as const

describe('exact comparison on a case-folding engine', () => {
  it('never answers, overwrites or removes another user’s override that differs only by case', async () => {
    const table = new FoldingTable()
    const store = new DatabaseFeatureStore({ ids: uuidv7, model: () => table.model() })
    await store.set(global, 'f', 'user', 'Ab1', 'true', false)
    // The engine returns Ab1's row for ab1; the store drops it.
    expect(await store.load(global, { flags: ['f'], user: 'ab1' })).toEqual([])
    expect((await store.load(global, { flags: ['f'], user: 'Ab1' })).length).toBe(1)
    // A new override for ab1 collides with Ab1 in the index: refused, never written over Ab1.
    await expect(store.set(global, 'f', 'user', 'ab1', 'false', false)).rejects.toMatchObject({
      code: 'feature_flags_unavailable',
    })
    expect(table.rows.map((row) => [row['scope_id'], row['value']])).toEqual([['Ab1', 'true']])
    expect(await store.remove(global, 'f', 'user', 'ab1')).toBeUndefined()
    expect(table.rows.length).toBe(1)
    // The exact key still works: update, then remove.
    expect((await store.set(global, 'f', 'user', 'Ab1', 'false', false)).previous).toBe('true')
    expect(await store.remove(global, 'f', 'user', 'Ab1')).toBe('false')
  })

  it('finds an override only by its exact id, and refuses a missing table before any statement', async () => {
    const table = new FoldingTable()
    const store = new DatabaseFeatureStore({ ids: uuidv7, model: () => table.model() })
    const { record } = await store.set(global, 'f', 'global', '', 'true', true)
    expect(record.locked).toBe(true)
    expect(await store.find(global, record.id.toUpperCase())).toBeUndefined()
    expect((await store.find(global, record.id))?.id).toBe(record.id)
    const failing = (error: unknown) =>
      new DatabaseFeatureStore({
        ids: uuidv7,
        model: () => ({
          ...table.model(),
          info: () => {
            throw error
          },
        }),
      })
    const unknown = (message: string) =>
      Object.assign(new Error(message), { code: 'unknown_table' })
    // Only "not in the registered snapshot" means missing; the rows can't exist.
    await expect(
      failing(unknown('The table is not in the schema snapshot.')).load(global, { flags: ['f'] }),
    ).rejects.toBeInstanceOf(MissingTableError)
    // No snapshot registered yet (a worker before boot), or any other error: a store failure,
    // so the view answers defaults instead of skipping rows that may hold a lock.
    for (const error of [
      unknown('No schema is registered yet: call registerSchema.'),
      new Error('x'),
    ]) {
      const rejection = await failing(error)
        .load(global, { flags: ['f'] })
        .catch((e: unknown) => e)
      expect(rejection).toBe(error)
    }
  })
})
