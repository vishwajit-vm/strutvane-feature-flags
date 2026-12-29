/**
 * Scopes (who a flag is read for) and override targets (who an override applies to), checked.
 *
 * Every id that reaches a store or a hash goes through here, so there is one spelling of each:
 * user ids as strings (`42` and `'42'` are the same user), the context's spelling of the current
 * tenant, plans checked against the app's list when it has one.
 *
 * **Tenant guard (code too):** inside tenant A's context, a scope or target naming tenant B is
 * refused with `feature_flags_tenant_mismatch`; crossing tenants is explicit, by calling inside
 * `runWithTenant(B)`.
 *
 * @module
 */

import type { ValidationIssue } from '@strutvane/framework/contracts'
import { currentTenant } from '@strutvane/framework/database'
import { FeatureFlagsError, invalid, issue } from './errors.ts'
import { PLAN_NAME, TENANT_ID, USER_ID } from './names.ts'

/**
 * Who a flag is read for. Every member is optional: a missing `tenant` means the current tenant
 * (`currentTenant()`), a missing `plan` means "ask the plan resolver"; `null` means "none".
 *
 * @example
 * const scope: FeatureScope = { user: 42, tenant: '0193…', plan: 'pro' }
 */
export interface FeatureScope {
  readonly user?: string | number | null
  readonly tenant?: string | null
  readonly plan?: string | null
}

/**
 * A checked scope, before the plan resolver ran: `plan` is `undefined` when the resolver should be
 * asked, `null` when the scope said "no plan".
 *
 * @example
 * const checked: CheckedScope = { user: '42', tenant: undefined, plan: undefined }
 */
export interface CheckedScope {
  readonly user: string | undefined
  readonly tenant: string | undefined
  readonly plan: string | null | undefined
}

/** The four kinds of override. */
export type OverrideScope = 'global' | 'plan' | 'tenant' | 'user'

/** Every override scope, in resolution order from the least specific. */
export const OVERRIDE_SCOPES: readonly OverrideScope[] = Object.freeze([
  'global',
  'plan',
  'tenant',
  'user',
])

/**
 * Who an override applies to, as app code names it. `tenant` defaults to the current tenant.
 *
 * @example
 * const target: OverrideTarget = { scope: 'user', user: 42 }
 */
export type OverrideTarget =
  | { readonly scope: 'global' }
  | { readonly scope: 'plan'; readonly plan: string }
  | { readonly scope: 'tenant'; readonly tenant?: string }
  | { readonly scope: 'user'; readonly user: string | number; readonly tenant?: string }

/**
 * A checked target: which table it lives in, its `scope_id` (`''` for global and tenant), and the
 * tenant it belongs to (tenant-table targets only).
 *
 * @example
 * const target: StoredTarget = { scope: 'user', id: '42', tenant: '0193…', table: 'tenant' }
 */
export interface StoredTarget {
  readonly scope: OverrideScope
  readonly id: string
  readonly tenant: string | undefined
  readonly table: 'global' | 'tenant'
}

/** What the checks need from the settings. */
export interface ScopeRules {
  /** Does the app use tenancy? Then tenant and user overrides live in the tenant table. */
  readonly tenancy: boolean
  /** Allowed plans, or `null` for any valid plan name. */
  readonly plans: readonly string[] | null
}

/**
 * Check a scope (code or HTTP), filling the tenant from the context.
 *
 * @throws FeatureFlagsError `feature_flags_validation_failed` (every issue), `feature_flags_tenant_mismatch`
 * @example
 * checkScope({ user: 42 }, rules) // { user: '42', tenant: currentTenant(), plan: undefined }
 */
export function checkScope(scope: FeatureScope | undefined, rules: ScopeRules): CheckedScope {
  const raw: FeatureScope = scope ?? {}
  if (typeof raw !== 'object' || raw === null)
    throw invalid([issue([], 'invalid_type', {}, 'scope')])
  const issues: ValidationIssue[] = []
  const user = userId(raw.user, ['user'], issues)
  const tenant = tenantOf(raw.tenant, ['tenant'], issues)
  let plan: string | null | undefined
  if (raw.plan === null) plan = null
  else if (raw.plan !== undefined) plan = planName(raw.plan, ['plan'], rules, issues)
  if (issues.length > 0) throw invalid(issues)
  return { user, tenant, plan }
}

/**
 * Check an override target and decide its table.
 *
 * @throws FeatureFlagsError `feature_flags_validation_failed`, `feature_flags_tenant_required`,
 * `feature_flags_tenant_mismatch`
 * @example
 * checkTarget({ scope: 'tenant' }, rules) // { scope: 'tenant', id: '', tenant: currentTenant(), table: 'tenant' }
 */
export function checkTarget(target: OverrideTarget, rules: ScopeRules): StoredTarget {
  const issues: ValidationIssue[] = []
  const raw = target as { readonly scope?: unknown } & Readonly<Record<string, unknown>>
  switch (raw.scope) {
    case 'global':
      return { scope: 'global', id: '', tenant: undefined, table: 'global' }
    case 'plan': {
      const plan = planName(raw['plan'], ['plan'], rules, issues)
      if (issues.length > 0 || plan === undefined) throw invalid(issues)
      return { scope: 'plan', id: plan, tenant: undefined, table: 'global' }
    }
    case 'tenant': {
      if (!rules.tenancy) throw invalid([issue(['scope'], 'scope_not_available')])
      const tenant = requiredTenant(raw['tenant'], issues)
      return { scope: 'tenant', id: '', tenant, table: 'tenant' }
    }
    case 'user': {
      const user = userId(raw['user'], ['user'], issues)
      if (user === undefined && issues.length === 0)
        issues.push(issue(['user'], 'required', {}, 'user'))
      if (!rules.tenancy) {
        if (issues.length > 0 || user === undefined) throw invalid(issues)
        return { scope: 'user', id: user, tenant: undefined, table: 'global' }
      }
      const tenant = requiredTenant(raw['tenant'], issues)
      if (user === undefined) throw invalid(issues)
      return { scope: 'user', id: user, tenant, table: 'tenant' }
    }
    default:
      throw invalid([issue(['scope'], 'invalid_scope')])
  }
}

/**
 * A user id as a string (`42` → `'42'`), or `undefined` for none.
 *
 * @example
 * userId(42, ['user'], issues) // '42'
 */
export function userId(
  raw: unknown,
  path: readonly string[],
  issues: ValidationIssue[],
): string | undefined {
  if (raw === undefined || raw === null) return undefined
  const value = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : raw
  if (typeof value !== 'string' || !USER_ID.test(value)) {
    issues.push(issue(path, 'invalid_id', {}, 'user id'))
    return undefined
  }
  return value
}

/**
 * A plan name, checked against the app's plans when it lists them.
 *
 * @example
 * planName('pro', ['plan'], { tenancy: false, plans: null }, issues) // 'pro'
 */
export function planName(
  raw: unknown,
  path: readonly string[],
  rules: Pick<ScopeRules, 'plans'>,
  issues: ValidationIssue[],
): string | undefined {
  if (typeof raw !== 'string' || !PLAN_NAME.test(raw)) {
    issues.push(issue(path, raw === undefined ? 'required' : 'invalid_id', {}, 'plan'))
    return undefined
  }
  if (rules.plans !== null && !rules.plans.includes(raw)) {
    issues.push(issue(path, 'plan_not_allowed'))
    return undefined
  }
  return raw
}

/** The scope's tenant: given (checked against the context), or the current one. */
function tenantOf(
  raw: unknown,
  path: readonly string[],
  issues: ValidationIssue[],
): string | undefined {
  const active = currentTenant()
  if (raw === null) return undefined
  if (raw === undefined) return active
  if (typeof raw !== 'string' || !TENANT_ID.test(raw)) {
    issues.push(issue(path, 'invalid_id', {}, 'tenant id'))
    return undefined
  }
  if (active === undefined) return raw
  // UUIDs compare case-insensitively; the context's own spelling is kept, so the ORM's tenant
  // column and the RLS setting see exactly the value the app chose.
  if (active.toLowerCase() !== raw.toLowerCase())
    throw new FeatureFlagsError('feature_flags_tenant_mismatch')
  return active
}

/** A tenant-table target's tenant: given or current; one is required. */
function requiredTenant(raw: unknown, issues: ValidationIssue[]): string {
  const tenant = tenantOf(raw, ['tenant'], issues)
  if (issues.length > 0) throw invalid(issues)
  if (tenant === undefined) throw new FeatureFlagsError('feature_flags_tenant_required')
  return tenant
}
