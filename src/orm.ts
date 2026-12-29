/**
 * The one bridge from the framework's ORM to the narrow shapes this package uses.
 *
 * **Why a bridge?** `Model(table)` is typed against the app's generated `TableRegistry`, which a
 * package can't see (and must not augment: the app's own generated types may declare the same
 * tables, and two declarations would conflict). So the package calls `Model` through this one
 * audited cast and describes only the members it calls (RFC-0034 §11 gap 5). At runtime it is the
 * real ORM: the tenant scope and its fill on insert, row-level security on PostgreSQL, timestamps,
 * the connection of the current app.
 *
 * @module
 */
import { Model } from '@strutvane/framework/database'

/** A saved row this package may change. */
export interface OverrideRow {
  readonly [column: string]: unknown
  save(): Promise<unknown>
  delete(): Promise<void>
}

/**
 * The query-builder members this package uses.
 *
 * @example
 * const rows = await Overrides.query().whereIn('flag', ['a']).where('scope_type', 'global').get()
 */
export interface RowQuery {
  where(column: string, value: unknown): RowQuery
  where(column: string, operator: '<' | '>' | '=', value: unknown): RowQuery
  where(group: (query: RowQuery) => void): RowQuery
  orWhere(group: (query: RowQuery) => void): RowQuery
  whereIn(column: string, values: readonly unknown[]): RowQuery
  whereNotIn(column: string, values: readonly unknown[]): RowQuery
  orderBy(column: string, direction: 'asc' | 'desc'): RowQuery
  limit(count: number): RowQuery
  get(): Promise<OverrideRow[]>
  first(): Promise<OverrideRow | undefined>
  /** Grouped aggregates in one statement (RFC-0014); `values` come from `max()` and friends. */
  aggregate(
    spec: {
      readonly by: Readonly<Record<string, string>>
      readonly values: Readonly<Record<string, unknown>>
    },
    options?: { readonly maxGroups?: number },
  ): Promise<readonly Readonly<Record<string, unknown>>[]>
}

/** A column of the app's schema snapshot, as far as this package reads it. */
export interface ColumnFacts {
  readonly kind: string
  readonly tenant?: boolean
}

/**
 * The model-class members this package uses.
 *
 * @example
 * await Overrides.forceCreate({ flag: 'a', scope_type: 'global', scope_id: '', value: 'true' })
 */
export interface RowModel {
  readonly table: string
  query(): RowQuery
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<OverrideRow>
  transaction<T>(work: () => Promise<T>): Promise<T>
  /** The table's facts from the app's schema snapshot (throws when the table isn't in it). */
  info(): { readonly columns: ReadonlyMap<string, ColumnFacts> }
}

type UntypedModel = (table: string, options?: Readonly<Record<string, unknown>>) => RowModel

const untyped = Model as unknown as UntypedModel

/**
 * A model class for one of the package's tables (the real ORM `Model`), described by
 * {@link RowModel}.
 *
 * @example
 * const Overrides = rowModel('feature_flag_overrides')
 */
export function rowModel(table: string): RowModel {
  return untyped(table)
}

/**
 * Is `table` in the app's schema snapshot (its migration has run)?
 *
 * @example
 * if (!tableExists('feature_flag_overrides')) logger.warn('run node strut migrate')
 */
export function tableExists(table: string): boolean {
  try {
    rowModel(table).info()
    return true
  } catch {
    return false
  }
}
