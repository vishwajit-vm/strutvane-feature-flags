/**
 * The files the feature-flags package writes into an app: `config/feature-flags.ts`, the flag list
 * `app/features/index.ts`, the provider that binds it, and the migration. The app owns them
 * afterwards (the Laravel way).
 *
 * The migration's file name carries a fixed timestamp, so installing twice (or in any order with
 * other packages) never creates a second copy: the installer only writes it when it is missing.
 *
 * @module
 */

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/feature-flags.ts'

/** Where the installer writes the flag list. */
export const FEATURES_PATH = 'app/features/index.ts'

/** Where the installer writes the provider that binds the flag list. */
export const FEATURES_PROVIDER_PATH = 'app/providers/features.provider.ts'

/** The migration's file name (without folder). */
export const MIGRATION_FILE_NAME = '2026_12_28_000000_create_feature_flag_tables.ts'

/** Where the installer writes the migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source: plain data plus one `.env` key, so it can be cached with
 * `node strut config:cache`.
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// Feature flags (@strutvane/feature-flags): flags are declared in app/features/index.ts;
// overrides (per user, team, plan or for everyone) are kept in the database.
// Every value has a safe default; delete what you don't change.
//
// Who may read and change overrides through the API and the admin screens: the permissions below
// (deny by default: grant them in your roles). Global and plan overrides can only be changed
// outside a team; a team admin changes their own team's overrides only.
//
// Grant them by exact name. A platform role with a wildcard such as '*.update' would also reach
// feature_flags.update, and a global override is a switch for every team: with @strutvane/auth,
// keep 'feature_flags' in wildcardExclude in config/auth.ts (the installer adds it when the file
// exists; the app warns at boot when it is missing).
import { defineConfig } from '@strutvane/framework'

export default defineConfig((env) => ({
  /** Where overrides are kept: 'database', or 'memory' for tests (refused in production). */
  store: env.string('FEATURE_FLAGS_STORE', 'database'),
  /** Where the JSON API is served (its last segment starts with _ so it never meets a resource). */
  path: '/api/_features',
  /** Serve the JSON API and register the admin screens. */
  routes: true,
  screens: true,
  /** Let signed-out visitors read the flags declared client: true (global answers only). */
  clientGuests: false,
  /** The plans overrides may name, for example ['free', 'pro', 'enterprise']; null allows any. */
  plans: null,
  /** The permissions the API checks (two-part names, granted in your roles). */
  permissions: { view: 'feature_flags.view', update: 'feature_flags.update' },
}))
`

/**
 * The flag list's source: one example flag, off by default.
 *
 * @example
 * await fs.write(FEATURES_PATH, FEATURES_SOURCE)
 */
export const FEATURES_SOURCE: string = `// The app's feature flags (@strutvane/feature-flags). Declare each flag here and add it to the
// list at the bottom; app/providers/features.provider.ts hands the list to the package.
//
//   if (await Feature.active(newDashboard, { user: user.id })) { … }
//
// Overrides (PUT /api/_features/admin/flags/<name>/overrides, or Feature.activate in code) win
// over the rollout and the default. Remove a flag from code, then run node strut features:purge.
import { defineFlag } from '@strutvane/feature-flags'

/**
 * An example: off for everyone until you roll it out. client: true lets the browser read it;
 * tenantOverridable: true lets a team admin turn it on for their own team.
 */
export const newDashboard = defineFlag('new-dashboard', {
  default: false,
  client: true,
  tenantOverridable: true,
  description: 'The redesigned dashboard.',
  // rollout: { by: 'user', percent: 10 },
})

export const flags = [newDashboard]
`

/**
 * The provider's source: binds the flag list to the package's `FeatureDefinitionsToken`.
 *
 * @example
 * await fs.write(FEATURES_PROVIDER_PATH, FEATURES_PROVIDER_SOURCE)
 */
export const FEATURES_PROVIDER_SOURCE: string = `// Hands the app's feature flags (app/features/index.ts) to @strutvane/feature-flags. To decide
// plans (plan overrides), bind FeaturePlanResolverToken here too, for example:
//   app.container.value(FeaturePlanResolverToken, async ({ tenant }) => (await Team.find(tenant))?.plan)
import { type Application, ServiceProvider } from '@strutvane/framework'
import { FeatureDefinitionsToken } from '@strutvane/feature-flags'
import { flags } from '../features/index.ts'

export class FeaturesProvider extends ServiceProvider {
  override register(app: Application): void {
    app.container.value(FeatureDefinitionsToken, flags)
  }
}
`

const TENANT_COLUMN = /^[a-z][a-z0-9_]{0,62}$/

/**
 * The migration's source. The global table holds overrides for everyone and per plan (and per user
 * without tenancy); with tenancy on, a second table gets the tenant column, so the ORM pins the
 * tenant on every statement, its unique index becomes per tenant, and PostgreSQL enables row-level
 * security for it (ADR-0007).
 *
 * Index names are given explicitly: the conventional names of the tenant table pass PostgreSQL's
 * 63-character limit.
 *
 * `scope_id` is `''` for global and tenant overrides rather than NULL: a unique index treats NULLs
 * as distinct on every engine, so two global overrides of one flag could be stored.
 *
 * Ids are UUIDv7 (`t.uuid`, `CHAR(36)` with a binary collation on MySQL) from the framework's `IdGenerator`:
 * they appear in URLs, and an auto-increment id would leak how many overrides other tenants hold.
 *
 * @example
 * await fs.write(MIGRATION_PATH, migrationSource(true))
 */
export function migrationSource(tenancy: boolean, column = 'tenant_id'): string {
  if (!TENANT_COLUMN.test(column))
    throw new TypeError('The tenant column must be a lowercase column name, such as tenant_id.')
  const tenantTable = tenancy
    ? `
    // Per team: the team's own override (scope_type 'tenant', scope_id '') and its users'
    // ('user', user id). t.tenant() scopes it: the ORM pins the tenant on every statement, the
    // unique index is per tenant, and on PostgreSQL row-level security is the second lock.
    schema.create(
      'tenant_feature_flag_overrides',
      (t) => {
        t.uuid('id').primary()
        t.tenant(${column === 'tenant_id' ? '' : `'${column}'`})
        t.string('flag', 64)
        t.string('scope_type', 16)
        t.string('scope_id', 128).default('')
        t.string('value', 64)
        t.timestamps()
        t.unique(['flag', 'scope_type', 'scope_id'], 'tenant_ff_overrides_flag_scope_unique')
        t.index(['scope_type', 'scope_id'], 'tenant_ff_overrides_scope_index')
      },
      { internal: true },
    )
`
    : ''
  return `import { migration } from '@strutvane/framework/schema'

// @strutvane/feature-flags: overrides of the flags declared in app/features/index.ts. Only values
// someone set are stored; everything else comes from the code (resolver, rollout, default).
// { internal: true }: no generated API or screen; overrides change only through the package.
// Ids are UUIDv7 strings the package generates (they appear in URLs and reveal no row counts).
export default migration({
  up(schema) {
    // For everyone (scope_type 'global', scope_id ''), per plan ('plan', plan name)${tenancy ? '' : "\n    // and per user ('user', user id)"}.
    schema.create(
      'feature_flag_overrides',
      (t) => {
        t.uuid('id').primary()
        t.string('flag', 64)
        t.string('scope_type', 16)
        t.string('scope_id', 128).default('')
        t.string('value', 64)
        // A locked global override wins over every other source: the platform's kill switch.
        t.boolean('locked').default(false)
        t.timestamps()
        t.unique(['flag', 'scope_type', 'scope_id'], 'ff_overrides_flag_scope_unique')
        t.index(['scope_type', 'scope_id'], 'ff_overrides_scope_index')
      },
      { global: true, internal: true },
    )
${tenantTable}  },
  down(schema) {
${tenancy ? "    schema.dropIfExists('tenant_feature_flag_overrides')\n" : ''}    schema.dropIfExists('feature_flag_overrides')
  },
})
`
}
