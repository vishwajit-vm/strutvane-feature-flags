/**
 * Tenant isolation of overrides on PostgreSQL (PGlite) as a non-owner runtime role: row-level
 * security (ADR-0007) is the second lock behind the ORM's tenant scope, so even SQL that forgets
 * the tenant, or names another one, reads and writes nothing outside the transaction's tenant.
 */
import { runWithoutTenant, sql, unsafeRaw } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actor, flagsApp, newCheckout, TENANT_A, TENANT_B, theme } from './helpers/app.ts'

describe('row-level security (PGlite, runtime role)', () => {
  it('keeps overrides per tenant through the service and the API', async () => {
    const t = await flagsApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    const who = await t.connection.run(sql`SELECT current_user AS u`)
    expect(who.rows[0]?.['u']).toBe('app_runtime')
    await t.as(TENANT_A, async (flags) => {
      await flags.activate(newCheckout, { scope: 'tenant' })
      await flags.set(theme, { scope: 'user', user: 'u1' }, 'blue')
    })
    await t.as(undefined, (flags) => flags.set(theme, { scope: 'global' }, 'green'))
    await t.as(TENANT_B, async (flags) => {
      expect(await flags.active(newCheckout)).toBe(false)
      expect(await flags.explain(theme, { user: 'u1' })).toEqual({
        value: 'green',
        source: 'global',
      })
    })
    const list = await t.json('GET', '/api/_features/admin/overrides', {
      actor: actor('b', ['viewer'], TENANT_B),
    })
    expect(list.body['data']).toEqual([])
    const mine = await t.json('GET', '/api/_features/admin/overrides', {
      actor: actor('a', ['viewer'], TENANT_A),
    })
    expect((mine.body['data'] as unknown[]).length).toBe(2)
  })

  it('hides tenant rows from SQL that names no tenant, and refuses writes into another tenant', async () => {
    const t = await flagsApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
    await t.as(TENANT_A, (flags) => flags.activate(newCheckout, { scope: 'tenant' }))
    const run = (statement: ReturnType<typeof sql>, tenantId?: string) =>
      t.app.run(() =>
        runWithoutTenant('attack test', () =>
          t.connection.run(
            unsafeRaw('attack test', statement),
            tenantId === undefined ? {} : { tenantId },
          ),
        ),
      )
    const count = async (tenantId?: string): Promise<number> =>
      Number(
        (await run(sql`SELECT COUNT(*) AS n FROM tenant_feature_flag_overrides`, tenantId))
          .rows[0]?.['n'],
      )
    // RLS would show the runtime role no rows without a tenant, so framework 0.8 refuses the
    // statement instead of answering 0 (framework#188).
    await expect(count()).rejects.toMatchObject({ code: 'tenant_bypass_blocked_by_rls' })
    expect(await count(TENANT_A)).toBe(1)
    expect(await count(TENANT_B)).toBe(0)
    await expect(
      run(
        sql`INSERT INTO tenant_feature_flag_overrides (tenant_id, flag, scope_type, scope_id, value) VALUES (${TENANT_A}, 'new-checkout', 'user', 'x', 'true')`,
        TENANT_B,
      ),
    ).rejects.toThrow()
    await expect(
      run(sql`UPDATE tenant_feature_flag_overrides SET value = 'false'`, TENANT_B),
    ).resolves.toMatchObject({ rowsAffected: 0 })
    await expect(
      run(sql`DELETE FROM tenant_feature_flag_overrides`, TENANT_B),
    ).resolves.toMatchObject({ rowsAffected: 0 })
    await t.as(TENANT_A, async (flags) => {
      expect(await flags.active(newCheckout)).toBe(true)
    })
  })
})

describe('tenant scope on every engine', () => {
  for (const engine of ['sqlite', 'pglite'] as const)
    it(`a store place pinned to one tenant never reads another (${engine})`, async () => {
      const t = await flagsApp({ engine, tenancy: true })
      await t.as(TENANT_A, (flags) => flags.activate(newCheckout, { scope: 'tenant' }))
      await t.as(TENANT_B, async (flags) => {
        const page = await flags.overrides({ table: 'tenant', tenant: TENANT_B }, { limit: 50 })
        expect(page.data).toEqual([])
        // Asking for another tenant's place from inside a tenant is refused, not answered.
        await expect(
          flags.overrides({ table: 'tenant', tenant: TENANT_A }, { limit: 50 }),
        ).rejects.toMatchObject({ code: 'feature_flags_tenant_mismatch' })
      })
    })
})
