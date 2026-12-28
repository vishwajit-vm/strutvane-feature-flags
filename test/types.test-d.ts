/**
 * Type-level tests: a flag's value type follows its declaration, and misuse fails to compile.
 */
import { describe, expectTypeOf, it } from 'vitest'
import { type BooleanFlag, defineFlag, type FlagValueOf, type VariantFlag } from '../src/define.ts'
import { FeatureFlagsError, type FeatureFlagsErrorCode } from '../src/errors.ts'
import { Feature } from '../src/facade.ts'
import type { OverrideTarget } from '../src/scope.ts'
import type { FeatureFlags } from '../src/service.ts'

declare const flags: FeatureFlags

const toggle = defineFlag('toggle', { default: false })
const theme = defineFlag('theme', { variants: ['control', 'blue'], default: 'control' })

describe('public types', () => {
  it('infers boolean and variant flags', () => {
    expectTypeOf(toggle).toEqualTypeOf<BooleanFlag>()
    expectTypeOf(theme).toEqualTypeOf<VariantFlag<'control' | 'blue'>>()
    expectTypeOf<FlagValueOf<typeof theme>>().toEqualTypeOf<'control' | 'blue'>()
    expectTypeOf(Feature.value(theme)).resolves.toEqualTypeOf<'control' | 'blue'>()
    expectTypeOf(flags.value(toggle)).resolves.toEqualTypeOf<boolean>()
  })

  it('refuses a default outside the variants, and options of the other kind', () => {
    // @ts-expect-error: the default must be one of the variants
    defineFlag('bad', { variants: ['a', 'b'], default: 'c' })
    // @ts-expect-error: a boolean flag's default is a boolean
    defineFlag('bad', { default: 'yes' })
    // @ts-expect-error: weights belong to variant flags
    defineFlag('bad', { default: false, rollout: { by: 'user', weights: {} } })
    // @ts-expect-error: rollouts count users or tenants
    defineFlag('bad', { default: false, rollout: { by: 'plan', percent: 5 } })
    // biome-ignore format: the expected error must stay on the line after its directive
    // @ts-expect-error: weights name the flag's own variants
    defineFlag('bad', { variants: ['a', 'b'], default: 'a', rollout: { by: 'user', weights: { c: 5 } } })
    // @ts-expect-error: a variant flag needs at least two variants
    defineFlag('bad', { variants: ['a'], default: 'a' })
    // @ts-expect-error: tenantOverridable is true or false
    defineFlag('bad', { default: false, tenantOverridable: 'yes' })
    expectTypeOf(
      defineFlag('ok', { default: false, tenantOverridable: true }),
    ).toEqualTypeOf<BooleanFlag>()
  })

  it('types values on writes and variant checks', () => {
    // @ts-expect-error: not one of the variants
    void flags.set(theme, { scope: 'global' }, 'green')
    // @ts-expect-error: a boolean flag takes true or false
    void flags.set(toggle, { scope: 'global' }, 'on')
    // @ts-expect-error: is() compares variant flags with their own variants
    void Feature.is(theme, 'green')
    // @ts-expect-error: activate() is for boolean flags
    void Feature.activate(theme, { scope: 'global' })
    // @ts-expect-error: locked is true or false
    void flags.set(toggle, { scope: 'global' }, false, { locked: 1 })
    expectTypeOf(
      flags.set(toggle, { scope: 'global' }, false, { locked: true }),
    ).resolves.toHaveProperty('changed')
  })

  it('targets are a closed union', () => {
    // @ts-expect-error: a plan target needs its plan
    const plan: OverrideTarget = { scope: 'plan' }
    // @ts-expect-error: not a scope
    const team: OverrideTarget = { scope: 'team' }
    expectTypeOf(plan).not.toBeAny()
    expectTypeOf(team).not.toBeAny()
  })

  it('codes are a closed union', () => {
    // @ts-expect-error: not an error code
    const bad = new FeatureFlagsError('feature_flags_whatever')
    expectTypeOf(bad.code).toEqualTypeOf<FeatureFlagsErrorCode>()
  })
})
