/**
 * The feature-flags package's error codes, issue messages and its error class.
 *
 * Every problem the API answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code` and a hint that says how to fix it; a validation problem carries every issue
 * at once. Titles, hints and issue messages come from the fixed catalogs below: they never echo
 * request input, SQL or stack traces (an issue's `params` hold limits and names of ours only).
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'

/**
 * The stable problem codes.
 *
 * @example
 * const code: FeatureFlagsErrorCode = 'feature_flags_not_found'
 */
export type FeatureFlagsErrorCode =
  | 'feature_flags_invalid_config'
  | 'feature_flags_invalid_definition'
  | 'feature_flags_not_installed'
  | 'feature_flags_unknown_flag'
  | 'feature_flags_tenant_mismatch'
  | 'feature_flags_invalid_query'
  | 'feature_flags_validation_failed'
  | 'feature_flags_unauthenticated'
  | 'feature_flags_forbidden'
  | 'feature_flags_tenant_required'
  | 'feature_flags_not_found'
  | 'feature_flags_unavailable'

/** One catalog entry: the HTTP status, the title and how to fix it. */
export interface FeatureFlagsProblem {
  readonly status: number
  readonly title: string
  readonly hint: string
}

/**
 * The problem catalog.
 *
 * @example
 * PROBLEMS.feature_flags_not_found.status // 404
 */
export const PROBLEMS: Readonly<Record<FeatureFlagsErrorCode, FeatureFlagsProblem>> = Object.freeze(
  {
    feature_flags_invalid_config: {
      status: 500,
      title: 'Feature flags are misconfigured',
      hint: 'Fix the setting named in the message in config/feature-flags.ts.',
    },
    feature_flags_invalid_definition: {
      status: 500,
      title: 'A feature flag is defined wrongly',
      hint: 'Fix the flag named in the message (app/features/index.ts).',
    },
    feature_flags_not_installed: {
      status: 500,
      title: 'Feature flags are not installed',
      hint: 'List FeatureFlagsServiceProvider in bootstrap/providers.ts (node strut install:feature-flags does it).',
    },
    feature_flags_unknown_flag: {
      status: 500,
      title: 'This feature flag is not declared',
      hint: 'Declare it with defineFlag and bind it in app/providers/features.provider.ts, or fix the name.',
    },
    feature_flags_tenant_mismatch: {
      status: 500,
      title: 'The scope names another tenant',
      hint: 'Read another tenant’s flags inside runWithTenant(<tenant>), never from inside a different tenant.',
    },
    feature_flags_invalid_query: {
      status: 400,
      title: 'Invalid query parameter',
      hint: 'Use only the documented parameters, each once, with the documented values.',
    },
    feature_flags_validation_failed: {
      status: 422,
      title: 'The feature flag request is invalid',
      hint: 'Fix every issue listed in issues.',
    },
    feature_flags_unauthenticated: {
      status: 401,
      title: 'Sign in to use feature flags',
      hint: 'Send the request as a signed-in user.',
    },
    feature_flags_forbidden: {
      status: 403,
      title: 'Not allowed',
      hint: 'Ask for the feature flags permission; overrides for every tenant or a plan can only be changed outside a tenant.',
    },
    feature_flags_tenant_required: {
      status: 403,
      title: 'Feature flag overrides are kept per team',
      hint: 'Send the request as a member of a team (tenant).',
    },
    feature_flags_not_found: {
      status: 404,
      title: 'Not found',
      hint: 'It does not exist, or you may not view it.',
    },
    feature_flags_unavailable: {
      status: 503,
      title: 'Feature flags are not available',
      hint: 'Run node strut migrate to create the feature flag tables; the app log (module feature-flags) has the details.',
    },
  },
)

/**
 * Issue codes and their messages (`:attribute` is the field's label, `:max` a limit of ours).
 *
 * @example
 * ISSUE_MESSAGES.too_long // 'The :attribute may have at most :max characters.'
 */
export const ISSUE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  required: 'The :attribute is required.',
  invalid_type: 'The :attribute has the wrong type.',
  unknown_key: 'Only the documented fields are accepted (scope, id, value and locked).',
  too_long: 'The :attribute may have at most :max characters.',
  invalid_scope: 'The scope must be one of global, plan, tenant or user.',
  scope_not_available: 'This scope is not available in this app.',
  invalid_id: 'The :attribute has the wrong format.',
  id_not_allowed: 'This scope takes no id.',
  invalid_value: 'The value must be one this flag accepts.',
  plan_not_allowed: 'This plan is not one of the plans this app allows.',
  locked_not_allowed: 'Only a global override can be locked.',
  not_tenant_overridable: 'This flag is not declared tenantOverridable: a team cannot override it.',
})

/** The most issues one problem carries. */
export const MAX_ISSUES = 20

/**
 * One issue with its message from the catalog.
 *
 * @example
 * issue(['value'], 'invalid_value', { }, 'value')
 */
export function issue(
  path: readonly (string | number)[],
  code: string,
  params: Readonly<Record<string, string | number>> = {},
  attribute = 'value',
): ValidationIssue {
  let message = ISSUE_MESSAGES[code] ?? 'The :attribute is invalid.'
  for (const [name, value] of Object.entries({ attribute, ...params }))
    message = message.replaceAll(`:${name}`, String(value))
  return {
    path: [...path],
    field: path.join('.'),
    code,
    ...(Object.keys(params).length === 0 ? {} : { params: { ...params } }),
    message,
  }
}

/**
 * An error the feature-flags package raises on purpose: a code, a fixed message, a hint and, for
 * validation, the issues.
 *
 * @example
 * throw new FeatureFlagsError('feature_flags_validation_failed', { issues: [issue(['scope'], 'required')] })
 */
export class FeatureFlagsError extends Error {
  /** The stable, lowercase code. */
  readonly code: FeatureFlagsErrorCode
  /** How to fix it. */
  readonly hint: string
  /** The HTTP status this error answers with. */
  readonly status: number
  /** For `feature_flags_validation_failed`: every issue (at most {@link MAX_ISSUES}). */
  readonly issues: readonly ValidationIssue[]

  constructor(
    code: FeatureFlagsErrorCode,
    options: {
      readonly message?: string
      readonly hint?: string
      readonly issues?: readonly ValidationIssue[]
    } = {},
  ) {
    const known = PROBLEMS[code]
    super(options.message ?? known.title)
    this.name = 'FeatureFlagsError'
    this.code = code
    this.hint = options.hint ?? known.hint
    this.status = known.status
    this.issues = (options.issues ?? []).slice(0, MAX_ISSUES)
  }
}

/**
 * Is `value` a {@link FeatureFlagsError}?
 *
 * @example
 * if (isFeatureFlagsError(error)) return problemFrom(error)
 */
export function isFeatureFlagsError(value: unknown): value is FeatureFlagsError {
  return value instanceof FeatureFlagsError
}

/**
 * A validation error for a list of issues.
 *
 * @example
 * throw invalid([issue(['scope'], 'invalid_scope')])
 */
export function invalid(issues: readonly ValidationIssue[]): FeatureFlagsError {
  return new FeatureFlagsError('feature_flags_validation_failed', { issues })
}

/**
 * Did the ORM refuse a statement because no tenant is active? Checked by name and code: the
 * framework has two `TenantRequiredError` classes (still on 0.5.8; RFC-0034 §11 gap 7).
 *
 * @example
 * if (isTenantRequired(error)) return problem('feature_flags_tenant_required')
 */
export function isTenantRequired(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return error.name === 'TenantRequiredError' || code === 'tenant_required'
}

/**
 * Did the database refuse a duplicate (the ORM's `UniqueViolationError`, or a driver error)?
 * Matched by name and code so every engine's shape counts.
 *
 * @example
 * if (isUniqueViolation(error)) return reread()
 */
export function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return (
    error.name === 'UniqueViolationError' ||
    code === 'unique_violation' ||
    code === '23505' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'ER_DUP_ENTRY'
  )
}

/**
 * A safe name of an error for a log line: its class name, never its message (a database error
 * message can quote data).
 *
 * @example
 * logger.warn('feature-flags: a read failed', { error: errorName(error) })
 */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name.slice(0, 64) : typeof error
}
