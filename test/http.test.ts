/**
 * The JSON API, attack-style: deny by default, no enumeration, the request's area only, client
 * flags only to the browser, strict input, and problems in the RFC 9457 shape.
 */
import { runWithTenant } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { OVERRIDE_ID } from '../src/names.ts'
import {
  actor,
  flagsApp,
  newCheckout,
  RolePermissions,
  TENANT_A,
  TENANT_B,
  theme,
} from './helpers/app.ts'

const BASE = '/api/_features'
const viewer = actor('v1', ['viewer'])
const editor = actor('e1', ['editor'])
const stranger = actor('s1', [])

describe('client flags', () => {
  it('serves only client flags, for the signed-in user, never server-only ones', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      await flags.set(theme, { scope: 'user', user: 's1' }, 'green')
      await flags.deactivate('server-only', { scope: 'global' })
    })
    const res = await t.json('GET', BASE, { actor: stranger })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: { 'checkout-theme': 'green', 'new-checkout': false } })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(JSON.stringify(res.body)).not.toContain('server-only')
    expect(JSON.stringify(res.body)).not.toContain('rolled')
  })

  it('refuses guests unless clientGuests, and then answers globally', async () => {
    const t = await flagsApp()
    expect((await t.json('GET', BASE)).status).toBe(401)
    const open = await flagsApp({ settings: { clientGuests: true } })
    await open.as(undefined, (flags) => flags.activate(newCheckout, { scope: 'global' }))
    expect((await open.json('GET', BASE)).body).toEqual({
      data: { 'checkout-theme': 'control', 'new-checkout': true },
    })
  })

  it('answers guests globally even on a tenant’s request: no tenant overrides, no plan', async () => {
    let asked = 0
    const t = await flagsApp({
      tenancy: true,
      settings: { clientGuests: true },
      planResolver: async () => {
        asked += 1
        return 'pro'
      },
    })
    await t.as(TENANT_A, (flags) => flags.activate(newCheckout, { scope: 'tenant' }))
    await t.as(undefined, (flags) => flags.set(theme, { scope: 'plan', plan: 'pro' }, 'blue'))
    const guest = await t.app.run(() =>
      runWithTenant(TENANT_A, () =>
        t.app.handle(new Request('http://localhost/api/_features'), {
          testing: { withoutCsrf: true },
        }),
      ),
    )
    expect(await guest.json()).toEqual({
      data: { 'checkout-theme': 'control', 'new-checkout': false },
    })
    expect(asked).toBe(0)
  })

  it('answers a user whose id overrides cannot hold without a user, instead of failing', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      await flags.set(theme, { scope: 'user', user: 'google-oauth2|123' }, 'blue')
    })
    const oidc = await t.json('GET', BASE, { actor: actor('google-oauth2|123') })
    expect((oidc.body['data'] as Record<string, unknown>)['checkout-theme']).toBe('blue')
    const odd = await t.json('GET', BASE, { actor: actor('someone@example.com') })
    expect(odd.status).toBe(200)
    expect((odd.body['data'] as Record<string, unknown>)['checkout-theme']).toBe('control')
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: a signed-in user id has a shape user overrides cannot hold; answering without a user',
    )
  })

  it('refuses query parameters', async () => {
    const t = await flagsApp()
    const res = await t.json('GET', `${BASE}?user=other`, { actor: stranger })
    expect(res.status).toBe(400)
    expect(res.body['code']).toBe('feature_flags_invalid_query')
  })

  it('answers the request tenant’s overrides to its members', async () => {
    const t = await flagsApp({ tenancy: true })
    await t.as(TENANT_A, (flags) => flags.activate(newCheckout, { scope: 'tenant' }))
    const a = await t.json('GET', BASE, { actor: actor('m1', [], TENANT_A) })
    const b = await t.json('GET', BASE, { actor: actor('m2', [], TENANT_B) })
    expect((a.body['data'] as Record<string, unknown>)['new-checkout']).toBe(true)
    expect((b.body['data'] as Record<string, unknown>)['new-checkout']).toBe(false)
  })
})

describe('admin: deny by default', () => {
  const routes: readonly [string, string, unknown?][] = [
    ['GET', `${BASE}/admin/flags`],
    ['GET', `${BASE}/admin/flags/new-checkout`],
    ['GET', `${BASE}/admin/flags/does-not-exist`],
    ['GET', `${BASE}/admin/overrides`],
    ['GET', `${BASE}/admin/overrides/1`],
    ['PUT', `${BASE}/admin/flags/new-checkout/overrides`, { scope: 'global', value: true }],
    ['PUT', `${BASE}/admin/flags/does-not-exist/overrides`, { scope: 'global', value: true }],
    ['DELETE', `${BASE}/admin/flags/new-checkout/overrides?scope=global`],
  ]

  it.each(routes)(
    '%s %s: 401 for guests, 403 alike for a caller without the permission',
    async (method, path, body) => {
      const t = await flagsApp()
      const guest = await t.json(method, path, body === undefined ? {} : { body })
      expect(guest.status).toBe(401)
      expect(guest.body['code']).toBe('feature_flags_unauthenticated')
      const denied = await t.json(method, path, {
        actor: stranger,
        ...(body === undefined ? {} : { body }),
      })
      expect(denied.status).toBe(403)
      expect(denied.body).toMatchObject({ code: 'feature_flags_forbidden', type: 'about:blank' })
    },
  )

  it('refuses everyone when no permission provider is bound', async () => {
    const t = await flagsApp({ permissions: null })
    expect((await t.json('GET', `${BASE}/admin/flags`, { actor: editor })).status).toBe(403)
  })

  it('refuses when the provider throws or answers anything but an explicit allow', async () => {
    const throwing = await flagsApp({
      permissions: {
        can: async () => {
          throw new Error('policy store down')
        },
        filterFor: async () => {
          throw new Error('unused')
        },
      },
    })
    expect((await throwing.json('GET', `${BASE}/admin/flags`, { actor: editor })).status).toBe(403)
    expect(throwing.logger.messages('warn')).toContain(
      'feature-flags: a permission check failed; refused',
    )
    const sloppy = await flagsApp({
      permissions: {
        can: async () => ({ allowed: 'yes' }) as never,
        filterFor: async () => {
          throw new Error('unused')
        },
      },
    })
    expect((await sloppy.json('GET', `${BASE}/admin/flags`, { actor: editor })).status).toBe(403)
  })

  it('a viewer reads but cannot change', async () => {
    const t = await flagsApp()
    expect((await t.json('GET', `${BASE}/admin/flags`, { actor: viewer })).status).toBe(200)
    const put = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: viewer,
      body: { scope: 'global', value: true },
    })
    expect(put.status).toBe(403)
  })

  it('passes the override list filters to the permission check', async () => {
    const permissions = new RolePermissions()
    const t = await flagsApp({ permissions })
    await t.json('GET', `${BASE}/admin/overrides?flag=new-checkout&scope=plan`, { actor: viewer })
    await t.json('GET', `${BASE}/admin/overrides?flag=BAD&scope=team`, { actor: viewer })
    await t.json('GET', `${BASE}/admin/flags/new-checkout`, { actor: viewer })
    expect(permissions.seen.map((c) => c.context)).toEqual([
      { flag: 'new-checkout', scope: 'plan' },
      {},
      { flag: 'new-checkout' },
    ])
  })

  it('passes the flag and scope to the permission check', async () => {
    const permissions = new RolePermissions()
    const t = await flagsApp({ permissions })
    const planEditor = actor('p1', ['plan-editor'])
    const plan = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: planEditor,
      body: { scope: 'plan', id: 'pro', value: 'blue' },
    })
    expect(plan.status).toBe(200)
    const global = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: planEditor,
      body: { scope: 'global', value: 'blue' },
    })
    expect(global.status).toBe(403)
    expect(permissions.seen.filter((c) => c.permission === 'feature_flags.update')).toEqual([
      {
        actor: 'p1',
        permission: 'feature_flags.update',
        context: { flag: 'checkout-theme', scope: 'plan' },
      },
      {
        actor: 'p1',
        permission: 'feature_flags.update',
        context: { flag: 'checkout-theme', scope: 'global' },
      },
    ])
  })
})

describe('admin: flags', () => {
  it('lists declared flags by name with paging, never salts or resolvers', async () => {
    const t = await flagsApp()
    const first = await t.json('GET', `${BASE}/admin/flags?limit=2`, { actor: viewer })
    expect(first.status).toBe(200)
    const data = first.body['data'] as Record<string, unknown>[]
    expect(data.map((f) => f['name'])).toEqual(['checkout-theme', 'new-checkout'])
    const meta = first.body['meta'] as { page: { nextCursor: string; hasMore: boolean } }
    expect(meta.page).toEqual({ size: 2, hasMore: true, nextCursor: 'new-checkout' })
    const second = await t.json(
      'GET',
      `${BASE}/admin/flags?limit=2&cursor=${meta.page.nextCursor}`,
      {
        actor: viewer,
      },
    )
    expect((second.body['data'] as Record<string, unknown>[]).map((f) => f['name'])).toEqual([
      'rolled',
      'server-only',
    ])
    expect((second.body['meta'] as { page: unknown }).page).toEqual({ size: 2, hasMore: false })
    const rolled = await t.json('GET', `${BASE}/admin/flags/rolled`, { actor: viewer })
    expect(rolled.body['data']).toEqual({
      name: 'rolled',
      kind: 'boolean',
      variants: [],
      default: false,
      client: false,
      tenantOverridable: false,
      description: null,
      rollout: { by: 'user', percent: 50 },
      resolver: false,
      // No override yet: the time the app booted (the screen needs a time on every row).
      updatedAt: '2026-12-28T10:00:00.000Z',
    })
    expect(JSON.stringify(rolled.body)).not.toContain('salt')
    const search = await t.json('GET', `${BASE}/admin/flags?q=new`, { actor: viewer })
    expect((search.body['data'] as unknown[]).length).toBe(1)
  })

  it('answers the same 404 for an undeclared and a malformed name', async () => {
    const t = await flagsApp()
    for (const name of ['nope', 'NOPE', '..%2f..', 'a'.repeat(300)]) {
      const res = await t.json('GET', `${BASE}/admin/flags/${name}`, { actor: viewer })
      expect(res.status).toBe(404)
      expect(res.body['code']).toBe('feature_flags_not_found')
    }
  })

  it('refuses bad list parameters', async () => {
    const t = await flagsApp()
    for (const query of [
      'limit=0',
      'limit=101',
      'limit=x',
      'q=%27%20OR',
      'cursor=..',
      'other=1',
      'q=a&q=b',
    ])
      expect((await t.json('GET', `${BASE}/admin/flags?${query}`, { actor: viewer })).status).toBe(
        400,
      )
  })
})

describe('admin: overrides', () => {
  it('sets, lists, shows and clears overrides (platform, no tenancy)', async () => {
    const t = await flagsApp()
    const put = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'user', id: 42, value: 'blue' },
    })
    expect(put.status).toBe(200)
    expect(put.body['data']).toMatchObject({
      flag: 'checkout-theme',
      scope: 'user',
      scopeId: '42',
      value: 'blue',
      stale: false,
    })
    expect(put.body['meta']).toEqual({ previous: null, changed: true })
    const again = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'user', id: '42', value: 'green' },
    })
    expect(again.body['meta']).toEqual({ previous: 'blue', changed: true })
    // The same value again: nothing is written and no event is emitted.
    const same = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'user', id: '42', value: 'green' },
    })
    expect(same.body['meta']).toEqual({ previous: 'green', changed: false })
    // Framework 0.7 stamps rows from the app clock (RFC-0042 E2), 0.5/0.6 from the system clock:
    // moving the fake clock keeps the stamp away from the boot time on both.
    t.clock.advance(60_000)
    const globalPut = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: editor,
      body: { scope: 'global', value: true },
    })
    // A flag row's time is its newest override's (the ORM stamps it), not the boot time.
    const flagRow = await t.json('GET', `${BASE}/admin/flags/new-checkout`, { actor: viewer })
    const stamped = (globalPut.body['data'] as { updatedAt: string }).updatedAt
    expect(stamped).not.toBe('2026-12-28T10:00:00.000Z')
    expect((flagRow.body['data'] as { updatedAt: string }).updatedAt).toBe(stamped)
    const list = await t.json('GET', `${BASE}/admin/overrides`, { actor: viewer })
    const rows = list.body['data'] as Record<string, unknown>[]
    expect(rows.map((r) => r['flag'])).toEqual(['new-checkout', 'checkout-theme'])
    expect(rows[0]).toMatchObject({ scope: 'global', scopeId: null, value: true })
    const filtered = await t.json('GET', `${BASE}/admin/overrides?flag=checkout-theme&scope=user`, {
      actor: viewer,
    })
    expect((filtered.body['data'] as unknown[]).length).toBe(1)
    const id = String((rows[1] as { id: string }).id)
    expect(id).toMatch(OVERRIDE_ID)
    const shown = await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: viewer })
    expect(shown.body['data']).toMatchObject({ flag: 'checkout-theme', value: 'green' })
    const cleared = await t.call(
      'DELETE',
      `${BASE}/admin/flags/checkout-theme/overrides?scope=user&id=42`,
      {
        actor: editor,
      },
    )
    expect(cleared.status).toBe(204)
    const twice = await t.call(
      'DELETE',
      `${BASE}/admin/flags/checkout-theme/overrides?scope=user&id=42`,
      {
        actor: editor,
      },
    )
    expect(twice.status).toBe(204)
    expect((await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: viewer })).status).toBe(
      404,
    )
    expect(t.events.map((e) => e.type)).toEqual([
      'feature_flags.changed',
      'feature_flags.changed',
      'feature_flags.changed',
      'feature_flags.cleared',
    ])
  })

  it('pages overrides newest first by id', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      for (let user = 1; user <= 5; user += 1)
        await flags.activate(newCheckout, { scope: 'user', user })
    })
    const first = await t.json('GET', `${BASE}/admin/overrides?limit=2`, { actor: viewer })
    const page = (first.body['meta'] as { page: { nextCursor: string } }).page
    expect((first.body['data'] as { scopeId: string }[]).map((r) => r.scopeId)).toEqual(['5', '4'])
    const next = await t.json('GET', `${BASE}/admin/overrides?limit=2&cursor=${page.nextCursor}`, {
      actor: viewer,
    })
    expect((next.body['data'] as { scopeId: string }[]).map((r) => r.scopeId)).toEqual(['3', '2'])
  })

  it('validates the body with every issue, never echoing input', async () => {
    const t = await flagsApp()
    const res = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: editor,
      body: { scope: '<script>', value: { x: 1 }, extra: 'drop table' },
    })
    expect(res.status).toBe(422)
    expect(res.body['code']).toBe('feature_flags_validation_failed')
    const fields = (res.body['issues'] as { field: string }[]).map((i) => i.field).sort()
    // Unknown keys are one issue at the body: their names are input and never echoed.
    expect(fields).toEqual(['', 'scope', 'value'])
    expect(JSON.stringify(res.body)).not.toContain('<script>')
    expect(JSON.stringify(res.body)).not.toContain('drop table')
    expect(JSON.stringify(res.body)).not.toContain('extra')
    const wrongValue = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'global', value: 'purple' },
    })
    expect(wrongValue.status).toBe(422)
    const idOnGlobal = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'global', id: 'x', value: 'blue' },
    })
    expect(idOnGlobal.status).toBe(422)
    const noUser = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: editor,
      body: { scope: 'user', value: 'blue' },
    })
    expect(noUser.status).toBe(422)
    for (const raw of ['[]', '"x"', 'null', '1'])
      expect(
        (
          await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
            actor: editor,
            raw,
          })
        ).status,
      ).toBe(422)
  })

  it('checks the permission before revealing whether a flag exists', async () => {
    const t = await flagsApp()
    const body = { scope: 'global', value: true }
    const known = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: viewer,
      body,
    })
    const unknown = await t.json('PUT', `${BASE}/admin/flags/secret-launch/overrides`, {
      actor: viewer,
      body,
    })
    expect([known.status, unknown.status]).toEqual([403, 403])
    expect(known.body).toEqual(unknown.body)
    const missing = await t.json('PUT', `${BASE}/admin/flags/secret-launch/overrides`, {
      actor: editor,
      body,
    })
    expect(missing.status).toBe(404)
  })

  it('answers 404 for a malformed or missing override id', async () => {
    const t = await flagsApp()
    for (const id of ['0', '-1', 'abc', '1e3', '99999999999999999999', '7'])
      expect((await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: viewer })).status).toBe(
        404,
      )
  })

  it('answers 503 (logged by name) when the tables are missing', async () => {
    const t = await flagsApp({ tables: false })
    const res = await t.json('GET', `${BASE}/admin/overrides`, { actor: viewer })
    expect(res.status).toBe(503)
    expect(res.body['code']).toBe('feature_flags_unavailable')
    expect(t.logger.messages('warn')).toContain('feature-flags: a request failed')
  })
})

describe('admin: tenancy areas', () => {
  const tenantAdmin = actor('ta', ['editor'], TENANT_A)
  const otherAdmin = actor('tb', ['editor'], TENANT_B)
  const platformAdmin = actor('pa', ['editor'])

  it('a tenant admin changes only their tenant and its users; never global or plan', async () => {
    const t = await flagsApp({ tenancy: true })
    const team = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantAdmin,
      body: { scope: 'tenant', value: true },
    })
    expect(team.status).toBe(200)
    const user = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantAdmin,
      body: { scope: 'user', id: 'u1', value: false },
    })
    expect(user.status).toBe(200)
    for (const body of [
      { scope: 'global', value: true },
      { scope: 'plan', id: 'pro', value: true },
    ])
      expect(
        (
          await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
            actor: tenantAdmin,
            body,
          })
        ).status,
      ).toBe(403)
    // The tenant comes from the request, never from input: an id on a tenant override is refused.
    const named = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantAdmin,
      body: { scope: 'tenant', id: TENANT_B, value: true },
    })
    expect(named.status).toBe(422)
    await t.as(TENANT_B, async (flags) => {
      expect(await flags.active(newCheckout)).toBe(false)
    })
  })

  it('a tenant sees only its own overrides; another tenant’s id is the same 404', async () => {
    const t = await flagsApp({ tenancy: true })
    const created = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantAdmin,
      body: { scope: 'tenant', value: true },
    })
    const id = String((created.body['data'] as { id: number }).id)
    expect(
      (await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: tenantAdmin })).status,
    ).toBe(200)
    expect(
      (await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: otherAdmin })).status,
    ).toBe(404)
    expect(
      (await t.json('GET', `${BASE}/admin/overrides`, { actor: otherAdmin })).body['data'],
    ).toEqual([])
    // A platform admin sees the global table only.
    expect(
      (await t.json('GET', `${BASE}/admin/overrides`, { actor: platformAdmin })).body['data'],
    ).toEqual([])
    const deleted = await t.call(
      'DELETE',
      `${BASE}/admin/flags/new-checkout/overrides?scope=tenant`,
      {
        actor: otherAdmin,
      },
    )
    expect(deleted.status).toBe(204)
    await t.as(TENANT_A, async (flags) => {
      expect(await flags.active(newCheckout)).toBe(true)
    })
  })

  it('a platform admin changes global and plan overrides, not tenant or per-tenant user ones', async () => {
    const t = await flagsApp({ tenancy: true })
    expect(
      (
        await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
          actor: platformAdmin,
          body: { scope: 'global', value: true },
        })
      ).status,
    ).toBe(200)
    for (const body of [
      { scope: 'tenant', value: true },
      { scope: 'user', id: 'u1', value: true },
    ])
      expect(
        (
          await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
            actor: platformAdmin,
            body,
          })
        ).status,
      ).toBe(403)
  })

  it('a tenant-bound actor outside a tenant reaches nothing', async () => {
    const t = await flagsApp({ tenancy: false })
    const res = await t.json('GET', `${BASE}/admin/overrides`, { actor: tenantAdmin })
    expect(res.status).toBe(403)
    expect(res.body['code']).toBe('feature_flags_tenant_required')
  })
})
