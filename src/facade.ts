/**
 * `features()` and `Feature`: the current app's {@link FeatureFlags}, for app code (Laravel
 * Pennant's `Feature` facade).
 *
 * @module
 */
import { app } from '@strutvane/framework'
import type { BooleanFlag, Flag, FlagValueOf, VariantFlag } from './define.ts'
import { FeatureFlagsError } from './errors.ts'
import type { FeatureScope, OverrideTarget } from './scope.ts'
import type { FeatureFlags, SetOptions, SetResult, WriteOptions } from './service.ts'
import { FeatureFlagsToken } from './tokens.ts'
import type { Explained, ScopedFeatures } from './view.ts'

/**
 * The feature flags service of the running app.
 *
 * @throws FeatureFlagsError `feature_flags_not_installed` when `FeatureFlagsServiceProvider` isn't
 * listed in `bootstrap/providers.ts`
 * @example
 * await features().activate(newCheckout, { scope: 'tenant' })
 */
export function features(): FeatureFlags {
  const container = app().container
  if (!container.has(FeatureFlagsToken)) throw new FeatureFlagsError('feature_flags_not_installed')
  return container.make(FeatureFlagsToken)
}

/**
 * The facade: each call resolves the running app's service. A missing `scope` means the current
 * tenant and no user; pass `{ user }` (or use `Feature.forRequest(ctx)`) for per-user answers.
 *
 * @example
 * if (await Feature.active(newCheckout, { user: user.id })) { … }
 * const theme = await Feature.value(checkoutTheme, { user: user.id }) // 'control' | 'blue' | 'green'
 */
export const Feature: {
  active(flag: BooleanFlag | string, scope?: FeatureScope): Promise<boolean>
  value<F extends Flag>(flag: F, scope?: FeatureScope): Promise<FlagValueOf<F>>
  is<F extends VariantFlag<string>>(
    flag: F,
    variant: FlagValueOf<F>,
    scope?: FeatureScope,
  ): Promise<boolean>
  explain(flag: Flag | string, scope?: FeatureScope): Promise<Explained>
  for(scope?: FeatureScope): ScopedFeatures
  forRequest(ctx: { readonly user: { readonly id: string | number } | null }): ScopedFeatures
  activate(
    flag: BooleanFlag | string,
    target: OverrideTarget,
    options?: WriteOptions,
  ): Promise<SetResult>
  deactivate(
    flag: BooleanFlag | string,
    target: OverrideTarget,
    options?: WriteOptions,
  ): Promise<SetResult>
  set<F extends Flag>(
    flag: F,
    target: OverrideTarget,
    value: FlagValueOf<F>,
    options?: SetOptions,
  ): Promise<SetResult>
  forget(flag: Flag | string, target: OverrideTarget, options?: WriteOptions): Promise<boolean>
} = Object.freeze({
  active: (flag: BooleanFlag | string, scope?: FeatureScope) => features().active(flag, scope),
  value: <F extends Flag>(flag: F, scope?: FeatureScope) => features().value(flag, scope),
  is: <F extends VariantFlag<string>>(flag: F, variant: FlagValueOf<F>, scope?: FeatureScope) =>
    features().is(flag, variant, scope),
  explain: (flag: Flag | string, scope?: FeatureScope) => features().explain(flag, scope),
  for: (scope?: FeatureScope) => features().for(scope),
  forRequest: (ctx: { readonly user: { readonly id: string | number } | null }) =>
    features().forRequest(ctx),
  activate: (flag: BooleanFlag | string, target: OverrideTarget, options?: WriteOptions) =>
    features().activate(flag, target, options),
  deactivate: (flag: BooleanFlag | string, target: OverrideTarget, options?: WriteOptions) =>
    features().deactivate(flag, target, options),
  set: <F extends Flag>(
    flag: F,
    target: OverrideTarget,
    value: FlagValueOf<F>,
    options?: SetOptions,
  ) => features().set(flag, target, value, options),
  forget: (flag: Flag | string, target: OverrideTarget, options?: WriteOptions) =>
    features().forget(flag, target, options),
})
