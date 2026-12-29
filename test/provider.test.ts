/**
 * The provider in a real booted Application (settings and flags at boot, memory store refused in
 * production, warnings, routes off, a custom path, the screens in the manifest, `features()`), and
 * the `features:purge` command.
 */
import { describe, expect, it } from 'vitest'
import { defineFlag } from '../src/define.ts'
import { Feature, features } from '../src/facade.ts'
import { FeatureFlags } from '../src/service.ts'
import { FeatureFlagsToken } from '../src/tokens.ts'
import { actor, type FlagsApp, flagsApp, newCheckout, TENANT_A, theme } from './helpers/app.ts'

type Command = { run(ctx: unknown): Promise<{ data: { removed: number; tenantPurged: boolean } }> }

function purgeOf(t: FlagsApp): {
  run: (
    flags?: Record<string, unknown>,
  ) => Promise<{ data: { removed: number; tenantPurged: boolean } }>
  lines: string[]
} {
  const command = t.app.commands.find((c) => c.name === 'features:purge') as Command | undefined
  if (command === undefined) throw new Error('features:purge is not registered')
  const lines: string[] = []
  const out = {
    success: (line: string) => lines.push(line),
    info: (line: string) => lines.push(line),
  }
  return { lines, run: (flags = {}) => command.run({ args: {}, flags, out }) }
}

describe('provider', () => {
  it('fails the boot on an invalid config or flag list, naming it', async () => {
    await expect(flagsApp({ settings: { permission: 'x.y' } })).rejects.toThrow(
      /permission must be one of/,
    )
    await expect(flagsApp({ flags: [newCheckout, newCheckout] })).rejects.toThrow(/declared twice/)
    await expect(flagsApp({ flags: [{ name: 'fake', kind: 'boolean' }] })).rejects.toThrow(
      /defineFlag results only/,
    )
  })

  it("refuses store 'memory' in production, and uses it in tests", async () => {
    for (const environment of ['production', 'staging', 'prod'])
      await expect(flagsApp({ settings: { store: 'memory' }, environment })).rejects.toThrow(
        /store 'memory' is for tests/,
      )
    const t = await flagsApp({ settings: { store: 'memory' }, tables: false })
    await t.as(undefined, async (flags) => {
      await flags.set(theme, { scope: 'global' }, 'blue')
      expect(await flags.value(theme)).toBe('blue')
    })
    expect(t.logger.messages('warn')).toEqual([])
  })

  it('binds the service; features() and Feature work inside the app only', async () => {
    const t = await flagsApp()
    expect(t.app.make(FeatureFlagsToken)).toBeInstanceOf(FeatureFlags)
    await t.app.run(async () => {
      expect(features()).toBe(t.app.make(FeatureFlagsToken))
      await Feature.activate(newCheckout, { scope: 'global' })
      expect(await Feature.active(newCheckout)).toBe(true)
      expect(await Feature.value(theme, { user: 1 })).toBe('control')
      expect(await Feature.is(theme, 'control')).toBe(true)
      expect(await Feature.explain(newCheckout)).toEqual({ value: true, source: 'global' })
      expect(await Feature.for({ user: 2 }).active(newCheckout)).toBe(true)
      expect(await Feature.forRequest({ user: { id: 3 } }).active(newCheckout)).toBe(true)
      await Feature.set(theme, { scope: 'global' }, 'green')
      await Feature.deactivate(newCheckout, { scope: 'global' })
      expect(await Feature.forget(theme, { scope: 'global' })).toBe(true)
    })
    expect(() => features()).toThrow()
  })

  it('says feature_flags_not_installed when the provider is missing', async () => {
    const t = await flagsApp()
    const { Application } = await import('@strutvane/framework')
    const bare = Application.configure({
      basePath: t.app.basePath,
      env: { APP_ENV: 'testing' },
    }).create()
    await expect(bare.run(async () => features())).rejects.toMatchObject({
      code: 'feature_flags_not_installed',
    })
  })

  it('warns when no flags are declared and when tables are missing', async () => {
    const none = await flagsApp({ flags: null })
    expect(none.logger.messages('warn')).toContain('feature-flags: no flags are declared')
    const missing = await flagsApp({ tenancy: true, tables: false })
    const tables = missing.logger.entries
      .filter(
        (e) => e.message === 'feature-flags: a table is not in the schema; flags resolve from code',
      )
      .map((e) => e.fields?.['table'])
    expect(tables).toEqual(['feature_flag_overrides', 'tenant_feature_flag_overrides'])
    const fine = await flagsApp()
    expect(fine.logger.messages('warn')).toEqual([])
    const open = await flagsApp({ permissions: null })
    expect(open.logger.messages('warn')).toContain(
      'feature-flags: no permission provider; every admin request is refused',
    )
  })

  it('serves no routes when routes is false, and moves them with path', async () => {
    const off = await flagsApp({ settings: { routes: false } })
    expect((await off.call('GET', '/api/_features', { actor: actor('1') })).status).toBe(404)
    const moved = await flagsApp({ settings: { path: '/api/_toggles' } })
    expect((await moved.call('GET', '/api/_toggles', { actor: actor('1') })).status).toBe(200)
    expect((await moved.call('GET', '/api/_features', { actor: actor('1') })).status).toBe(404)
  })

  it('caches one view per request (the client route resolves each flag once)', async () => {
    let calls = 0
    const counted = defineFlag('counted', {
      default: false,
      client: true,
      resolve: () => {
        calls += 1
        return undefined
      },
    })
    const t = await flagsApp({ flags: [counted] })
    await t.call('GET', '/api/_features', { actor: actor('1') })
    await t.call('GET', '/api/_features', { actor: actor('1') })
    expect(calls).toBe(2)
  })
})

describe('screens', () => {
  it('lists both screens in the manifest for a viewer, and none for others', async () => {
    const t = await flagsApp()
    const viewer = await t.json('GET', '/.well-known/strutvane.json', {
      actor: actor('v', ['viewer']),
    })
    const screens = viewer.body['screens'] as {
      id: string
      title: string
      list: { endpoint: string }
    }[]
    expect(screens.map((s) => s.id)).toEqual(['feature-flags', 'feature-flags.overrides'])
    expect(screens[0]?.title).toBe('Feature flags')
    expect(screens[1]?.list.endpoint).toBe('/api/_features/admin/overrides')
    const other = await t.json('GET', '/.well-known/strutvane.json', { actor: actor('o') })
    expect(other.body['screens']).toBeUndefined()
    const off = await flagsApp({ settings: { screens: false } })
    const hidden = await off.json('GET', '/.well-known/strutvane.json', {
      actor: actor('v', ['viewer']),
    })
    expect(hidden.body['screens']).toBeUndefined()
  })
})

describe('features:purge', () => {
  it('purges undeclared flags, the flags named, and the tenant given', async () => {
    const t = await flagsApp({ tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await flags.activate(newCheckout, { scope: 'tenant' })
      await flags.activate(newCheckout, { scope: 'global' })
    })
    const command = purgeOf(t)
    // With tenancy, --tenant is required: the same answer on every engine, nothing removed.
    for (const flags of [{}, { flag: 'new-checkout' }])
      await expect(command.run(flags)).rejects.toMatchObject({
        code: 'feature_flags_invalid_config',
        message: expect.stringContaining('--tenant=<id> is required'),
      })
    expect((await command.run({ tenant: TENANT_A })).data).toEqual({
      removed: 0,
      tenantPurged: true,
    })
    expect((await command.run({ flag: 'new-checkout', tenant: TENANT_A })).data).toEqual({
      removed: 2,
      tenantPurged: true,
    })
    expect(command.lines.at(-1)).toBe('Removed 2 overrides (global and the tenant’s).')
  })

  it('purges the global table alone without tenancy', async () => {
    const t = await flagsApp()
    await t.as(undefined, (flags) => flags.activate(newCheckout, { scope: 'global' }))
    expect((await purgeOf(t).run({ flag: 'new-checkout' })).data).toEqual({
      removed: 1,
      tenantPurged: false,
    })
  })

  it('refuses bad flags', async () => {
    const t = await flagsApp()
    const command = purgeOf(t)
    for (const flags of [
      { flag: '' },
      { flag: 'Bad Name' },
      { flag: true },
      { flag: Array.from({ length: 101 }, (_, i) => `f${i}`).join(',') },
      { tenant: 'not-a-uuid' },
      { tenant: TENANT_A },
    ])
      await expect(command.run(flags)).rejects.toMatchObject({
        code: 'feature_flags_invalid_config',
      })
  })
})
