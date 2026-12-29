/**
 * The amendments RFC-0034 was accepted with (hub#92, decision #163, §16): `tenantOverridable`,
 * locked global overrides, the default on a read error, the resolver's time budget, UUIDv7 ids in
 * URLs, and the boot warning for role wildcards. Each one on a booted Application with a real
 * database, through the service and through the HTTP API.
 */
import { uuidv7 } from '@strutvane/framework/core'
import { runWithTenant, sql } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { defineFlag } from '../src/define.ts'
import { FlagRegistry } from '../src/registry.ts'
import { FeatureFlags } from '../src/service.ts'
import { MemoryFeatureStore } from '../src/store/memory.ts'
import { MissingTableError } from '../src/store/types.ts'
import { RESOLVER_TIMEOUT_MS } from '../src/view.ts'
import {
  actor,
  type EngineName,
  flagsApp,
  MemoryLogger,
  newCheckout,
  serverOnly,
  TENANT_A,
  theme,
} from './helpers/app.ts'

const BASE = '/api/_features'
const platformEditor = actor('p1', ['editor'])
const tenantEditor = actor('t1', ['editor'], TENANT_A)

describe.each<EngineName>(['sqlite', 'pglite'])('tenantOverridable (%s)', (engine) => {
  it('refuses tenant-table overrides of other flags in code, and ignores stored ones', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      for (const target of [{ scope: 'tenant' as const }, { scope: 'user' as const, user: 7 }])
        await expect(flags.set(serverOnly, target, false)).rejects.toMatchObject({
          code: 'feature_flags_validation_failed',
          issues: [expect.objectContaining({ code: 'not_tenant_overridable' })],
        })
      // An overridable flag is fine.
      await flags.activate(newCheckout, { scope: 'tenant' })
    })
    // A row written behind the package's back (or before the flag stopped being overridable).
    await t.raw(
      sql`INSERT INTO tenant_feature_flag_overrides (id, tenant_id, flag, scope_type, scope_id, value, created_at, updated_at) VALUES ('01937e2a-0000-7000-8000-0000000000ff', ${TENANT_A}, 'server-only', 'tenant', '', 'false', ${new Date().toISOString()}, ${new Date().toISOString()})`,
    )
    await t.as(TENANT_A, async (flags) => {
      expect(await flags.explain(serverOnly, { user: 7 })).toEqual({
        value: true,
        source: 'default',
      })
      expect(await flags.explain(newCheckout)).toEqual({ value: true, source: 'tenant' })
    })
    // The admin list shows the ignored row as stale.
    const list = await t.json('GET', `${BASE}/admin/overrides?flag=server-only`, {
      actor: tenantEditor,
    })
    expect(list.body['data']).toEqual([
      expect.objectContaining({ flag: 'server-only', stale: true }),
    ])
  })

  it('lets a tenant admin change only overridable flags; the platform is not limited', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    const refused = await t.json('PUT', `${BASE}/admin/flags/server-only/overrides`, {
      actor: tenantEditor,
      body: { scope: 'tenant', value: false },
    })
    expect(refused.status).toBe(403)
    expect(refused.body['code']).toBe('feature_flags_forbidden')
    const clear = await t.call(
      'DELETE',
      `${BASE}/admin/flags/server-only/overrides?scope=user&id=1`,
      {
        actor: tenantEditor,
      },
    )
    expect(clear.status).toBe(403)
    const allowed = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantEditor,
      body: { scope: 'user', id: '1', value: true },
    })
    expect(allowed.status).toBe(200)
    const platform = await t.json('PUT', `${BASE}/admin/flags/server-only/overrides`, {
      actor: platformEditor,
      body: { scope: 'global', value: false },
    })
    expect(platform.status).toBe(200)
    expect(t.events.map((e) => e.type)).toEqual(['feature_flags.changed', 'feature_flags.changed'])
  })

  it('applies user overrides of every flag when tenancy is off', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      await flags.set(serverOnly, { scope: 'user', user: 7 }, false)
      expect(await flags.explain(serverOnly, { user: 7 })).toEqual({ value: false, source: 'user' })
    })
  })
})

describe.each<EngineName>(['sqlite', 'pglite'])('locked global overrides (%s)', (engine) => {
  it('a locked global override beats user, tenant and plan overrides; an unlocked one does not', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await flags.activate(newCheckout, { scope: 'tenant' })
      await flags.activate(newCheckout, { scope: 'user', user: 5 })
      await flags.activate(newCheckout, { scope: 'plan', plan: 'pro' })
      await flags.deactivate(newCheckout, { scope: 'global' })
      expect(await flags.explain(newCheckout, { user: 5 })).toEqual({
        value: true,
        source: 'user',
      })
      await flags.set(newCheckout, { scope: 'global' }, false, { locked: true })
      for (const scope of [{ user: 5 }, {}, { plan: 'pro' }])
        expect(await flags.explain(newCheckout, scope)).toEqual({ value: false, source: 'global' })
    })
  })

  it('locks only global overrides, and only from a platform request', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await expect(
        flags.set(newCheckout, { scope: 'plan', plan: 'pro' }, true, { locked: true }),
      ).rejects.toMatchObject({
        issues: [expect.objectContaining({ code: 'locked_not_allowed' })],
      })
      await expect(
        flags.set(newCheckout, { scope: 'global' }, true, { locked: 'yes' as unknown as boolean }),
      ).rejects.toMatchObject({ code: 'feature_flags_validation_failed' })
    })
    const tenantTry = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantEditor,
      body: { scope: 'global', value: false, locked: true },
    })
    expect(tenantTry.status).toBe(403)
    const wrongScope = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: platformEditor,
      body: { scope: 'plan', id: 'pro', value: false, locked: true },
    })
    expect(wrongScope.status).toBe(422)
    const locked = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: platformEditor,
      body: { scope: 'global', value: false, locked: true },
    })
    expect(locked.status).toBe(200)
    expect(locked.body['data']).toMatchObject({ scope: 'global', locked: true })
    // The tenant's own override no longer applies to its members.
    await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: tenantEditor,
      body: { scope: 'tenant', value: true },
    })
    const client = await t.json('GET', BASE, { actor: actor('m1', [], TENANT_A) })
    expect((client.body['data'] as Record<string, unknown>)['new-checkout']).toBe(false)
    expect(t.events.map((e) => (e.payload as { locked?: boolean }).locked)[0]).toBe(true)
  })
})

describe('store failures and time budgets', () => {
  const rolledOut = defineFlag('rolled-out', {
    default: false,
    rollout: { by: 'user', percent: 100 },
    resolve: () => true,
  })

  it('a read error gives the declared default only, never the resolver or the rollout', async () => {
    const t = await flagsApp({ flags: [rolledOut, newCheckout] })
    await t.as(undefined, async (flags) => {
      await flags.deactivate(rolledOut, { scope: 'global' })
      expect(await flags.value(rolledOut, { user: 1 })).toBe(false)
    })
    // The table is in the schema but the database can't serve it (a lost table, a dead link).
    await t.raw(sql`DROP TABLE feature_flag_overrides`)
    await t.as(undefined, async (flags) => {
      expect(await flags.explain(rolledOut, { user: 1 })).toEqual({
        value: false,
        source: 'default',
      })
    })
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: overrides could not be read; flags use their defaults',
    )
    // The admin API answers 503, by error name only.
    const res = await t.json('GET', `${BASE}/admin/overrides`, { actor: platformEditor })
    expect(res.status).toBe(503)
  })

  it('skips a flag resolver that takes longer than its budget', async () => {
    const slow = defineFlag('slow', {
      variants: ['a', 'b'],
      default: 'a',
      resolve: () => new Promise<'b'>((resolve) => setTimeout(() => resolve('b'), 2_000).unref()),
    })
    const t = await flagsApp({ flags: [slow] })
    const started = Date.now()
    await t.as(undefined, async (flags) => {
      expect(await flags.explain(slow)).toEqual({ value: 'a', source: 'default' })
    })
    expect(Date.now() - started).toBeLessThan(1_500)
    expect(RESOLVER_TIMEOUT_MS).toBe(250)
    expect(t.logger.messages('warn')).toContain('feature-flags: a flag resolver took too long')
  })
})

describe('UUIDv7 override ids', () => {
  it('serves overrides by their UUIDv7 id only; integers and other spellings are 404 / 400', async () => {
    const t = await flagsApp()
    const put = await t.json('PUT', `${BASE}/admin/flags/checkout-theme/overrides`, {
      actor: platformEditor,
      body: { scope: 'global', value: 'blue' },
    })
    const id = (put.body['data'] as { id: string }).id
    expect(
      (await t.json('GET', `${BASE}/admin/overrides/${id}`, { actor: platformEditor })).status,
    ).toBe(200)
    for (const other of ['1', id.toUpperCase(), `${id}x`])
      expect(
        (await t.json('GET', `${BASE}/admin/overrides/${other}`, { actor: platformEditor })).status,
      ).toBe(404)
    expect(
      (await t.json('GET', `${BASE}/admin/overrides?cursor=1`, { actor: platformEditor })).status,
    ).toBe(400)
    expect(theme.name).toBe('checkout-theme')
  })
})

describe('role wildcards at boot', () => {
  const warning = 'feature-flags: role wildcards can reach the feature flag permissions'

  it('warns when auth’s wildcardExclude misses the permissions’ resource', async () => {
    const t = await flagsApp({ config: { auth: { wildcardExclude: ['user'] } } })
    const entry = t.logger.entries.find((e) => e.message === warning)
    expect(entry?.fields).toMatchObject({ resources: ['feature_flags'] })
  })

  it('is quiet when the resource is excluded, or without an auth config', async () => {
    const excluded = await flagsApp({
      config: { auth: { wildcardExclude: ['user', 'feature_flags'] } },
    })
    expect(excluded.logger.messages('warn')).not.toContain(warning)
    const none = await flagsApp()
    expect(none.logger.messages('warn')).not.toContain(warning)
  })

  it('checks the configured permission names', async () => {
    const t = await flagsApp({
      settings: { permissions: { view: 'flags.view', update: 'flags.update' } },
      config: { auth: { wildcardExclude: ['feature_flags'] } },
    })
    expect(t.logger.entries.find((e) => e.message === warning)?.fields).toMatchObject({
      resources: ['flags'],
    })
  })
})

describe('security review follow-ups', () => {
  const killed = defineFlag('killed', {
    default: false,
    tenantOverridable: true,
    rollout: { by: 'user', percent: 100 },
  })

  /** A memory store whose tenant table is missing (tenancy turned on after install). */
  class NoTenantTable extends MemoryFeatureStore {
    override load(...args: Parameters<MemoryFeatureStore['load']>) {
      return args[0].table === 'tenant'
        ? Promise.reject(new MissingTableError('tenant_feature_flag_overrides'))
        : super.load(...args)
    }
  }

  it('keeps a locked global override when only the tenant table is missing', async () => {
    const logger = new MemoryLogger()
    const store = new NoTenantTable({ now: () => 0, ids: uuidv7 })
    const flags = new FeatureFlags({
      registry: new FlagRegistry([killed]),
      store,
      tenancy: true,
      plans: null,
      logger,
      now: () => 0,
      ids: uuidv7,
    })
    await flags.set(killed, { scope: 'global' }, false, { locked: true })
    await runWithTenant(TENANT_A, async () => {
      expect(await flags.explain(killed, { user: 1 })).toEqual({ value: false, source: 'global' })
    })
    expect(logger.messages('warn')).toContain(
      'feature-flags: a table is missing; flags resolve from code',
    )
  })

  it('keeps the lock when a later global write does not name it; unlocking is explicit', async () => {
    const t = await flagsApp({ tenancy: true })
    await t.as(undefined, async (flags) => {
      await flags.set(newCheckout, { scope: 'global' }, false, { locked: true })
      const again = await flags.deactivate(newCheckout, { scope: 'global' })
      expect(again.changed).toBe(false)
      expect(again.record.locked).toBe(true)
    })
    const put = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: platformEditor,
      body: { scope: 'global', value: true },
    })
    expect(put.body['data']).toMatchObject({ value: true, locked: true })
    const unlock = await t.json('PUT', `${BASE}/admin/flags/new-checkout/overrides`, {
      actor: platformEditor,
      body: { scope: 'global', value: true, locked: false },
    })
    expect(unlock.body['data']).toMatchObject({ locked: false })
  })

  it('resolves a view’s flags in parallel: slow resolvers cost one budget, not one each', async () => {
    const hang = () => new Promise<boolean>(() => undefined)
    const slow = Array.from({ length: 6 }, (_, i) =>
      defineFlag(`slow-${i}`, { default: false, client: true, resolve: hang }),
    )
    const t = await flagsApp({ flags: slow })
    const started = Date.now()
    const res = await t.json('GET', BASE, { actor: actor('m1') })
    expect(res.status).toBe(200)
    // Six in a row would take 1.5 s.
    expect(Date.now() - started).toBeLessThan(1_200)
  })

  it('refuses a write when the app’s id generator does not make UUIDv7 ids', async () => {
    const t = await flagsApp({ ids: () => 'not-a-uuid' })
    await t.as(undefined, async (flags) => {
      await expect(flags.activate(newCheckout, { scope: 'global' })).rejects.toMatchObject({
        code: 'feature_flags_invalid_config',
      })
    })
  })

  it('shows a global-table user row stale once tenancy is on (resolution ignores it)', async () => {
    const t = await flagsApp({ tenancy: true })
    const now = new Date().toISOString()
    await t.raw(
      sql`INSERT INTO feature_flag_overrides (id, flag, scope_type, scope_id, value, locked, created_at, updated_at) VALUES ('01937e2a-0000-7000-8000-0000000000ee', 'new-checkout', 'user', '9', 'true', ${false}, ${now}, ${now})`,
    )
    const list = await t.json('GET', `${BASE}/admin/overrides`, { actor: platformEditor })
    expect(list.body['data']).toEqual([expect.objectContaining({ scope: 'user', stale: true })])
  })
})
