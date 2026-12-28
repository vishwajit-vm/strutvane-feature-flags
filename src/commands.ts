/**
 * `node strut features:purge`: remove overrides of flags that are no longer declared (Pennant's
 * `pennant:purge`), or of the flags named with `--flag`.
 *
 * Without `--flag` it removes only overrides of undeclared flags (removed from code, so they can
 * never apply again). **With tenancy, `--tenant=<id>` is required** and that tenant's overrides
 * are purged with the global ones: there is no framework seam to list every tenant yet (RFC-0034
 * §11 gap 6), and without a tenant the command would see no tenant rows on PostgreSQL (forced
 * row-level security) but every tenant's elsewhere. Refusing makes it behave the same on every
 * engine; purging all tenants is a loop over your own tenant list. Running it twice is safe: the
 * second run removes nothing.
 *
 * @module
 */
import type { AnyCommand } from '@strutvane/framework/console'
import { defineCommand } from '@strutvane/framework/console'
import { runWithTenant } from '@strutvane/framework/database'
import { FeatureFlagsError } from './errors.ts'
import { FLAG_NAME, MAX_FLAG_NAME, TENANT_ID } from './names.ts'
import type { FeatureFlags, PurgeResult } from './service.ts'

/** The most flags one `--flag` list may name. */
export const MAX_PURGE_FLAGS = 100

/**
 * What the command needs from the app.
 *
 * @example
 * purgeCommand({ service: () => app.make(FeatureFlagsToken), run: (work) => app.run(work) })
 */
export interface PurgeCommandOptions {
  readonly service: () => FeatureFlags
  /** Runs `work` inside the app's scope (its connection and schema). */
  readonly run: <T>(work: () => Promise<T>) => Promise<T>
}

/**
 * The `features:purge` command.
 *
 * @example
 * app.addCommand(purgeCommand({ service: () => app.make(FeatureFlagsToken), run: (work) => app.run(work) }))
 */
export function purgeCommand(options: PurgeCommandOptions): AnyCommand {
  return defineCommand({
    name: 'features:purge',
    description: 'Remove overrides of feature flags that are no longer declared',
    details:
      'Without --flag, removes overrides of flags no longer declared in code. With --flag=a,b, removes every override of those flags. With tenancy, --tenant=<id> is required and that tenant is purged too.',
    flags: {
      flag: {
        type: 'string',
        description: 'Comma-separated flag names to purge (declared or not)',
      },
      tenant: {
        type: 'string',
        description: "Also purge this tenant's overrides (required with tenancy)",
      },
    },
    examples: [
      'node strut features:purge',
      'node strut features:purge --flag=old-banner,legacy-search',
      'node strut features:purge --tenant=0193a7c2-…',
    ],
    async run(ctx) {
      const flags = flagList(ctx.flags.flag)
      const tenant = tenantFlag(ctx.flags.tenant)
      const result: PurgeResult = await options.run(() => {
        const service = options.service()
        if (tenant !== undefined && !service.tenancy)
          throw usage('--tenant needs tenancy (config/tenancy.ts enabled: true).')
        if (tenant === undefined && service.tenancy)
          throw usage(
            '--tenant=<id> is required with tenancy: run the command once per tenant (no tenant list exists yet).',
          )
        const purge = (): Promise<PurgeResult> =>
          service.purge(flags === undefined ? {} : { flags })
        return tenant === undefined ? purge() : runWithTenant(tenant, purge)
      })
      ctx.out.success(
        `Removed ${result.removed} override${result.removed === 1 ? '' : 's'}${result.tenantPurged ? ' (global and the tenant’s)' : ''}.`,
      )
      return { data: { removed: result.removed, tenantPurged: result.tenantPurged } }
    },
  })
}

function flagList(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw usage('--flag must be a comma-separated list of flag names')
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
  if (
    names.length === 0 ||
    names.length > MAX_PURGE_FLAGS ||
    !names.every((name) => name.length <= MAX_FLAG_NAME && FLAG_NAME.test(name))
  )
    throw usage(`--flag must list 1 to ${MAX_PURGE_FLAGS} flag names, separated by commas`)
  return [...new Set(names)]
}

function tenantFlag(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || !TENANT_ID.test(raw)) throw usage('--tenant must be a tenant id')
  return raw
}

function usage(message: string): FeatureFlagsError {
  return new FeatureFlagsError('feature_flags_invalid_config', {
    message,
    hint: 'See node strut features:purge --help.',
  })
}
