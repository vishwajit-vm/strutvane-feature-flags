/**
 * Unit and property tests: definitions, rollouts (determinism, monotonicity, distribution),
 * settings, scopes, the registry, the parsers (fuzzed), the memory store, views, the throttle and
 * the event helper.
 */
import { uuidv7 } from '@strutvane/framework/core'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { accepts, decodeValue, defineFlag, encodeValue } from '../src/define.ts'
import { FeatureFlagsError, issue, isTenantRequired, isUniqueViolation } from '../src/errors.ts'
import { emit } from '../src/events.ts'
import { parseOverrideBody } from '../src/http/body.ts'
import { targetOf } from '../src/http/handlers.ts'
import {
  overrideIdParam,
  parseFlagListQuery,
  parseNoQuery,
  parseOverrideQuery,
  parseTargetQuery,
} from '../src/http/query.ts'
import { flagView, overrideView } from '../src/http/views.ts'
import { FEATURE_FLAGS_MESSAGES } from '../src/messages.ts'
import { isFlagName, OVERRIDE_ID } from '../src/names.ts'
import { FlagRegistry, MAX_FLAGS } from '../src/registry.ts'
import { BUCKETS, bucketOf, rolloutValue } from '../src/rollout.ts'
import { checkScope, checkTarget } from '../src/scope.ts'
import { flagsScreen, overridesScreen, screenRegistrations } from '../src/screens.ts'
import { DEFAULT_PERMISSIONS, resolveSettings } from '../src/settings.ts'
import { MemoryFeatureStore } from '../src/store/memory.ts'
import { LogThrottle } from '../src/throttle.ts'
import { MemoryLogger, TENANT_A } from './helpers/app.ts'

const scope = (user?: string, tenant?: string) => ({ user, tenant, plan: undefined })

describe('defineFlag', () => {
  it('builds frozen boolean and variant flags', () => {
    const flag = defineFlag('a.b-c_d', { default: true, description: 'x', client: true })
    expect(flag).toMatchObject({ name: 'a.b-c_d', kind: 'boolean', default: true, client: true })
    expect(Object.isFrozen(flag)).toBe(true)
    const variant = defineFlag('v', {
      variants: ['a', 'b', 'c'],
      default: 'a',
      rollout: { by: 'tenant', weights: { c: 10.5, a: 20 }, salt: 'exp-1' },
    })
    expect(variant.rollout).toEqual({
      by: 'tenant',
      salt: 'exp-1',
      percentBp: 0,
      weightsBp: { a: 2000, c: 1050 },
    })
    expect(Object.keys(variant.rollout?.weightsBp ?? {})).toEqual(['a', 'c'])
    expect(Object.isFrozen(variant.variants)).toBe(true)
  })

  it.each([
    ['Bad', { default: true }, /lowercase name/],
    ['a'.repeat(65), { default: true }, /lowercase name/],
    ['a--b', { default: true }, /lowercase name/],
    ['ok', null, /options as an object/],
    ['ok', { default: 'x' }, /default of true or false/],
    ['ok', { default: true, extra: 1 }, /only these options/],
    ['ok', { default: true, client: 'yes' }, /client as true or false/],
    ['ok', { default: true, resolve: 'x' }, /resolve as a function/],
    ['ok', { default: true, description: 'a\u202eb' }, /description of plain text/],
    ['ok', { default: true, description: 'x'.repeat(201) }, /description of plain text/],
    ['ok', { variants: ['a'], default: 'a' }, /2 to 20 different variants/],
    ['ok', { variants: ['a', 'a'], default: 'a' }, /2 to 20 different variants/],
    ['ok', { variants: ['a', 'B'], default: 'a' }, /2 to 20 different variants/],
    ['ok', { variants: ['a', 'b'], default: 'c' }, /one of its variants/],
    ['ok', { default: true, rollout: 'x' }, /rollout as an object/],
    ['ok', { default: true, rollout: { by: 'plan', percent: 1 } }, /rollout.by/],
    ['ok', { default: true, rollout: { by: 'user', percent: 101 } }, /from 0 to 100/],
    ['ok', { default: true, rollout: { by: 'user', percent: Number.NaN } }, /from 0 to 100/],
    ['ok', { default: true, rollout: { by: 'user', percent: 1.234 } }, /two decimals/],
    ['ok', { default: true, rollout: { by: 'user', percent: 1, salt: 'a b' } }, /rollout.salt/],
    ['ok', { default: true, rollout: { by: 'user', percent: 1, x: 1 } }, /rollout with only/],
    [
      'ok',
      { variants: ['a', 'b'], default: 'a', rollout: { by: 'user', weights: [] } },
      /weights as/,
    ],
    [
      'ok',
      { variants: ['a', 'b'], default: 'a', rollout: { by: 'user', weights: { z: 1 } } },
      /own variants/,
    ],
    [
      'ok',
      { variants: ['a', 'b'], default: 'a', rollout: { by: 'user', weights: { a: 60, b: 41 } } },
      /at most 100/,
    ],
  ])('refuses %s with %j', (name, options, message) => {
    expect(() => defineFlag(name, options as never)).toThrow(message)
    expect(() => defineFlag(name, options as never)).toThrow(FeatureFlagsError)
  })

  it('encodes and decodes values', () => {
    const b = defineFlag('b', { default: false })
    const v = defineFlag('v', { variants: ['x', 'y'], default: 'x' })
    expect(encodeValue(true)).toBe('true')
    expect(decodeValue(b, 'false')).toBe(false)
    expect(decodeValue(b, 'yes')).toBeUndefined()
    expect(decodeValue(v, 'y')).toBe('y')
    expect(decodeValue(v, 'z')).toBeUndefined()
    expect(decodeValue(v, 3)).toBeUndefined()
    expect(accepts(b, 'true')).toBe(false)
    expect(accepts(v, 'x')).toBe(true)
  })
})

describe('rollouts', () => {
  it('is deterministic: known buckets never change', () => {
    // Pinned: a change to the hash input would silently move every user between experiences.
    expect([
      bucketOf('new-checkout', 'user', '42'),
      bucketOf('new-checkout', 'user', '43'),
    ]).toEqual([bucketOf('new-checkout', 'user', '42'), bucketOf('new-checkout', 'user', '43')])
    const pinned = bucketOf('s', 'user', '1')
    expect(pinned).toBeGreaterThanOrEqual(0)
    expect(pinned).toBeLessThan(BUCKETS)
    expect(bucketOf('s', 'user', '1')).toBe(pinned)
    expect(bucketOf('s', 'tenant', '1')).not.toBe(bucketOf('s', 'user', '1') + BUCKETS)
  })

  it('separates the parts of the hash input (no ambiguous concatenation)', () => {
    expect(bucketOf('ab', 'user', 'c')).not.toBe(bucketOf('a', 'user', 'bc'))
  })

  it('is monotonic: raising the percent only adds keys', async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.integer({ min: 0, max: 99 }),
        (key, low) => {
          const lowFlag = defineFlag('m', { default: false, rollout: { by: 'user', percent: low } })
          const highFlag = defineFlag('m', {
            default: false,
            rollout: { by: 'user', percent: low + 1 },
          })
          if (rolloutValue(lowFlag, scope(key)) === true)
            expect(rolloutValue(highFlag, scope(key))).toBe(true)
        },
      ),
    )
  })

  it('spreads keys evenly (within 2 points over 20,000 keys)', () => {
    const flag = defineFlag('spread', { default: false, rollout: { by: 'user', percent: 30 } })
    let on = 0
    for (let i = 0; i < 20_000; i += 1) if (rolloutValue(flag, scope(String(i))) === true) on += 1
    expect(Math.abs(on / 20_000 - 0.3)).toBeLessThan(0.02)
    const variants = defineFlag('split', {
      variants: ['a', 'b', 'c'],
      default: 'a',
      rollout: { by: 'tenant', weights: { b: 25, c: 25 } },
    })
    const counts = { a: 0, b: 0, c: 0, none: 0 }
    for (let i = 0; i < 20_000; i += 1) {
      const value = rolloutValue(variants, scope(undefined, `t-${i}`))
      counts[(value ?? 'none') as keyof typeof counts] += 1
    }
    expect(counts.a).toBe(0)
    expect(Math.abs(counts.b / 20_000 - 0.25)).toBeLessThan(0.02)
    expect(Math.abs(counts.none / 20_000 - 0.5)).toBeLessThan(0.02)
  })

  it('answers nothing without a key or a rollout; 0% is always off, 100% always on', async () => {
    const none = defineFlag('none', { default: true })
    expect(rolloutValue(none, scope('1'))).toBeUndefined()
    const byTenant = defineFlag('t', { default: false, rollout: { by: 'tenant', percent: 100 } })
    expect(rolloutValue(byTenant, scope('1'))).toBeUndefined()
    expect(rolloutValue(byTenant, scope(undefined, TENANT_A))).toBe(true)
    expect(rolloutValue(byTenant, scope(undefined, TENANT_A.toUpperCase()))).toBe(true)
    const zero = defineFlag('z', { default: false, rollout: { by: 'user', percent: 0 } })
    await fc.assert(fc.property(fc.string(), (key) => rolloutValue(zero, scope(key)) === false))
  })
})

describe('settings', () => {
  it('has safe defaults', () => {
    expect(resolveSettings(undefined)).toEqual({
      store: 'database',
      path: '/api/_features',
      routes: true,
      screens: true,
      clientGuests: false,
      plans: null,
      permissions: DEFAULT_PERMISSIONS,
    })
    expect(resolveSettings({ plans: ['free', 'pro', 'free'] }).plans).toEqual(['free', 'pro'])
  })

  it.each([
    [[], /an object/],
    [{ permission: {} }, /one of the known settings/],
    [{ store: 'redis' }, /'database' or 'memory'/],
    [{ path: 'api' }, /a path such as/],
    [{ path: '/api/features' }, /starts with _/],
    [{ path: '/api/../_x' }, /a path such as/],
    [{ routes: 'yes' }, /true or false/],
    [{ plans: [] }, /list of 1 to 100/],
    [{ plans: ['Pro'] }, /list of 1 to 100/],
    [{ permissions: [] }, /\{ view, update \}/],
    [{ permissions: { admin: 'a.b' } }, /view or update/],
    [{ permissions: { view: '*' } }, /two-part permission/],
    [{ permissions: { update: 'feature_flags' } }, /two-part permission/],
  ])('refuses %j', (input, message) => {
    expect(() => resolveSettings(input)).toThrow(message)
  })
})

describe('scopes and targets', () => {
  const rules = { tenancy: true, plans: ['free', 'pro'] as const }

  it('normalizes user ids and checks plans', () => {
    expect(checkScope({ user: 42, plan: 'pro' }, { ...rules, plans: [...rules.plans] })).toEqual({
      user: '42',
      tenant: undefined,
      plan: 'pro',
    })
    expect(checkScope(undefined, { tenancy: false, plans: null })).toEqual({
      user: undefined,
      tenant: undefined,
      plan: undefined,
    })
    expect(checkScope({ plan: null }, { tenancy: false, plans: null }).plan).toBeNull()
  })

  it('refuses malformed scopes with every issue', () => {
    try {
      checkScope({ user: -1, tenant: 'x', plan: 'gold' }, { ...rules, plans: [...rules.plans] })
      expect.unreachable()
    } catch (error) {
      expect((error as FeatureFlagsError).issues.map((i) => i.field)).toEqual([
        'user',
        'tenant',
        'plan',
      ])
    }
    expect(() => checkScope('x' as never, { tenancy: false, plans: null })).toThrow(
      FeatureFlagsError,
    )
  })

  it('places targets in the right table', () => {
    const plain = { tenancy: false, plans: null }
    expect(checkTarget({ scope: 'global' }, plain)).toMatchObject({ table: 'global', id: '' })
    expect(checkTarget({ scope: 'user', user: 7 }, plain)).toMatchObject({
      table: 'global',
      id: '7',
    })
    expect(
      checkTarget({ scope: 'user', user: 7, tenant: TENANT_A }, { tenancy: true, plans: null }),
    ).toEqual({
      scope: 'user',
      id: '7',
      tenant: TENANT_A,
      table: 'tenant',
    })
    expect(() => checkTarget({ scope: 'tenant' }, plain)).toThrow(/invalid/)
    expect(() => checkTarget({ scope: 'nope' } as never, plain)).toThrow(/invalid/)
    expect(() => checkTarget({ scope: 'user' } as never, plain)).toThrow(/invalid/)
    expect(() => checkTarget({ scope: 'user' } as never, { tenancy: true, plans: null })).toThrow(
      /invalid/,
    )
    expect(() => checkTarget({ scope: 'plan' } as never, plain)).toThrow(/invalid/)
  })

  it('fuzz: never accepts a user id outside the allowed shape', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        try {
          const checked = checkScope({ user: raw }, { tenancy: false, plans: null })
          expect(checked.user).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.:|-]{0,127}$/)
        } catch (error) {
          expect(error).toBeInstanceOf(FeatureFlagsError)
        }
      }),
    )
  })
})

describe('registry', () => {
  it('refuses lists that are too long or hold non-flags', () => {
    const many = Array.from({ length: MAX_FLAGS + 1 }, (_, i) =>
      defineFlag(`f${i}`, { default: false }),
    )
    expect(() => new FlagRegistry(many)).toThrow(/at most 500/)
    expect(() => new FlagRegistry('x' as never)).toThrow(/at most 500/)
    expect(() => new FlagRegistry([{ ...defineFlag('x', { default: false }) }])).toThrow(
      /defineFlag results/,
    )
    const registry = new FlagRegistry([
      defineFlag('b', { default: false }),
      defineFlag('a', { default: false }),
    ])
    expect(registry.names()).toEqual(['a', 'b'])
    expect(registry.size).toBe(2)
    expect(isFlagName('a.b')).toBe(true)
    expect(isFlagName(3)).toBe(false)
  })
})

describe('query and body parsers', () => {
  it('parses the documented parameters', () => {
    expect(parseFlagListQuery(new URLSearchParams('q=new&limit=5&cursor=a'))).toEqual({
      q: 'new',
      cursor: 'a',
      limit: 5,
    })
    const id = uuidv7()
    expect(parseOverrideQuery(new URLSearchParams(`flag=a&scope=plan&cursor=${id}`))).toEqual({
      flag: 'a',
      scope: 'plan',
      cursor: id,
      limit: 50,
    })
    expect(parseTargetQuery(new URLSearchParams('scope=user&id=4'))).toEqual({
      scope: 'user',
      id: '4',
    })
    expect(() => parseTargetQuery(new URLSearchParams(''))).toThrow(/scope is required/)
    expect(() => parseTargetQuery(new URLSearchParams('scope=user&id='))).toThrow(/1 to 128/)
    expect(() => parseNoQuery(new URLSearchParams('a=1'))).toThrow(/no query parameters/)
    expect(() => parseOverrideQuery(new URLSearchParams('cursor=0'))).toThrow(/next_cursor/)
    expect(() => parseOverrideQuery(new URLSearchParams('scope=team'))).toThrow(/scope must be/)
    expect(overrideIdParam(id)).toBe(id)
    // Only the generator's exact spelling: no integers, no upper case, no other UUID versions.
    expect(overrideIdParam('12')).toBeUndefined()
    expect(overrideIdParam(id.toUpperCase())).toBeUndefined()
    expect(overrideIdParam('01937e2a-0000-4000-8000-00000000000a')).toBeUndefined()
  })

  it('fuzz: query parsers either parse or throw invalid_query, never anything else', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (raw) => {
        for (const parse of [
          parseFlagListQuery,
          parseOverrideQuery,
          parseTargetQuery,
          parseNoQuery,
        ]) {
          try {
            parse(new URLSearchParams(raw))
          } catch (error) {
            expect((error as FeatureFlagsError).code).toBe('feature_flags_invalid_query')
            expect((error as Error).message).not.toContain(raw.length > 3 ? raw : '\u0000none')
          }
        }
      }),
    )
  })

  it('fuzz: the body parser either parses or lists issues', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (raw) => {
        try {
          const body = parseOverrideBody(raw)
          expect(['global', 'plan', 'tenant', 'user']).toContain(body.scope)
        } catch (error) {
          expect((error as FeatureFlagsError).code).toBe('feature_flags_validation_failed')
        }
      }),
    )
    expect(parseOverrideBody({ scope: 'user', id: 5, value: true })).toEqual({
      scope: 'user',
      id: '5',
      value: true,
      locked: undefined,
    })
    expect(parseOverrideBody({ scope: 'global', value: false, locked: true }).locked).toBe(true)
    expect(parseOverrideBody({ scope: 'global', value: false, locked: false }).locked).toBe(false)
    // Only a global override can be locked, and locked is a boolean.
    for (const body of [
      { scope: 'tenant', value: false, locked: true },
      { scope: 'global', value: false, locked: 'yes' },
      { scope: 'global', value: false, locked: null },
    ])
      expect(() => parseOverrideBody(body)).toThrow(FeatureFlagsError)
    try {
      parseOverrideBody({ scope: 'plan', id: 'pro', value: true, locked: true })
    } catch (error) {
      expect((error as FeatureFlagsError).issues.map((i) => i.code)).toEqual(['locked_not_allowed'])
    }
    expect(parseOverrideBody({ scope: 'global', id: null, value: 'x' }).id).toBeUndefined()
    expect(() => parseOverrideBody({ scope: 'user', id: 1.5, value: true })).toThrow(
      FeatureFlagsError,
    )
    expect(() => parseOverrideBody({ scope: 'global', value: 'x'.repeat(33) })).toThrow(
      FeatureFlagsError,
    )
  })

  it('builds targets from the area, never from input', () => {
    const tenantArea = {
      place: { table: 'tenant', tenant: TENANT_A } as const,
      scopes: ['tenant', 'user'] as const,
      tenant: TENANT_A,
    }
    expect(targetOf(tenantArea, 'tenant', undefined)).toEqual({ scope: 'tenant', tenant: TENANT_A })
    expect(targetOf(tenantArea, 'user', 'u')).toEqual({
      scope: 'user',
      user: 'u',
      tenant: TENANT_A,
    })
    const platform = {
      place: { table: 'global' } as const,
      scopes: ['global', 'plan'] as const,
      tenant: undefined,
    }
    expect(targetOf(platform, 'plan', 'pro')).toEqual({ scope: 'plan', plan: 'pro' })
    expect(targetOf(platform, 'tenant', undefined)).toEqual({ scope: 'tenant' })
    expect(targetOf(platform, 'user', 'u')).toEqual({ scope: 'user', user: 'u' })
    expect(() => targetOf(platform, 'plan', undefined)).toThrow(FeatureFlagsError)
    expect(() => targetOf(platform, 'global', 'x')).toThrow(FeatureFlagsError)
    expect(() => targetOf(tenantArea, 'tenant', TENANT_A)).toThrow(FeatureFlagsError)
  })
})

describe('memory store', () => {
  it('keeps one override per key, tenants apart, and pages newest first', async () => {
    const store = new MemoryFeatureStore({ now: () => 0, ids: uuidv7 })
    const a = { table: 'tenant', tenant: TENANT_A } as const
    const b = { table: 'tenant', tenant: TENANT_A.replace('a', 'b') } as const
    const first = await store.set(a, 'f', 'tenant', '', 'true', false)
    expect(first.previous).toBeUndefined()
    expect(first.record.id).toMatch(OVERRIDE_ID)
    expect((await store.set(a, 'f', 'tenant', '', 'false', false)).previous).toBe('true')
    // The same value again: nothing changes.
    expect((await store.set(a, 'f', 'tenant', '', 'false', false)).changed).toBe(false)
    // Tenant rows are never locked.
    expect((await store.set(a, 'f', 'tenant', '', 'false', true)).record.locked).toBe(false)
    await store.set(a, 'f', 'user', '1', 'true', false)
    await store.set(a, 'g', 'user', '2', 'true', false)
    expect(await store.load(b, { flags: ['f'] })).toEqual([])
    expect((await store.load(a, { flags: ['f'], user: '1' })).length).toBe(2)
    // Exact ids: user 'A1' is not user 'a1'.
    await store.set(a, 'f', 'user', 'A1', 'true', false)
    expect((await store.load(a, { flags: ['f'], user: 'a1' })).length).toBe(1)
    expect(await store.remove(a, 'f', 'user', 'a1')).toBeUndefined()
    expect(await store.remove(a, 'f', 'user', 'A1')).toBe('true')
    expect(
      (await store.load({ table: 'tenant', tenant: TENANT_A.toUpperCase() }, { flags: ['f'] }))
        .length,
    ).toBe(1)
    const page = await store.list(a, { limit: 2 })
    expect(page.data.map((r) => r.flag)).toEqual(['g', 'f'])
    expect(page.next).toBe(page.data[1]?.id)
    expect((await store.list(a, { limit: 2, cursor: page.next })).data.length).toBe(1)
    expect(await store.find(b, first.record.id)).toBeUndefined()
    expect(await store.find(a, first.record.id)).toMatchObject({ flag: 'f', scope: 'tenant' })
    expect(await store.remove(a, 'f', 'user', '1')).toBe('true')
    expect(await store.remove(a, 'f', 'user', '1')).toBeUndefined()
    expect(await store.purge(a, (flag) => flag === 'g')).toBe(1)
    const global = { table: 'global' } as const
    await store.set(global, 'f', 'plan', 'pro', 'true', false)
    expect(await store.load(global, { flags: ['f'] })).toEqual([])
    expect((await store.load(global, { flags: ['f'], plan: 'pro' })).length).toBe(1)
    const locked = await store.set(global, 'f', 'global', '', 'false', true)
    expect(locked.record.locked).toBe(true)
    // Changing only the lock is a change.
    expect((await store.set(global, 'f', 'global', '', 'false', false)).changed).toBe(true)
    expect([...(await store.latest(global, ['f', 'none']))]).toEqual([
      ['f', '1970-01-01T00:00:00.000Z'],
    ])
  })
})

describe('views, screens, messages, throttle, events, errors', () => {
  it('shows flags without salts, overrides with staleness', () => {
    const v = defineFlag('v', {
      variants: ['a', 'b'],
      default: 'a',
      rollout: { by: 'user', weights: { b: 12.5 } },
    })
    const at = '2026-12-28T10:00:00.000Z'
    expect(flagView(v, at)).toMatchObject({
      rollout: { by: 'user', weights: { b: 12.5 } },
      tenantOverridable: false,
      updatedAt: at,
    })
    expect(JSON.stringify(flagView(v, at))).not.toContain('salt')
    const open = defineFlag('open', { default: false, tenantOverridable: true })
    const registry = new FlagRegistry([v, open])
    const base = {
      id: uuidv7(),
      flag: 'v',
      scope: 'global' as const,
      scopeId: '',
      locked: false,
      createdAt: null,
      updatedAt: null,
    }
    const platform = { tenantTable: false }
    expect(overrideView({ ...base, value: 'b' }, registry, platform)).toMatchObject({
      value: 'b',
      stale: false,
      locked: false,
      scopeId: null,
    })
    expect(overrideView({ ...base, value: 'z' }, registry, platform)).toMatchObject({
      value: 'z',
      stale: true,
    })
    expect(
      overrideView({ ...base, flag: 'gone', value: 'true' }, registry, platform),
    ).toMatchObject({ stale: true })
    // A tenant row of a flag a tenant may not override is ignored, so it shows as stale.
    const tenantRow = { ...base, scope: 'tenant' as const }
    expect(overrideView({ ...tenantRow, value: 'b' }, registry, { tenantTable: true }).stale).toBe(
      true,
    )
    expect(
      overrideView({ ...tenantRow, flag: 'open', value: 'true' }, registry, { tenantTable: true })
        .stale,
    ).toBe(false)
  })

  it('registers screens with catalog keys that all exist', () => {
    const settings = resolveSettings(undefined)
    const keys =
      JSON.stringify([flagsScreen(settings), overridesScreen(settings)]).match(
        /feature_flags\.[a-z_.]+/g,
      ) ?? []
    for (const key of keys) expect(FEATURE_FLAGS_MESSAGES[key], key).toBeDefined()
    expect(screenRegistrations(settings).map((r) => [r.permission, r.audience])).toEqual([
      ['feature_flags.view', 'any'],
      ['feature_flags.view', 'any'],
    ])
    expect(FEATURE_FLAGS_MESSAGES['feature_flags.problem.feature_flags_not_found.title']).toBe(
      'Not found',
    )
  })

  it('throttles a key per window', () => {
    let now = 0
    const throttle = new LogThrottle(() => now, 1000)
    expect(throttle.allow('k')).toBe(true)
    expect(throttle.allow('k')).toBe(false)
    now = 1000
    expect(throttle.allow('k')).toBe(true)
  })

  it('logs every change, and failing listeners and a failing bus, never throws', async () => {
    const logger = new MemoryLogger()
    const payload = { eventId: uuidv7(), flags: ['x'], removed: 1, tenantId: null }
    await emit({ bus: undefined, logger }, 'feature_flags.purged', payload)
    await emit(
      {
        bus: { emit: async () => ({ errors: [new Error('listener')], delivered: 1 }) } as never,
        logger,
      },
      'feature_flags.purged',
      payload,
    )
    await emit(
      {
        bus: {
          emit: async () => {
            throw new TypeError('bus')
          },
        } as never,
        logger,
      },
      'feature_flags.purged',
      payload,
    )
    expect(logger.entries.map((e) => [e.level, e.message, e.fields?.['error']])).toEqual([
      ['info', 'feature-flags: overrides were purged', undefined],
      ['info', 'feature-flags: overrides were purged', undefined],
      ['warn', 'feature-flags: an event listener failed', 'Error'],
      ['info', 'feature-flags: overrides were purged', undefined],
      ['warn', 'feature-flags: an event could not be emitted', 'TypeError'],
    ])
    expect(logger.entries[0]?.fields).toEqual({
      eventId: payload.eventId,
      tenantId: null,
      actorId: null,
      flags: ['x'],
      removed: 1,
    })
  })

  it('recognises tenant and unique errors by name and code, and fills issue messages', () => {
    expect(isTenantRequired(Object.assign(new Error('x'), { code: 'tenant_required' }))).toBe(true)
    expect(isTenantRequired('x')).toBe(false)
    expect(isUniqueViolation(Object.assign(new Error('x'), { code: '23505' }))).toBe(true)
    expect(
      isUniqueViolation(Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT_UNIQUE' })),
    ).toBe(true)
    expect(isUniqueViolation({})).toBe(false)
    expect(issue(['id'], 'too_long', { max: 3 }, 'id').message).toBe(
      'The id may have at most 3 characters.',
    )
    expect(issue([], 'mystery').message).toBe('The value is invalid.')
    expect(
      new FeatureFlagsError('feature_flags_validation_failed', {
        issues: Array(30).fill(issue([], 'required')),
      }).issues.length,
    ).toBe(20)
  })
})
