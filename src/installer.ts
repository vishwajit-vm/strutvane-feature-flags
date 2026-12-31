/**
 * `@strutvane/feature-flags/installer`: what `node strut install:feature-flags` (and
 * `node strut add feature-flags`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 0. refuses (and changes nothing) when the app already declares `feature_flag_overrides` or
 *    `tenant_feature_flag_overrides` (see `install/clash.ts`);
 * 1. writes `config/feature-flags.ts`, `app/features/index.ts` (one example flag) and
 *    `app/providers/features.provider.ts` (binds the list), never overwriting yours;
 * 2. writes the migration (fixed name: installing twice never makes a second copy), with the tenant
 *    table when the app has tenancy (`--tenancy` / `--no-tenancy`, else `config/tenancy.ts` saying
 *    `enabled: true`, the key quoted or not: create-strutvane writes JSON, acceptance A-16). It
 *    refuses, before anything is staged, when that file sets tenancy in code text can't read and no
 *    answer settles it, and when an existing migration contradicts the app's tenancy (with the
 *    exact fix; acceptance A-15);
 * 3. adds `FEATURE_FLAGS_STORE=database` to `.env` and `.env.example`;
 * 4. lists `FeaturesProvider` and `FeatureFlagsServiceProvider` in `bootstrap/providers.ts` and
 *    `featureFlags` in `config/index.ts` (the devkit's `AppPatcher`: a file it doesn't recognise is
 *    left alone and the lines to add are printed);
 * 5. when the app has `config/auth.ts` (`@strutvane/auth`), adds `'feature_flags'` to its
 *    `wildcardExclude`, so no role wildcard reaches the admin permissions; it grants no role either
 *    permission (see `install/auth.ts`). The provider also warns at boot when the entry is missing,
 *    so installing auth afterwards can't leave the gap unnoticed.
 *
 * Every step is idempotent and independent of other packages, so the install order never changes
 * the result (ECOSYSTEM rule 3).
 *
 * Uninstall removes the providers, the config-index entry and the `.env` key, and keeps the files,
 * the migration, the tables (dropping data is a migration's decision, never a side effect) and the
 * `wildcardExclude` entry (removing it would widen what wildcard roles reach).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import { excludeResource } from './install/auth.ts'
import { assertNoTableClash, FeatureFlagsInstallError } from './install/clash.ts'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  FEATURES_PATH,
  FEATURES_PROVIDER_PATH,
  FEATURES_PROVIDER_SOURCE,
  FEATURES_SOURCE,
  MIGRATION_PATH,
  migrationSource,
} from './install/stubs.ts'
import {
  decideTenancy,
  migrationMismatch,
  mismatchFix,
  TENANCY_CONFIG_PATH,
  type TenancyDecision,
  tenancyFromText,
  unreadableFix,
} from './install/tenancy.ts'

const PROVIDER = {
  specifier: '@strutvane/feature-flags/provider',
  name: 'FeatureFlagsServiceProvider',
}
const APP_PROVIDER = {
  specifier: '../app/providers/features.provider.ts',
  name: 'FeaturesProvider',
}
const CONFIG = { specifier: './feature-flags.ts', name: 'featureFlags' }
/** The command that runs this installer (named in the fixes it prints). */
const COMMAND = 'install:feature-flags'
const ENV_KEYS = ['FEATURE_FLAGS_STORE'] as const
const AUTH_CONFIG = 'config/auth.ts'
/** The resource of the default permissions (`feature_flags.view`, `feature_flags.update`). */
const RESOURCE = 'feature_flags'

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop', answers: { tenancy: true } })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/feature-flags',
  description: 'Feature flags: config, flag list, provider, overrides migration and .env key',
  async install(ctx: DevkitInstallContext): Promise<void> {
    // First, before anything is staged: a clash refuses the whole install (fail closed).
    await assertNoTableClash(ctx.projectRoot, [MIGRATION_PATH])
    // Tenancy decides the migration: decided (or refused) before anything is staged.
    const decision = await tenancyOf(ctx)
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, FEATURES_PATH, FEATURES_SOURCE)
    await writeOnce(ctx, FEATURES_PROVIDER_PATH, FEATURES_PROVIDER_SOURCE)
    if (await ctx.fs.exists(MIGRATION_PATH)) {
      // Installing again keeps the file, but never a migration that contradicts the app's tenancy
      // (A-15): team overrides would land in the global table, visible to every team.
      const mismatch = migrationMismatch(await ctx.fs.read(MIGRATION_PATH), decision)
      if (mismatch !== undefined)
        throw new FeatureFlagsInstallError(
          'feature_flags_tenancy_mismatch',
          mismatchFix({ path: MIGRATION_PATH, command: COMMAND, decision, ...mismatch }),
        )
    } else {
      await ctx.fs.write(MIGRATION_PATH, migrationSource(decision.tenancy, decision.column))
      ctx.log.info(
        decision.tenancy
          ? `Tenancy is on: team and per-team user overrides get their own table with the tenant column ${decision.column} (and row-level security on PostgreSQL).`
          : 'Tenancy is off: overrides are for everyone, a plan or a user. If the app has teams, run install:feature-flags --tenancy before migrating.',
      )
    }
    await ctx.env.add('Feature flags (@strutvane/feature-flags)', [
      {
        key: 'FEATURE_FLAGS_STORE',
        value: 'database',
        comment: 'Where overrides are kept: database, or memory for tests',
      },
    ])
    await ctx.app.addProvider(APP_PROVIDER)
    await ctx.app.addProvider(PROVIDER)
    await ctx.app.addConfig(CONFIG)
    ctx.log.info('Run `node strut migrate` to create the overrides table.')
    ctx.log.info(
      "Declare flags in app/features/index.ts; grant feature_flags.view / feature_flags.update by exact name to the roles that manage them (for example admin with scope: 'global').",
    )
    await excludeFromWildcards(ctx)
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    await ctx.app.removeProvider(PROVIDER)
    await ctx.app.removeProvider(APP_PROVIDER)
    await ctx.app.removeConfig(CONFIG)
    await ctx.env.remove(ENV_KEYS)
    ctx.log.info(
      `Kept ${CONFIG_PATH}, ${FEATURES_PATH}, ${FEATURES_PROVIDER_PATH}, the migration and the tables. Remove them yourself if you no longer need them.`,
    )
  },
}

export default installer

/**
 * A global override switches a feature for every team: keep role wildcards away from it by adding
 * the resource to auth's `wildcardExclude` (when the app has `config/auth.ts`).
 */
async function excludeFromWildcards(ctx: DevkitInstallContext): Promise<void> {
  const manual = `Add '${RESOURCE}' to wildcardExclude in ${AUTH_CONFIG}, or a role with '*.update' can change global overrides.`
  if (!(await ctx.fs.exists(AUTH_CONFIG))) {
    if (ctx.has('@strutvane/auth')) ctx.log.warn(`${AUTH_CONFIG} was not found. ${manual}`)
    return
  }
  const source = await ctx.fs.read(AUTH_CONFIG)
  const result = excludeResource(source, RESOURCE)
  if ('refused' in result) {
    ctx.log.warn(
      result.refused === 'action_wildcard'
        ? `${AUTH_CONFIG} grants '${RESOURCE}.*', which auth refuses for an excluded resource: replace it with '${RESOURCE}.view' and '${RESOURCE}.update', then add '${RESOURCE}' to wildcardExclude.`
        : `${AUTH_CONFIG} has no single wildcardExclude list to edit. ${manual}`,
    )
    return
  }
  if (result.source === source) return
  await ctx.fs.write(AUTH_CONFIG, result.source, { overwrite: true })
  ctx.log.info(
    `Added '${RESOURCE}' to wildcardExclude in ${AUTH_CONFIG}: no role wildcard reaches the feature flag permissions; grant them by exact name.`,
  )
}

async function writeOnce(ctx: DevkitInstallContext, path: string, source: string): Promise<void> {
  if (await ctx.fs.exists(path)) ctx.log.info(`${path} exists; kept as it is.`)
  else await ctx.fs.write(path, source)
}

/**
 * Does the app use tenancy, and with which column? An explicit answer (`--tenancy` /
 * `--no-tenancy`) wins; otherwise `config/tenancy.ts` read as text (quoted or bare keys, comments
 * ignored: `install/tenancy.ts`), and its `column` (default `tenant_id`). Refuses when neither can
 * say.
 */
async function tenancyOf(ctx: DevkitInstallContext): Promise<TenancyDecision> {
  const source = (await ctx.fs.exists(TENANCY_CONFIG_PATH))
    ? await ctx.fs.read(TENANCY_CONFIG_PATH)
    : undefined
  const decision = decideTenancy(ctx.answers['tenancy'], tenancyFromText(source))
  if ('unreadable' in decision)
    throw new FeatureFlagsInstallError(
      'feature_flags_tenancy_unreadable',
      unreadableFix(decision, COMMAND),
    )
  return decision
}
