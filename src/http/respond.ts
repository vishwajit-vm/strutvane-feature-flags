/**
 * Response helpers: every answer is `no-store` with defensive headers, and problems follow
 * RFC 9457 with the feature-flags package's stable codes and, for validation, every issue.
 *
 * @module
 */
import { type FeatureFlagsError, type FeatureFlagsErrorCode, PROBLEMS } from '../errors.ts'

/** Headers on every answer. */
export const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
})

/**
 * A JSON answer (`application/problem+json` for errors); `null` is an empty 204.
 *
 * @example
 * json(200, { data: [] })
 */
export function json(status: number, value: unknown): Response {
  if (status === 204) return new Response(null, { status, headers: { ...BASE_HEADERS } })
  const type = status >= 400 ? 'application/problem+json' : 'application/json; charset=utf-8'
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': type },
  })
}

/**
 * An RFC 9457 problem for a code (fixed title and hint).
 *
 * @example
 * problem('feature_flags_not_found')
 */
export function problem(code: FeatureFlagsErrorCode): Response {
  const known = PROBLEMS[code]
  return json(known.status, {
    type: 'about:blank',
    title: known.title,
    status: known.status,
    code,
    hint: known.hint,
  })
}

/**
 * The problem for a thrown {@link FeatureFlagsError}: its own message, hint and issues (`fieldErrors`
 * too, keyed by field, for form libraries).
 *
 * @example
 * problemFrom(new FeatureFlagsError('feature_flags_not_found'))
 */
export function problemFrom(error: FeatureFlagsError): Response {
  const fieldErrors: Record<string, string[]> = Object.create(null) as Record<string, string[]>
  for (const item of error.issues) {
    const list = fieldErrors[item.field] ?? []
    list.push(item.message)
    fieldErrors[item.field] = list
  }
  return json(error.status, {
    type: 'about:blank',
    title: PROBLEMS[error.code].title,
    status: error.status,
    code: error.code,
    detail: error.message,
    hint: error.hint,
    ...(error.issues.length === 0 ? {} : { issues: error.issues, fieldErrors }),
  })
}
