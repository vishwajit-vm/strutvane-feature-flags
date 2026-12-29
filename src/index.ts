/**
 * `@strutvane/feature-flags`: typed feature flags for Strutvane apps (Laravel Pennant). Design: hub
 * RFC-0034.
 *
 * ```ts
 * // app/features/index.ts
 * export const newCheckout = defineFlag('new-checkout', { default: false, rollout: { by: 'user', percent: 20 } })
 * export const theme = defineFlag('checkout-theme', { variants: ['control', 'blue'], default: 'control' })
 * export const flags = [newCheckout, theme]
 *
 * // anywhere on the server
 * if (await Feature.active(newCheckout, { user: user.id })) { … }
 * await Feature.activate(newCheckout, { scope: 'tenant' })
 * ```
 *
 * The provider is `@strutvane/feature-flags/provider`; the installer `/installer`.
 *
 * @module
 */
export { type AccessOptions, type Area, allowed, areaOf, PERMISSION_TIMEOUT_MS } from './access.ts'
export { MAX_PURGE_FLAGS, type PurgeCommandOptions, purgeCommand } from './commands.ts'
export {
  accepts,
  type BooleanFlag,
  type BooleanFlagOptions,
  decodeValue,
  defineFlag,
  encodeValue,
  type Flag,
  type FlagResolver,
  type FlagRollout,
  type FlagValue,
  type FlagValueOf,
  MAX_DESCRIPTION,
  MAX_VARIANTS,
  type ResolvedScope,
  type RolloutBy,
  type VariantFlag,
  type VariantFlagOptions,
} from './define.ts'
export {
  errorName,
  FeatureFlagsError,
  type FeatureFlagsErrorCode,
  type FeatureFlagsProblem,
  ISSUE_MESSAGES,
  invalid,
  isFeatureFlagsError,
  issue,
  MAX_ISSUES,
  PROBLEMS,
} from './errors.ts'
export {
  type EmitDeps,
  FEATURE_EVENTS,
  type FlagChanged,
  type FlagCleared,
  type FlagsPurged,
} from './events.ts'
export { Feature, features } from './facade.ts'
export { type OverrideBody, parseOverrideBody } from './http/body.ts'
export {
  createHandlers,
  type FeatureFlagsHandlers,
  type HandlerOptions,
  mayOverride,
  targetOf,
} from './http/handlers.ts'
export {
  type FlagListQuery,
  type OverrideQuery,
  overrideIdParam,
  parseFlagListQuery,
  parseNoQuery,
  parseOverrideQuery,
  parseTargetQuery,
} from './http/query.ts'
export { type FlagView, flagView, type OverrideView, overrideView } from './http/views.ts'
export { type ExcludeResult, excludeResource } from './install/auth.ts'
export {
  assertNoTableClash,
  FeatureFlagsInstallError,
  findTableClashes,
  PACKAGE_TABLES,
  packageTablesIn,
  type TableClash,
} from './install/clash.ts'
export { FEATURE_FLAGS_MESSAGES, FEATURE_FLAGS_MESSAGES_EN } from './messages.ts'
export {
  FLAG_NAME,
  GLOBAL_TABLE,
  isFlagName,
  MAX_FLAG_NAME,
  PACKAGE_NAME,
  PLAN_NAME,
  TENANT_TABLE,
  USER_ID,
  VARIANT_NAME,
} from './names.ts'
export { FlagRegistry, MAX_FLAGS } from './registry.ts'
export { BUCKETS, bucketOf, rolloutValue } from './rollout.ts'
export {
  type CheckedScope,
  checkScope,
  checkTarget,
  type FeatureScope,
  OVERRIDE_SCOPES,
  type OverrideScope,
  type OverrideTarget,
  type ScopeRules,
  type StoredTarget,
} from './scope.ts'
export {
  FLAGS_SCREEN_ID,
  flagsScreen,
  OVERRIDES_SCREEN_ID,
  overridesScreen,
  screenRegistrations,
} from './screens.ts'
export {
  FeatureFlags,
  type FeatureFlagsOptions,
  type PurgeOptions,
  type PurgeResult,
  type SetOptions,
  type SetResult,
  type WriteOptions,
} from './service.ts'
export {
  CONFIG_KEY,
  DEFAULT_PATH,
  DEFAULT_PERMISSIONS,
  type FeatureFlagsSettings,
  MAX_PLANS,
  resolveSettings,
} from './settings.ts'
export {
  DatabaseFeatureStore,
  type DatabaseStoreOptions,
  PURGE_BATCH,
} from './store/database.ts'
export { MemoryFeatureStore, type MemoryStoreOptions } from './store/memory.ts'
export {
  DEFAULT_PAGE_SIZE,
  type FeatureStore,
  type LoadKeys,
  MAX_LOAD_ROWS,
  MAX_PAGE_SIZE,
  MissingTableError,
  type OverrideListQuery,
  type OverridePage,
  type OverrideRecord,
  type Place,
  type StoreSetResult,
} from './store/types.ts'
export { FeatureDefinitionsToken, FeatureFlagsToken, FeaturePlanResolverToken } from './tokens.ts'
export {
  type Explained,
  PLAN_TIMEOUT_MS,
  type PlanResolver,
  pick,
  RESOLVER_TIMEOUT_MS,
  ScopedFeatures,
  type ValueSource,
} from './view.ts'
