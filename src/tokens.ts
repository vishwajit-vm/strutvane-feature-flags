/**
 * The container tokens of `@strutvane/feature-flags` (integration map mechanism 2).
 *
 * @module
 */
import { type Token, token } from '@strutvane/framework/core'
import type { FeatureFlags } from './service.ts'
import type { PlanResolver } from './view.ts'

/**
 * The feature flags service (what `features()` and `Feature` use).
 *
 * @example
 * const flags = app.make(FeatureFlagsToken)
 */
export const FeatureFlagsToken: Token<FeatureFlags> = token<FeatureFlags>(
  'strutvane.feature-flags.service',
)

/**
 * The app's declared flags: bind the list of `defineFlag` results here (the installer writes
 * `app/providers/features.provider.ts`, which binds `app/features/index.ts`). Read once when the
 * package's provider boots.
 *
 * @example
 * app.container.value(FeatureDefinitionsToken, [newCheckout, checkoutTheme])
 */
export const FeatureDefinitionsToken: Token<readonly unknown[]> = token<readonly unknown[]>(
  'strutvane.feature-flags.definitions',
)

/**
 * Optional: the app's plan resolver (billing knows the plan; this package doesn't). Without it,
 * plan overrides apply only when a scope names its plan.
 *
 * @example
 * app.container.value(FeaturePlanResolverToken, async ({ tenant }) => (await Team.find(tenant))?.plan)
 */
export const FeaturePlanResolverToken: Token<PlanResolver> = token<PlanResolver>(
  'strutvane.feature-flags.plan-resolver',
)
