/**
 * Who reaches which overrides (the request's area), and the permission check's failure modes:
 * no provider, a throw, a timeout, anything but an explicit allow.
 */
import { runWithTenant } from '@strutvane/framework/database'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowed, areaOf, PERMISSION_TIMEOUT_MS } from '../src/access.ts'
import { actor, MemoryLogger, TENANT_A, TENANT_B } from './helpers/app.ts'

afterEach(() => {
  vi.useRealTimers()
})

describe('areaOf', () => {
  it('maps platform and tenant requests to their places and scopes', async () => {
    expect(areaOf(actor('1'), { tenancy: false })).toEqual({
      place: { table: 'global' },
      scopes: ['global', 'plan', 'user'],
      tenant: undefined,
    })
    expect(areaOf(actor('1'), { tenancy: true }).scopes).toEqual(['global', 'plan'])
    await runWithTenant(TENANT_A, async () => {
      expect(areaOf(actor('1', [], TENANT_A), { tenancy: true })).toEqual({
        place: { table: 'tenant', tenant: TENANT_A },
        scopes: ['tenant', 'user'],
        tenant: TENANT_A,
      })
      expect(areaOf(actor('1', [], TENANT_A.toUpperCase()), { tenancy: true }).tenant).toBe(
        TENANT_A,
      )
      expect(areaOf(actor('1'), { tenancy: true }).tenant).toBe(TENANT_A)
    })
  })

  it('refuses a tenant-bound actor outside a tenant, and one stamped with another tenant', async () => {
    expect(() => areaOf(actor('1', [], TENANT_A), { tenancy: true })).toThrow(
      expect.objectContaining({ code: 'feature_flags_tenant_required' }),
    )
    await runWithTenant(TENANT_A, async () => {
      expect(() => areaOf(actor('1', [], TENANT_B), { tenancy: true })).toThrow(
        expect.objectContaining({ code: 'feature_flags_forbidden' }),
      )
    })
  })
})

describe('allowed', () => {
  const logger = new MemoryLogger()

  it('is false without a provider, and true only for an explicit allow', async () => {
    expect(await allowed({ permissions: () => undefined, logger }, actor('1'), 'a.b', {})).toBe(
      false,
    )
    const provider = (answer: unknown) => ({
      permissions: () => ({ can: async () => answer, filterFor: async () => answer }) as never,
      logger,
    })
    expect(await allowed(provider({ allowed: true }), actor('1'), 'a.b', {})).toBe(true)
    for (const answer of [{ allowed: 1 }, null, undefined, true, 'yes'])
      expect(await allowed(provider(answer), actor('1'), 'a.b', {})).toBe(false)
  })

  it('refuses a provider slower than its budget', async () => {
    vi.useFakeTimers()
    const slow = {
      permissions: () =>
        ({
          can: () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ allowed: true }), PERMISSION_TIMEOUT_MS * 2),
            ),
          filterFor: async () => undefined,
        }) as never,
      logger,
    }
    const answer = allowed(slow, actor('1'), 'a.b', {})
    await vi.advanceTimersByTimeAsync(PERMISSION_TIMEOUT_MS + 1)
    expect(await answer).toBe(false)
  })
})
