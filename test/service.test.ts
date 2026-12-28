/**
 * The service against real engines: resolution order, overrides per scope, events, tenant guard,
 * per-request caching, purge, and failing to code when the store fails.
 */
import { describe, expect, it } from 'vitest'
import { defineFlag } from '../src/define.ts'
import { FeatureFlagsError } from '../src/errors.ts'
import { OVERRIDE_ID } from '../src/names.ts'
import { bucketOf } from '../src/rollout.ts'
import {
  type EngineName,
  flagsApp,
  newCheckout,
  rolled,
  serverOnly,
  TENANT_A,
  TENANT_B,
  theme,
} from './helpers/app.ts'

const engines: readonly EngineName[] = ['sqlite', 'pglite']

describe.each(engines)('resolution (%s)', (engine) => {
  it('answers the default without overrides, and each override in its scope', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      expect(await flags.active(newCheckout)).toBe(false)
      expect(await flags.value(theme)).toBe('control')
      expect(await flags.active(serverOnly)).toBe(true)
      await flags.activate(newCheckout, { scope: 'global' })
      expect(await flags.active(newCheckout)).toBe(true)
      expect(await flags.explain(newCheckout)).toEqual({ value: true, source: 'global' })
      await flags.deactivate(newCheckout, { scope: 'user', user: 7 })
      expect(await flags.active(newCheckout, { user: '7' })).toBe(false)
      expect(await flags.active(newCheckout, { user: 8 })).toBe(true)
      await flags.set(theme, { scope: 'plan', plan: 'pro' }, 'blue')
      expect(await flags.value(theme, { plan: 'pro' })).toBe('blue')
      expect(await flags.value(theme, { plan: 'free' })).toBe('control')
      expect(await flags.explain(theme, { plan: 'pro', user: 1 })).toEqual({
        value: 'blue',
        source: 'plan',
      })
    })
  })

  it('orders user over tenant over plan over global (tenancy)', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await flags.set(theme, { scope: 'global' }, 'green')
      expect(await flags.explain(theme, { plan: 'pro' })).toEqual({
        value: 'green',
        source: 'global',
      })
      await flags.set(theme, { scope: 'plan', plan: 'pro' }, 'blue')
      expect((await flags.explain(theme, { plan: 'pro' })).source).toBe('plan')
      await flags.set(theme, { scope: 'tenant' }, 'control')
      expect(await flags.explain(theme, { plan: 'pro' })).toEqual({
        value: 'control',
        source: 'tenant',
      })
      await flags.set(theme, { scope: 'user', user: 'u1' }, 'green')
      expect(await flags.explain(theme, { plan: 'pro', user: 'u1' })).toEqual({
        value: 'green',
        source: 'user',
      })
      expect((await flags.explain(theme, { plan: 'pro', user: 'u2' })).source).toBe('tenant')
    })
    // Tenant B sees the global and plan overrides, never tenant A's.
    await t.as(TENANT_B, async (flags) => {
      expect(await flags.explain(theme, { plan: 'pro', user: 'u1' })).toEqual({
        value: 'blue',
        source: 'plan',
      })
    })
  })

  it('updates an existing override in place and reports the previous value', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      const first = await flags.set(theme, { scope: 'global' }, 'blue')
      expect(first.previous).toBeUndefined()
      const second = await flags.set(theme, { scope: 'global' }, 'green')
      expect(second.previous).toBe('blue')
      expect(second.record.id).toBe(first.record.id)
      expect(await flags.forget(theme, { scope: 'global' })).toBe(true)
      expect(await flags.forget(theme, { scope: 'global' })).toBe(false)
      expect(await flags.value(theme)).toBe('control')
    })
    const rows = await t.raw(sqlCount())
    expect(Number(rows[0]?.['n'])).toBe(0)
  })

  it('keeps one override when two writers set the same new key at once', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      const results = await Promise.allSettled([
        flags.set(theme, { scope: 'user', user: 'race' }, 'blue'),
        flags.set(theme, { scope: 'user', user: 'race' }, 'green'),
        flags.set(theme, { scope: 'user', user: 'race' }, 'blue'),
      ])
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
      expect(['blue', 'green']).toContain(await flags.value(theme, { user: 'race' }))
    })
    const rows = await t.raw(sqlCount())
    expect(Number(rows[0]?.['n'])).toBe(1)
  })

  it('purges in batches beyond one page of rows', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      for (let user = 0; user < 520; user += 1)
        await flags.activate(newCheckout, { scope: 'user', user })
    })
    await t.raw(sqlRename('new-checkout', 'gone'))
    const result = await t.as(undefined, (flags) => flags.purge())
    expect(result.removed).toBe(520)
    expect(Number((await t.raw(sqlCount()))[0]?.['n'])).toBe(0)
  })

  it('emits changed and cleared events with the tenant, and none for a no-op forget', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await flags.activate(newCheckout, { scope: 'tenant' }, { actor: { id: '9', type: 'user' } })
      await flags.forget(newCheckout, { scope: 'tenant' })
      await flags.forget(newCheckout, { scope: 'tenant' })
    })
    expect(t.events).toEqual([
      {
        type: 'feature_flags.changed',
        payload: {
          eventId: expect.stringMatching(OVERRIDE_ID),
          flag: 'new-checkout',
          scope: 'tenant',
          scopeId: '',
          value: true,
          previous: null,
          locked: false,
          tenantId: TENANT_A,
          actor: { id: '9', type: 'user' },
        },
        tenantId: TENANT_A,
      },
      {
        type: 'feature_flags.cleared',
        payload: {
          eventId: expect.stringMatching(OVERRIDE_ID),
          flag: 'new-checkout',
          scope: 'tenant',
          scopeId: '',
          previous: true,
          tenantId: TENANT_A,
        },
        tenantId: TENANT_A,
      },
    ])
    const [changed, cleared] = t.events as { payload: { eventId: string } }[]
    expect(changed?.payload.eventId).not.toBe(cleared?.payload.eventId)
    // One info line per change: names and ids only.
    expect(
      t.logger.entries.filter(
        (e) => e.level === 'info' && e.message.startsWith('feature-flags: an override'),
      ),
    ).toEqual([
      {
        level: 'info',
        message: 'feature-flags: an override was set',
        fields: {
          eventId: changed?.payload.eventId,
          tenantId: TENANT_A,
          actorId: '9',
          flag: 'new-checkout',
          scope: 'tenant',
          scopeId: '',
          locked: false,
        },
      },
      {
        level: 'info',
        message: 'feature-flags: an override was cleared',
        fields: {
          eventId: cleared?.payload.eventId,
          tenantId: TENANT_A,
          actorId: null,
          flag: 'new-checkout',
          scope: 'tenant',
          scopeId: '',
        },
      },
    ])
  })

  it('writes and emits nothing when an override already holds the value and lock', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      expect((await flags.activate(newCheckout, { scope: 'global' })).changed).toBe(true)
      const again = await flags.activate(newCheckout, { scope: 'global' })
      expect(again).toMatchObject({ changed: false, previous: true })
      // Changing only the lock is a change.
      expect(
        (await flags.set(newCheckout, { scope: 'global' }, true, { locked: true })).changed,
      ).toBe(true)
    })
    expect(t.events.map((e) => (e.payload as { locked: boolean }).locked)).toEqual([false, true])
    expect(t.events.every((e) => (e.payload as { tenantId: unknown }).tenantId === null)).toBe(true)
  })

  it('refuses a scope or target naming another tenant than the current one', async () => {
    const t = await flagsApp({ engine, tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await expect(flags.active(newCheckout, { tenant: TENANT_B })).rejects.toMatchObject({
        code: 'feature_flags_tenant_mismatch',
      })
      await expect(
        flags.activate(newCheckout, { scope: 'tenant', tenant: TENANT_B }),
      ).rejects.toMatchObject({ code: 'feature_flags_tenant_mismatch' })
      await expect(
        flags.activate(newCheckout, { scope: 'user', user: 1, tenant: TENANT_B }),
      ).rejects.toMatchObject({ code: 'feature_flags_tenant_mismatch' })
    })
    // Outside a tenant, naming one is allowed (explicit crossing), and the override lands there.
    await t.as(undefined, async (flags) => {
      await flags.activate(newCheckout, { scope: 'tenant', tenant: TENANT_B })
      expect(await flags.active(newCheckout, { tenant: TENANT_B })).toBe(true)
      expect(await flags.active(newCheckout, { tenant: TENANT_A })).toBe(false)
      await expect(flags.activate(newCheckout, { scope: 'tenant' })).rejects.toMatchObject({
        code: 'feature_flags_tenant_required',
      })
    })
  })

  it('refuses unknown flags, wrong values and invalid targets', async () => {
    const t = await flagsApp({ engine })
    await t.as(undefined, async (flags) => {
      await expect(flags.active('nope')).rejects.toBeInstanceOf(FeatureFlagsError)
      await expect(flags.active('checkout-theme')).rejects.toMatchObject({
        code: 'feature_flags_unknown_flag',
      })
      const lookalike = defineFlag('new-checkout', { default: true })
      await expect(flags.active(lookalike)).rejects.toMatchObject({
        code: 'feature_flags_unknown_flag',
      })
      await expect(flags.set('checkout-theme', { scope: 'global' }, 'red')).rejects.toMatchObject({
        code: 'feature_flags_validation_failed',
      })
      await expect(flags.set('new-checkout', { scope: 'global' }, 'true')).rejects.toMatchObject({
        code: 'feature_flags_validation_failed',
      })
      await expect(flags.activate(newCheckout, { scope: 'tenant' })).rejects.toMatchObject({
        code: 'feature_flags_validation_failed',
      })
      await expect(
        flags.activate(newCheckout, { scope: 'user', user: "1' OR 1=1 --" }),
      ).rejects.toMatchObject({ code: 'feature_flags_validation_failed' })
      await expect(
        flags.activate(newCheckout, { scope: 'plan', plan: 'Pro Plan' }),
      ).rejects.toMatchObject({ code: 'feature_flags_validation_failed' })
    })
  })
})

describe('rollouts, resolvers and plans', () => {
  it('rolls out by a stable bucket per user, and overrides still win', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      for (const user of ['1', '2', '3', '4', '5', '6', '7', '8']) {
        const expected = bucketOf('rolled', 'user', user) < 5000
        expect(await flags.active(rolled, { user })).toBe(expected)
        expect((await flags.explain(rolled, { user })).source).toBe('rollout')
      }
      // Without a user there is no key: the default.
      expect(await flags.explain(rolled)).toEqual({ value: false, source: 'default' })
      await flags.activate(rolled, { scope: 'global' })
      expect(await flags.active(rolled, { user: '1' })).toBe(true)
    })
  })

  it('uses a flag resolver, skipping a throw or a wrong answer', async () => {
    const byPlan = defineFlag('by-plan', {
      default: false,
      resolve: ({ plan }) => (plan === 'enterprise' ? true : undefined),
    })
    const broken = defineFlag('broken', {
      default: true,
      resolve: () => {
        throw new Error('boom')
      },
    })
    const wrong = defineFlag('wrong', {
      variants: ['a', 'b'],
      default: 'a',
      resolve: () => 'c' as 'a',
    })
    const t = await flagsApp({ flags: [byPlan, broken, wrong] })
    await t.as(undefined, async (flags) => {
      expect(await flags.explain(byPlan, { plan: 'enterprise' })).toEqual({
        value: true,
        source: 'resolver',
      })
      expect(await flags.active(byPlan, { plan: 'free' })).toBe(false)
      expect(await flags.explain(broken)).toEqual({ value: true, source: 'default' })
      expect(await flags.value(wrong)).toBe('a')
    })
    expect(t.logger.messages('warn')).toContain('feature-flags: a flag resolver failed')
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: a flag resolver answered a value the flag does not accept',
    )
  })

  it('asks the plan resolver once per view, failing closed on errors, timeouts and bad plans', async () => {
    let calls = 0
    const t = await flagsApp({
      settings: { plans: ['free', 'pro'] },
      planResolver: async ({ user }) => {
        calls += 1
        if (user === 'slow')
          return new Promise((resolve) => setTimeout(() => resolve('pro'), 1_000))
        if (user === 'bad') return 'enterprise'
        if (user === 'boom') throw new Error('billing down')
        return 'pro'
      },
    })
    await t.as(undefined, async (flags) => {
      await flags.set(theme, { scope: 'plan', plan: 'pro' }, 'blue')
      const view = flags.for({ user: 'u1' })
      expect(await view.value(theme)).toBe('blue')
      expect(await view.value(newCheckout)).toBe(false)
      expect(calls).toBe(1)
      expect(await flags.value(theme, { user: 'bad' })).toBe('control')
      expect(await flags.value(theme, { user: 'boom' })).toBe('control')
      expect(await flags.value(theme, { user: 'slow' })).toBe('control')
      // A scope that names its plan (or says none) skips the resolver.
      expect(await flags.value(theme, { user: 'boom', plan: null })).toBe('control')
      await expect(flags.value(theme, { plan: 'gold' })).rejects.toMatchObject({
        code: 'feature_flags_validation_failed',
      })
    })
    expect(t.logger.messages('warn')).toEqual(
      expect.arrayContaining([
        'feature-flags: the plan resolver answered an invalid plan; no plan',
        'feature-flags: the plan resolver failed; no plan',
        'feature-flags: the plan resolver took too long; no plan',
      ]),
    )
  })
})

describe('caching, stale values and failures', () => {
  it('reads overrides at most once per view (memoized answers)', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      const view = flags.for({ user: '1' })
      expect(await view.active(newCheckout)).toBe(false)
      await flags.activate(newCheckout, { scope: 'global' })
      // The view keeps its answers: a request sees one consistent set of flags.
      expect(await view.active(newCheckout)).toBe(false)
      expect(await flags.for({ user: '1' }).active(newCheckout)).toBe(true)
      expect(await view.all()).toEqual({
        'checkout-theme': 'control',
        'new-checkout': false,
        rolled: bucketOf('rolled', 'user', '1') < 5000,
        'server-only': true,
      })
      expect(Object.keys(await view.client()).sort()).toEqual(['checkout-theme', 'new-checkout'])
    })
  })

  it('ignores a stored value that no longer fits its flag', async () => {
    const t = await flagsApp()
    await t.as(undefined, async (flags) => {
      await flags.set(theme, { scope: 'global' }, 'blue')
    })
    await t.raw(sqlSetValue('purple'))
    await t.as(undefined, async (flags) => {
      expect(await flags.explain(theme)).toEqual({ value: 'control', source: 'default' })
    })
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: a stored override no longer fits its flag',
    )
  })

  it('resolves from code when the tables are missing, and warns at boot', async () => {
    const t = await flagsApp({ tables: false })
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: a table is not in the schema; flags resolve from code',
    )
    await t.as(undefined, async (flags) => {
      expect(await flags.explain(serverOnly)).toEqual({ value: true, source: 'default' })
      await expect(flags.activate(newCheckout, { scope: 'global' })).rejects.toBeDefined()
    })
    expect(t.logger.messages('warn')).toContain(
      'feature-flags: a table is missing; flags resolve from code',
    )
  })
})

describe('purge', () => {
  it('removes overrides of undeclared flags only, or the flags named, and emits once', async () => {
    const t = await flagsApp({ tenancy: true })
    await t.as(TENANT_A, async (flags) => {
      await flags.activate(newCheckout, { scope: 'global' })
      await flags.activate(newCheckout, { scope: 'tenant' })
      await flags.set(theme, { scope: 'user', user: '1' }, 'blue')
    })
    await t.raw(sqlRename('new-checkout', 'old-flag'))
    await t.as(TENANT_A, async (flags) => {
      expect(await flags.purge()).toEqual({ removed: 1, tenantPurged: true })
      expect(await flags.purge()).toEqual({ removed: 0, tenantPurged: true })
      expect(await flags.purge({ flags: ['checkout-theme'] })).toEqual({
        removed: 1,
        tenantPurged: true,
      })
    })
    await t.as(undefined, async (flags) => {
      // With tenancy, a purge without a tenant is refused whole (nothing removed).
      await expect(flags.purge({ flags: ['new-checkout'] })).rejects.toMatchObject({
        code: 'feature_flags_tenant_required',
      })
      expect(await flags.purge({ flags: ['new-checkout'], tenant: TENANT_A })).toEqual({
        removed: 1,
        tenantPurged: true,
      })
    })
    expect(t.events.filter((e) => e.type === 'feature_flags.purged').map((e) => e.payload)).toEqual(
      [
        {
          eventId: expect.stringMatching(OVERRIDE_ID),
          flags: ['old-flag'],
          removed: 1,
          tenantId: TENANT_A,
        },
        {
          eventId: expect.stringMatching(OVERRIDE_ID),
          flags: ['checkout-theme'],
          removed: 1,
          tenantId: TENANT_A,
        },
        {
          eventId: expect.stringMatching(OVERRIDE_ID),
          flags: ['new-checkout'],
          removed: 1,
          tenantId: TENANT_A,
        },
      ],
    )
  })
})

import { sql } from '@strutvane/framework/database'

function sqlCount(): ReturnType<typeof sql> {
  return sql`SELECT COUNT(*) AS n FROM feature_flag_overrides`
}

function sqlSetValue(value: string): ReturnType<typeof sql> {
  return sql`UPDATE feature_flag_overrides SET value = ${value}`
}

function sqlRename(from: string, to: string): ReturnType<typeof sql> {
  return sql`UPDATE feature_flag_overrides SET flag = ${to} WHERE flag = ${from}`
}
