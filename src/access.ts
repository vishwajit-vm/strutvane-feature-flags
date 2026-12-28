/**
 * Who may read and change overrides through the HTTP API, and where (RFC-0034 §8.2).
 *
 * **Deny by default.** Every admin route asks the app's `PermissionProvider` (`feature_flags.view`
 * to read, `feature_flags.update` to change; names configurable), with the context
 * `{ flag, scope }` when known. No provider bound, a provider that throws or answers anything but
 * an explicit allow: refused.
 *
 * **Which overrides a request reaches** follows the request's context, never the request body:
 *
 * | Request | Reaches |
 * |---|---|
 * | platform (no request tenant, actor not tenant-bound) | the global table: `global`, `plan`, and `user` when tenancy is off |
 * | tenant (the request has a tenant) | that tenant's overrides: `tenant` (no id) and `user` |
 * | tenant-bound actor without a request tenant | nothing: `403 feature_flags_tenant_required` |
 *
 * So a tenant admin can never write a global or plan override (that would change other tenants),
 * and can never name another tenant: the tenant comes from the request.
 *
 * @module
 */
import type { Actor, Permission, PermissionProvider } from '@strutvane/framework/contracts'
import { currentTenant } from '@strutvane/framework/database'
import { errorName, FeatureFlagsError } from './errors.ts'
import type { OverrideScope } from './scope.ts'
import type { Place } from './store/types.ts'

/**
 * Where a request may work: its place and the scopes it may name there.
 *
 * @example
 * const area: Area = { place: { table: 'global' }, scopes: ['global', 'plan'], tenant: undefined }
 */
export interface Area {
  readonly place: Place
  readonly scopes: readonly OverrideScope[]
  /** The request's tenant (tenant requests only). */
  readonly tenant: string | undefined
}

/**
 * The area of a request (see the module docs).
 *
 * @throws FeatureFlagsError `feature_flags_tenant_required` for a tenant-bound actor outside a tenant,
 * `feature_flags_forbidden` for an actor stamped with another tenant than the request's
 * @example
 * areaOf(actor, { tenancy: true }) // { place: { table: 'tenant', tenant }, scopes: ['tenant', 'user'], … }
 */
export function areaOf(actor: Actor, options: { readonly tenancy: boolean }): Area {
  const tenant = currentTenant()
  if (tenant !== undefined && options.tenancy) {
    // Defence in depth: the app's request hook sets the tenant; an actor stamped with another
    // tenant is refused rather than trusted.
    if (
      actor.tenantId !== undefined &&
      actor.tenantId !== '' &&
      actor.tenantId.toLowerCase() !== tenant.toLowerCase()
    )
      throw new FeatureFlagsError('feature_flags_forbidden')
    return { place: { table: 'tenant', tenant }, scopes: ['tenant', 'user'], tenant }
  }
  // A member of a tenant acting outside it (or in an app without tenancy that still stamps
  // tenants on actors) never reaches the platform's overrides.
  if (actor.tenantId !== undefined && actor.tenantId !== '')
    throw new FeatureFlagsError('feature_flags_tenant_required')
  return {
    place: { table: 'global' },
    scopes: options.tenancy ? ['global', 'plan'] : ['global', 'plan', 'user'],
    tenant: undefined,
  }
}

/**
 * The budget of one permission check: a provider slower than this is a refusal, so a stuck
 * policy can't hold requests open.
 */
export const PERMISSION_TIMEOUT_MS = 2_000

/** What {@link allowed} needs. */
export interface AccessOptions {
  /** The app's permission provider, or `undefined` when none is bound (then every check fails). */
  readonly permissions: () => PermissionProvider | undefined
  readonly logger: { warn(message: string, fields?: Readonly<Record<string, unknown>>): void }
}

/**
 * Does the app explicitly allow `actor` this permission? `false` for no provider, a throw, a
 * timeout or anything but `{ allowed: true }`.
 *
 * @example
 * if (!(await allowed(options, actor, 'feature_flags.update', { flag, scope }))) return problem('feature_flags_forbidden')
 */
export async function allowed(
  options: AccessOptions,
  actor: Actor,
  permission: Permission,
  context: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const provider = options.permissions()
  if (provider === undefined) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const decision: unknown = await Promise.race([
      Promise.resolve().then(() => provider.can(actor, permission, undefined, context)),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), PERMISSION_TIMEOUT_MS)
        timer.unref?.()
      }),
    ])
    return (
      typeof decision === 'object' &&
      decision !== null &&
      (decision as { readonly allowed?: unknown }).allowed === true
    )
  } catch (error) {
    options.logger.warn('feature-flags: a permission check failed; refused', {
      permission,
      error: errorName(error),
    })
    return false
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
