/**
 * The JSON API (RFC-0034 §8), mounted under `path` (default `/api/_features`) in the app's `api`
 * group (CSRF on unsafe methods, rate limiting):
 *
 * | Route | Needs |
 * |---|---|
 * | `GET /` | signed in (or `clientGuests`): the **client** flags of the current user |
 * | `GET /admin/flags`, `GET /admin/flags/{flag}` | `feature_flags.view` |
 * | `GET /admin/overrides`, `GET /admin/overrides/{id}` | `feature_flags.view`; the request's area only |
 * | `PUT /admin/flags/{flag}/overrides` | `feature_flags.update`; a scope of the request's area |
 * | `DELETE /admin/flags/{flag}/overrides?scope=&id=` | `feature_flags.update`; idempotent `204` |
 *
 * A tenant request may change only flags declared `tenantOverridable: true` (any other flag is
 * `403`), and only a platform request may lock a global override (the kill switch).
 *
 * **Deny by default, without enumeration:** the permission is checked before any flag or override
 * is looked up, so a caller without it can't tell declared flags or existing overrides apart. An
 * override outside the request's area (another tenant's, or a global one seen from a tenant) is the
 * same `404` as a missing one. The client route only ever serves flags declared `client: true`.
 *
 * Errors the framework raises for the request itself (415, 413, malformed JSON) are left to the
 * framework's own problem rendering; anything unexpected is logged by name only (a database error
 * message can quote data) and answered `503 feature_flags_unavailable`.
 *
 * @module
 */
import type { HttpContext } from '@strutvane/framework'
import type { Actor, ListResult, Logger, Permission } from '@strutvane/framework/contracts'
import { type AccessOptions, type Area, allowed, areaOf } from '../access.ts'
import type { Flag } from '../define.ts'
import {
  errorName,
  FeatureFlagsError,
  invalid,
  isFeatureFlagsError,
  issue,
  isTenantRequired,
} from '../errors.ts'
import { isFlagName } from '../names.ts'
import { OVERRIDE_SCOPES, type OverrideScope, type OverrideTarget } from '../scope.ts'
import type { FeatureFlags } from '../service.ts'
import type { FeatureFlagsSettings } from '../settings.ts'
import { parseOverrideBody } from './body.ts'
import {
  overrideIdParam,
  parseFlagListQuery,
  parseNoQuery,
  parseOverrideQuery,
  parseTargetQuery,
} from './query.ts'
import { json, problem, problemFrom } from './respond.ts'
import { type FlagView, flagView, type OverrideView, overrideView } from './views.ts'

/**
 * What the handlers need.
 *
 * @example
 * createHandlers({ service, settings, permissions: () => provider, logger })
 */
export interface HandlerOptions extends AccessOptions {
  readonly service: FeatureFlags
  readonly settings: Pick<FeatureFlagsSettings, 'clientGuests' | 'permissions'>
  readonly logger: Logger
}

/**
 * The route handlers.
 *
 * @example
 * router.get('/', (ctx) => handlers.client(ctx))
 */
export interface FeatureFlagsHandlers {
  client(ctx: HttpContext): Promise<Response>
  flags(ctx: HttpContext): Promise<Response>
  flag(ctx: HttpContext): Promise<Response>
  overrides(ctx: HttpContext): Promise<Response>
  override(ctx: HttpContext): Promise<Response>
  set(ctx: HttpContext): Promise<Response>
  clear(ctx: HttpContext): Promise<Response>
}

/**
 * Build the handlers (see the module docs).
 *
 * @example
 * const handlers = createHandlers(options)
 */
export function createHandlers(options: HandlerOptions): FeatureFlagsHandlers {
  const { service, settings } = options

  const guard = async (work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work()
    } catch (error) {
      if (isFeatureFlagsError(error)) return problemFrom(error)
      if (isTenantRequired(error)) return problem('feature_flags_tenant_required')
      if (isRequestError(error)) throw error
      options.logger.warn('feature-flags: a request failed', { error: errorName(error) })
      return problem('feature_flags_unavailable')
    }
  }

  /** Signed in, in an area, and allowed `permission`; otherwise the matching problem. */
  const admin = (
    ctx: HttpContext,
    permission: 'view' | 'update',
    work: (actor: Actor, area: Area) => Promise<Response>,
    context: (area: Area) => Readonly<Record<string, unknown>> = () => ({}),
  ): Promise<Response> =>
    guard(async () => {
      const actor = ctx.user
      if (actor === null) return problem('feature_flags_unauthenticated')
      const area = areaOf(actor, { tenancy: service.tenancy })
      const name: Permission = settings.permissions[permission]
      if (!(await allowed(options, actor, name, context(area))))
        return problem('feature_flags_forbidden')
      return work(actor, area)
    })

  /** The flag in the URL, or the same 404 for a malformed and an undeclared name. */
  const flagIn = (ctx: HttpContext): Flag => {
    const name = ctx.param('flag')
    const flag = isFlagName(name) ? service.registry.get(name) : undefined
    if (flag === undefined) throw new FeatureFlagsError('feature_flags_not_found')
    return flag
  }

  /** The flag name in the URL for a permission context (only when well-formed). */
  const flagContext = (ctx: HttpContext): Readonly<Record<string, unknown>> => {
    const name = ctx.param('flag')
    return isFlagName(name) ? { flag: name } : {}
  }

  return {
    client: (ctx) =>
      guard(async () => {
        if (ctx.user === null && !settings.clientGuests)
          return problem('feature_flags_unauthenticated')
        parseNoQuery(ctx.query)
        // Guests get global answers only: never a tenant's overrides or its plan (a signed-out
        // visitor on a tenant's host is not a member, and plan-based flags would reveal the plan).
        const view =
          ctx.user === null
            ? service.for({ user: null, tenant: null, plan: null })
            : service.forRequest(ctx)
        return json(200, { data: await view.client() })
      }),

    flags: (ctx) =>
      admin(ctx, 'view', async (_actor, area) => {
        const query = parseFlagListQuery(ctx.query)
        const { q, cursor, limit } = query
        const matching = service.registry
          .all()
          .filter(
            (flag) =>
              (q === undefined || flag.name.startsWith(q)) &&
              (cursor === undefined || flag.name > cursor),
          )
        const shown = matching.slice(0, limit)
        const times = await service.latest(
          area.place,
          shown.map((flag) => flag.name),
        )
        const data = shown.map((flag) => flagView(flag, times.get(flag.name) ?? service.bootedAt))
        const last = data.at(-1)
        const hasMore = matching.length > limit && last !== undefined
        return json(200, page<FlagView>(data, limit, hasMore ? last?.name : undefined))
      }),

    flag: (ctx) =>
      admin(
        ctx,
        'view',
        async (_actor, area) => {
          parseNoQuery(ctx.query)
          const flag = flagIn(ctx)
          const times = await service.latest(area.place, [flag.name])
          return json(200, { data: flagView(flag, times.get(flag.name) ?? service.bootedAt) })
        },
        () => flagContext(ctx),
      ),

    overrides: (ctx) =>
      admin(
        ctx,
        'view',
        async (_actor, area) => {
          const query = parseOverrideQuery(ctx.query)
          const result = await service.overrides(area.place, {
            flag: query.flag,
            scope: query.scope,
            cursor: query.cursor,
            limit: query.limit,
          })
          const where = { tenantTable: area.place.table === 'tenant', scopes: area.scopes }
          const data = result.data.map((record) => overrideView(record, service.registry, where))
          return json(200, page<OverrideView>(data, query.limit, result.next))
        },
        // The filters as context, so a provider that reads it can limit a viewer to a flag or scope
        // (a malformed query is refused after the check, by the parser).
        () => listContext(ctx.query),
      ),

    override: (ctx) =>
      admin(ctx, 'view', async (_actor, area) => {
        parseNoQuery(ctx.query)
        const id = overrideIdParam(ctx.param('id'))
        const record = id === undefined ? undefined : await service.override(area.place, id)
        if (record === undefined) return problem('feature_flags_not_found')
        return json(200, {
          data: overrideView(record, service.registry, {
            tenantTable: area.place.table === 'tenant',
            scopes: area.scopes,
          }),
        })
      }),

    set: (ctx) =>
      guard(async () => {
        const actor = ctx.user
        if (actor === null) return problem('feature_flags_unauthenticated')
        const area = areaOf(actor, { tenancy: service.tenancy })
        parseNoQuery(ctx.query)
        // The shape first: the permission check sees the scope being changed.
        const body = parseOverrideBody(await ctx.body())
        if (!(await mayChange(actor, area, body.scope, flagContext(ctx))))
          return problem('feature_flags_forbidden')
        const flag = flagIn(ctx)
        if (!mayOverride(area, flag)) return problem('feature_flags_forbidden')
        const result = await service.set(
          flag.name,
          targetOf(area, body.scope, body.id),
          body.value,
          {
            actor: { id: actor.id, type: actor.type },
            ...(body.locked === undefined ? {} : { locked: body.locked }),
          },
        )
        return json(200, {
          data: overrideView(result.record, service.registry, {
            tenantTable: area.place.table === 'tenant',
            scopes: area.scopes,
          }),
          meta: { previous: result.previous ?? null, changed: result.changed },
        })
      }),

    clear: (ctx) =>
      guard(async () => {
        const actor = ctx.user
        if (actor === null) return problem('feature_flags_unauthenticated')
        const area = areaOf(actor, { tenancy: service.tenancy })
        const target = parseTargetQuery(ctx.query)
        if (!(await mayChange(actor, area, target.scope, flagContext(ctx))))
          return problem('feature_flags_forbidden')
        const flag = flagIn(ctx)
        if (!mayOverride(area, flag)) return problem('feature_flags_forbidden')
        await service.forget(flag.name, targetOf(area, target.scope, target.id), {
          actor: { id: actor.id, type: actor.type },
        })
        return json(204, null)
      }),
  }

  /** `update` allowed for this scope, and the scope one the request's area may change. */
  async function mayChange(
    actor: Actor,
    area: Area,
    scope: OverrideScope,
    flag: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    const permitted = await allowed(options, actor, settings.permissions.update, {
      ...flag,
      scope,
    })
    return permitted && area.scopes.includes(scope)
  }
}

/**
 * May a request of this area change this flag? A tenant request only a `tenantOverridable` flag:
 * any other flag's tenant-table overrides are ignored by resolution, and a tenant admin must never
 * lift a plan gate or the platform's lock for its own tenant.
 *
 * @example
 * mayOverride(area, newCheckout) // true outside a tenant
 */
export function mayOverride(area: Area, flag: Flag): boolean {
  return area.place.table !== 'tenant' || flag.tenantOverridable
}

/**
 * The override target a request names: the scope from the body or query, the id for plan and user,
 * and the tenant always from the request (never from input).
 *
 * @throws FeatureFlagsError `feature_flags_validation_failed` for a missing or unexpected id
 * @example
 * targetOf(area, 'user', '42') // { scope: 'user', user: '42', tenant }
 */
export function targetOf(area: Area, scope: OverrideScope, id: string | undefined): OverrideTarget {
  switch (scope) {
    case 'global':
      if (id !== undefined) throw invalid([issue(['id'], 'id_not_allowed')])
      return { scope: 'global' }
    case 'tenant':
      if (id !== undefined) throw invalid([issue(['id'], 'id_not_allowed')])
      return area.tenant === undefined
        ? { scope: 'tenant' }
        : { scope: 'tenant', tenant: area.tenant }
    case 'plan':
      if (id === undefined) throw invalid([issue(['id'], 'required', {}, 'plan')])
      return { scope: 'plan', plan: id }
    case 'user':
      if (id === undefined) throw invalid([issue(['id'], 'required', {}, 'user id')])
      return area.tenant === undefined
        ? { scope: 'user', user: id }
        : { scope: 'user', user: id, tenant: area.tenant }
  }
}

/** `GET /admin/overrides` filters as permission context: well-formed values only. */
function listContext(query: URLSearchParams): Readonly<Record<string, unknown>> {
  const flag = query.get('flag')
  const scope = query.get('scope')
  return {
    ...(flag !== null && isFlagName(flag) ? { flag } : {}),
    ...(scope !== null && OVERRIDE_SCOPES.some((item) => item === scope) ? { scope } : {}),
  }
}

/** A list answer in the framework's `ListResult` shape (what the screens page through). */
function page<T>(data: readonly T[], size: number, next: string | undefined): ListResult<T> {
  return {
    data: [...data],
    meta: {
      page: {
        size,
        hasMore: next !== undefined,
        ...(next === undefined ? {} : { nextCursor: next }),
      },
    },
  }
}

/** A 4xx the framework raised about the request itself (415, 413, malformed JSON). */
function isRequestError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const status = (error as { readonly status?: unknown }).status
  return typeof status === 'number' && status >= 400 && status < 500
}
