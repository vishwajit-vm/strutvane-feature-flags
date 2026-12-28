/**
 * The body of `PUT /admin/flags/{flag}/overrides`: `{ scope, id?, value }`, checked for shape only
 * (the flag's own rules apply once the caller is allowed and the flag is found). Every issue is
 * reported at once; messages come from the issue catalog and never echo the input.
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'
import { invalid, issue } from '../errors.ts'
import { OVERRIDE_SCOPES, type OverrideScope } from '../scope.ts'

/**
 * A checked override body.
 *
 * @example
 * const body: OverrideBody = { scope: 'user', id: '42', value: true }
 */
export interface OverrideBody {
  readonly scope: OverrideScope
  readonly id: string | undefined
  readonly value: boolean | string
}

const KEYS = ['scope', 'id', 'value'] as const

/**
 * Check the body's shape.
 *
 * @throws FeatureFlagsError `feature_flags_validation_failed`
 * @example
 * parseOverrideBody({ scope: 'tenant', value: true })
 */
export function parseOverrideBody(raw: unknown): OverrideBody {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid([issue([], 'invalid_type', {}, 'body')])
  const body = raw as Readonly<Record<string, unknown>>
  const issues: ValidationIssue[] = []
  // One issue for any unknown keys, at the body itself: their names are input and never echoed.
  if (Object.keys(body).some((key) => !(KEYS as readonly string[]).includes(key)))
    issues.push(issue([], 'unknown_key'))
  const scope = OVERRIDE_SCOPES.find((item) => item === body['scope'])
  if (scope === undefined)
    issues.push(
      body['scope'] === undefined
        ? issue(['scope'], 'required', {}, 'scope')
        : issue(['scope'], 'invalid_scope'),
    )
  const id = body['id']
  const wholeNumber = typeof id === 'number' && Number.isSafeInteger(id) && id >= 0
  if (id !== undefined && id !== null && typeof id !== 'string' && !wholeNumber)
    issues.push(issue(['id'], 'invalid_type', {}, 'id'))
  const value = body['value']
  if (value === undefined) issues.push(issue(['value'], 'required', {}, 'value'))
  else if (typeof value !== 'boolean' && (typeof value !== 'string' || value.length > 32))
    issues.push(issue(['value'], 'invalid_value'))
  if (issues.length > 0 || scope === undefined) throw invalid(issues)
  return {
    scope,
    id: id === undefined || id === null ? undefined : String(id),
    value: value as boolean | string,
  }
}
