/**
 * Query-string parsers of the admin API. Strict: an unknown parameter, a repeated one or a value
 * outside its shape is `400 feature_flags_invalid_query` with a fixed sentence (never the input).
 *
 * @module
 */
import { FeatureFlagsError } from '../errors.ts'
import { FLAG_NAME, MAX_FLAG_NAME, OVERRIDE_ID } from '../names.ts'
import { OVERRIDE_SCOPES, type OverrideScope } from '../scope.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../store/types.ts'

/**
 * `GET /admin/flags`: an optional name prefix, a cursor (the last name of the previous page) and a
 * page size.
 *
 * @example
 * const query: FlagListQuery = { q: 'new', cursor: undefined, limit: 50 }
 */
export interface FlagListQuery {
  readonly q: string | undefined
  readonly cursor: string | undefined
  readonly limit: number
}

/**
 * Parse `GET /admin/flags`.
 *
 * @example
 * parseFlagListQuery(new URLSearchParams('q=new&limit=20'))
 */
export function parseFlagListQuery(params: URLSearchParams): FlagListQuery {
  const values = single(params, ['q', 'cursor', 'limit'])
  const q = values.get('q')
  if (q !== undefined && !/^[a-z0-9._-]{1,64}$/.test(q))
    bad('q must be the start of a flag name (lowercase letters, digits, ., _ and -)')
  return {
    q,
    cursor: flagParam(values.get('cursor'), 'cursor must be the next_cursor of a previous page'),
    limit: whole(values.get('limit'), 'limit', 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

/**
 * `GET /admin/overrides`: filters by flag and scope, a cursor (an id) and a page size.
 *
 * @example
 * const query: OverrideQuery = { flag: 'new-checkout', scope: undefined, cursor: undefined, limit: 50 }
 */
export interface OverrideQuery {
  readonly flag: string | undefined
  readonly scope: OverrideScope | undefined
  readonly cursor: number | undefined
  readonly limit: number
}

/**
 * Parse `GET /admin/overrides`.
 *
 * @example
 * parseOverrideQuery(new URLSearchParams('flag=new-checkout&scope=user'))
 */
export function parseOverrideQuery(params: URLSearchParams): OverrideQuery {
  const values = single(params, ['flag', 'scope', 'cursor', 'limit'])
  const cursor = values.get('cursor')
  return {
    flag: flagParam(values.get('flag'), 'flag must be a flag name'),
    scope: scopeParam(values.get('scope')),
    cursor:
      cursor === undefined
        ? undefined
        : overrideId(cursor, 'cursor must be the next_cursor of a previous page'),
    limit: whole(values.get('limit'), 'limit', 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE),
  }
}

/**
 * `DELETE /admin/flags/{flag}/overrides`: the scope, and its id when it takes one.
 *
 * @example
 * parseTargetQuery(new URLSearchParams('scope=user&id=42')) // { scope: 'user', id: '42' }
 */
export function parseTargetQuery(params: URLSearchParams): {
  readonly scope: OverrideScope
  readonly id: string | undefined
} {
  const values = single(params, ['scope', 'id'])
  const scope = scopeParam(values.get('scope'))
  if (scope === undefined) bad('scope is required (global, plan, tenant or user)')
  const id = values.get('id')
  if (id !== undefined && (id.length === 0 || id.length > 128))
    bad('id must be 1 to 128 characters')
  return { scope, id }
}

/**
 * Refuse any query parameter (routes that take none).
 *
 * @example
 * parseNoQuery(ctx.query)
 */
export function parseNoQuery(params: URLSearchParams): void {
  single(params, [])
}

/**
 * An override id from the URL, or `undefined` when it isn't one (the caller answers 404).
 *
 * @example
 * overrideIdParam('12') // 12
 */
export function overrideIdParam(raw: string): number | undefined {
  return OVERRIDE_ID.test(raw) ? Number(raw) : undefined
}

function overrideId(raw: string, message: string): number {
  const id = overrideIdParam(raw)
  if (id === undefined) bad(message)
  return id
}

function flagParam(value: string | undefined, message: string): string | undefined {
  if (value === undefined) return undefined
  if (value.length > MAX_FLAG_NAME || !FLAG_NAME.test(value)) bad(message)
  return value
}

function scopeParam(value: string | undefined): OverrideScope | undefined {
  if (value === undefined) return undefined
  const scope = OVERRIDE_SCOPES.find((item) => item === value)
  if (scope === undefined) bad('scope must be global, plan, tenant or user')
  return scope
}

function single(params: URLSearchParams, allowed: readonly string[]): Map<string, string> {
  const values = new Map<string, string>()
  let count = 0
  for (const [name, value] of params) {
    count += 1
    if (count > 10) bad('too many query parameters')
    if (!allowed.includes(name))
      bad(
        allowed.length === 0
          ? 'this route takes no query parameters'
          : `unknown parameter (allowed: ${allowed.join(', ')})`,
      )
    if (values.has(name)) bad(`${name} may be given once`)
    values.set(name, value)
  }
  return values
}

function whole(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined) return fallback
  if (!/^[0-9]{1,7}$/.test(value)) bad(`${name} must be a whole number from ${min} to ${max}`)
  const n = Number(value)
  if (n < min || n > max) bad(`${name} must be a whole number from ${min} to ${max}`)
  return n
}

function bad(message: string): never {
  throw new FeatureFlagsError('feature_flags_invalid_query', { message })
}
