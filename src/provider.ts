/**
 * `@strutvane/feature-flags/provider`: wires feature flags into an app. The installer lists
 * {@link FeatureFlagsServiceProvider} in `bootstrap/providers.ts`, after the app's own
 * `FeaturesProvider` (which binds the declared flags).
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **Container tokens:** its own `FeatureFlagsToken`, `FeatureDefinitionsToken` and
 *   `FeaturePlanResolverToken`; `PermissionProviderToken`, `ScreenRegistryToken`, `EventBusToken`,
 *   `LoggerToken` and `ClockToken` from the framework.
 * - **HTTP + manifest:** the JSON API under `path` in the `api` group, and two admin screens.
 * - **Domain events:** `feature_flag.changed`, `feature_flag.cleared`, `feature_flags.purged`.
 * - **Console:** `features:purge`.
 *
 * Failure scenarios:
 * - **Invalid `config/feature-flags.ts`, or an invalid flag list:** the boot fails naming it.
 * - **`store: 'memory'` outside testing, local or development:** the boot fails (overrides would vanish on restart and
 *   differ between processes).
 * - **No flags bound:** one warning at boot; `Feature.*` then throws `feature_flags_unknown_flag`
 *   for any name.
 * - **A table missing from the schema** (the migration not run): one warning at boot naming the
 *   command that fixes it; flags resolve from code, and the admin API answers `503`.
 * - **No screen registry or permission provider:** screens are skipped (logged); every admin
 *   request is refused (deny by default).
 *
 * @module
 */
import { type Application, ServiceProvider } from '@strutvane/framework'
import {
  ClockToken,
  EventBusToken,
  LoggerToken,
  PermissionProviderToken,
  ScreenRegistryToken,
} from '@strutvane/framework/core'
import { purgeCommand } from './commands.ts'
import { FeatureFlagsError } from './errors.ts'
import { createHandlers, type FeatureFlagsHandlers } from './http/handlers.ts'
import { FEATURE_FLAGS_MESSAGES_EN } from './messages.ts'
import { GLOBAL_TABLE, PACKAGE_NAME, TENANT_TABLE } from './names.ts'
import { tableExists } from './orm.ts'
import { FlagRegistry } from './registry.ts'
import { screenRegistrations } from './screens.ts'
import { FeatureFlags } from './service.ts'
import { CONFIG_KEY, type FeatureFlagsSettings, resolveSettings } from './settings.ts'
import { DatabaseFeatureStore } from './store/database.ts'
import { MemoryFeatureStore } from './store/memory.ts'
import type { FeatureStore } from './store/types.ts'
import { FeatureDefinitionsToken, FeatureFlagsToken, FeaturePlanResolverToken } from './tokens.ts'

export { FeatureDefinitionsToken, FeatureFlagsToken, FeaturePlanResolverToken } from './tokens.ts'

/**
 * The service provider (see the module docs).
 *
 * @example
 * // bootstrap/providers.ts
 * const providers: readonly AnyProvider[] = [AppServiceProvider, FeaturesProvider, FeatureFlagsServiceProvider]
 */
export class FeatureFlagsServiceProvider extends ServiceProvider {
  #settings: FeatureFlagsSettings | undefined

  /** The resolved settings (after `register()`). */
  get settings(): FeatureFlagsSettings | undefined {
    return this.#settings
  }

  override register(app: Application): void {
    const repository = app.configRepository
    const settings = resolveSettings(
      repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined,
    )
    this.#settings = settings
    const tenancy = tenancyOn(app)
    const container = app.container
    // A singleton built on first use: the app's FeaturesProvider binds the flags in its own
    // register(), which may run after this one. boot() resolves it once to fail early.
    container.singleton(FeatureFlagsToken, () => {
      const store: FeatureStore =
        settings.store === 'memory'
          ? new MemoryFeatureStore(() => app.make(ClockToken).now())
          : new DatabaseFeatureStore()
      return new FeatureFlags({
        registry: new FlagRegistry(
          container.has(FeatureDefinitionsToken) ? container.make(FeatureDefinitionsToken) : [],
        ),
        store,
        tenancy,
        plans: settings.plans,
        logger: app.make(LoggerToken).child({ module: 'feature-flags' }),
        now: () => app.make(ClockToken).now(),
        planResolver: () =>
          container.has(FeaturePlanResolverToken)
            ? container.make(FeaturePlanResolverToken)
            : undefined,
        events: () => (container.has(EventBusToken) ? container.make(EventBusToken) : undefined),
      })
    })
    app.addMessages(FEATURE_FLAGS_MESSAGES_EN)
    if (settings.routes) {
      // Resolved on first use: the logger and permissions are bound by the time a request arrives.
      let handlers: FeatureFlagsHandlers | undefined
      const ready = (): FeatureFlagsHandlers => {
        handlers ??= createHandlers({
          service: app.make(FeatureFlagsToken),
          settings,
          permissions: () =>
            container.has(PermissionProviderToken)
              ? container.make(PermissionProviderToken)
              : undefined,
          logger: app.make(LoggerToken).child({ module: 'feature-flags' }),
        })
        return handlers
      }
      app.addRoutes(
        (router) => {
          router.get('/', (ctx) => ready().client(ctx)).name('feature_flags.client')
          router.get('/admin/flags', (ctx) => ready().flags(ctx)).name('feature_flags.flags')
          router.get('/admin/flags/{flag}', (ctx) => ready().flag(ctx)).name('feature_flags.flag')
          router
            .put('/admin/flags/{flag}/overrides', (ctx) => ready().set(ctx))
            .name('feature_flags.set')
          router
            .delete('/admin/flags/{flag}/overrides', (ctx) => ready().clear(ctx))
            .name('feature_flags.clear')
          router
            .get('/admin/overrides', (ctx) => ready().overrides(ctx))
            .name('feature_flags.overrides')
          router
            .get('/admin/overrides/{id}', (ctx) => ready().override(ctx))
            .name('feature_flags.override')
        },
        { prefix: settings.path, group: 'api' },
      )
    }
    app.addCommand(
      purgeCommand({ service: () => app.make(FeatureFlagsToken), run: (work) => app.run(work) }),
    )
  }

  override boot(app: Application): void {
    const settings = this.#settings ?? resolveSettings(undefined)
    // In boot(): APP_ENV is only known once the app's config has loaded.
    if (
      settings.store === 'memory' &&
      !MEMORY_ENVIRONMENTS.includes(app.environment.trim().toLowerCase())
    )
      throw new FeatureFlagsError('feature_flags_invalid_config', {
        message:
          "config/feature-flags.ts: store 'memory' is for tests (APP_ENV testing, local or development); every other environment needs 'database' (FEATURE_FLAGS_STORE=database).",
      })
    const logger = app.make(LoggerToken).child({ module: 'feature-flags' })
    const service = app.make(FeatureFlagsToken)
    if (service.registry.size === 0)
      logger.warn('feature-flags: no flags are declared', {
        hint: 'Declare flags in app/features/index.ts and bind them in app/providers/features.provider.ts (node strut install:feature-flags writes both).',
      })
    if (settings.store === 'database') {
      const tables = service.tenancy ? [GLOBAL_TABLE, TENANT_TABLE] : [GLOBAL_TABLE]
      for (const table of tables)
        if (!tableExists(table))
          logger.warn('feature-flags: a table is not in the schema; flags resolve from code', {
            table,
            hint: 'Run node strut migrate (node strut install:feature-flags writes its migration).',
          })
    }
    const container = app.container
    if (settings.routes && !container.has(PermissionProviderToken))
      logger.warn('feature-flags: no permission provider; every admin request is refused', {
        hint: 'Install @strutvane/auth (or bind PermissionProviderToken) and grant feature_flags.view / feature_flags.update.',
      })
    if (!settings.screens) return
    if (!container.has(ScreenRegistryToken)) {
      logger.info('feature-flags: no screen registry; the admin screens are skipped', {})
      return
    }
    const registry = container.make(ScreenRegistryToken).for(PACKAGE_NAME)
    for (const registration of screenRegistrations(settings)) registry.add(registration)
  }
}

export default FeatureFlagsServiceProvider

/**
 * Where `store: 'memory'` is allowed. Everywhere else (production, staging, any other name) a
 * toggle through the API would change one process only and vanish on restart.
 */
const MEMORY_ENVIRONMENTS: readonly string[] = ['testing', 'local', 'development']

/** Does the app use tenancy (`config/tenancy.ts` saying `enabled: true`)? */
function tenancyOn(app: Application): boolean {
  const repository = app.configRepository
  const tenancy: unknown = repository.has('tenancy') ? repository.get('tenancy') : undefined
  return (
    typeof tenancy === 'object' &&
    tenancy !== null &&
    (tenancy as { readonly enabled?: unknown }).enabled === true
  )
}
