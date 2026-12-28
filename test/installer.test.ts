/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, idempotence, and a clean uninstall.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  FEATURES_PATH,
  FEATURES_PROVIDER_PATH,
  FEATURES_PROVIDER_SOURCE,
  FEATURES_SOURCE,
  MIGRATION_PATH,
  migrationSource,
} from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { tempDir } from './helpers/app.ts'

const PROVIDERS = `// The service providers that run at boot.
import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'

export default { app } satisfies ConfigFiles
`

const TENANCY = (
  enabled: boolean,
  column = 'tenant_id',
): string => `// Teams are off. The installer writes \`enabled: true\` when you answer yes to teams.
/* enabled: true in a block comment too */
export default {
  enabled: ${enabled},
  column: '${column}',
}
`

function skeleton(tenancy?: boolean, column?: string): string {
  const root = tempDir('feature-flags-install-')
  for (const dir of [
    'bootstrap',
    'config',
    join('database', 'migrations'),
    join('app', 'providers'),
  ])
    mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  if (tenancy !== undefined)
    writeFileSync(join(root, 'config', 'tenancy.ts'), TENANCY(tenancy, column))
  writeFileSync(join(root, '.env'), 'APP_NAME=Shop\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "shop", "private": true }\n')
  return root
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes config, flags, provider, migration and env, and lists both providers and the config', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, FEATURES_PATH)).toBe(FEATURES_SOURCE)
    expect(read(root, FEATURES_PROVIDER_PATH)).toBe(FEATURES_PROVIDER_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain("'feature_flag_overrides'")
    expect(read(root, MIGRATION_PATH)).not.toContain('tenant_feature_flag_overrides')
    expect(read(root, '.env')).toContain('FEATURE_FLAGS_STORE=database')
    expect(read(root, '.env.example')).toContain('FEATURE_FLAGS_STORE=database')
    const providers = read(root, 'bootstrap/providers.ts')
    expect(providers).toContain(
      "import { FeatureFlagsServiceProvider } from '@strutvane/feature-flags/provider'",
    )
    expect(providers).toContain(
      "import { FeaturesProvider } from '../app/providers/features.provider.ts'",
    )
    expect(providers).toMatch(
      /\[AppServiceProvider, FeaturesProvider, FeatureFlagsServiceProvider\]/,
    )
    expect(read(root, 'config/index.ts')).toContain("import featureFlags from './feature-flags.ts'")
    expect(read(root, CONFIG_PATH)).toContain('wildcardExclude')
    expect(installerDefault).toBe(installer)
  })

  it('detects tenancy from config/tenancy.ts, ignoring comments; an answer wins', async () => {
    const on = skeleton(true)
    await runInstaller(installer, { projectRoot: on })
    expect(read(on, MIGRATION_PATH)).toContain('tenant_feature_flag_overrides')
    const off = skeleton(false)
    await runInstaller(installer, { projectRoot: off })
    expect(read(off, MIGRATION_PATH)).not.toContain('tenant_feature_flag_overrides')
    const forced = skeleton(false)
    await runInstaller(installer, { projectRoot: forced, answers: { tenancy: true } })
    expect(read(forced, MIGRATION_PATH)).toContain('tenant_feature_flag_overrides')
  })

  it('uses the app’s tenant column; the migration replays, internal, with per-tenant uniqueness', async () => {
    const root = skeleton(true, 'team_id')
    await runInstaller(installer, { projectRoot: root })
    const replay = await replayInSandbox(join(root, 'database', 'migrations'), {
      timeoutMs: 60_000,
    })
    const tenant = replay.state.tables.find((t) => t.name === 'tenant_feature_flag_overrides')
    const global = replay.state.tables.find((t) => t.name === 'feature_flag_overrides')
    expect(tenant?.internal).toBe(true)
    expect(global?.internal).toBe(true)
    expect(tenant?.columns.find((c) => c.tenant === true)?.name).toBe('team_id')
    expect(tenant?.indexes.find((i) => i.unique && i.columns.includes('flag'))?.columns).toEqual([
      'team_id',
      'flag',
      'scope_type',
      'scope_id',
    ])
    expect(global?.columns.some((c) => c.tenant === true)).toBe(false)
    expect(() => migrationSource(true, "x'); drop")).toThrow(/lowercase column name/)
  })

  it('is idempotent and keeps the app’s own files', async () => {
    const root = skeleton()
    writeFileSync(join(root, CONFIG_PATH), '// mine\nexport default {}\n')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\nexport default {}\n')
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
  })

  it('uninstalls providers, config entry and env key, and keeps files and data', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, '.env')).not.toContain('FEATURE_FLAGS_STORE')
    expect(read(root, MIGRATION_PATH)).toContain("'feature_flag_overrides'")
    expect(read(root, FEATURES_PATH)).toBe(FEATURES_SOURCE)
  })
})
