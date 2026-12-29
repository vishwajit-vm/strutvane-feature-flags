/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, idempotence, and a clean uninstall.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import { excludeResource } from '../src/install/auth.ts'
import { FeatureFlagsInstallError, packageTablesIn } from '../src/install/clash.ts'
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

  describe('teams apps made by create-strutvane (acceptance A-15, A-16)', () => {
    /** What create-strutvane 0.5.7 writes for `--teams`: JSON, quoted keys. */
    const INSTALLER_TENANCY = `// Teams: each customer company sees only its own data.
// "resolver": how a request picks its team (the in-app team switcher, or the subdomain).
export default {
  "enabled": true,
  "column": "tenant_id",
  "resolver": "session"
}
`
    function teamsApp(): string {
      const root = skeleton()
      writeFileSync(join(root, 'config', 'tenancy.ts'), INSTALLER_TENANCY)
      return root
    }

    /** The installer's own error under the devkit's wrapper. */
    async function refusal(run: Promise<unknown>): Promise<FeatureFlagsInstallError> {
      const failed = await run.then(
        () => undefined,
        (error: unknown) => error,
      )
      const cause = (failed as { readonly cause?: unknown } | undefined)?.cause
      if (cause instanceof FeatureFlagsInstallError) return cause
      throw new Error(`the install was not refused by the installer: ${String(failed)}`)
    }

    it('reads the quoted "enabled": true and writes the tenant table, saying so', async () => {
      const root = teamsApp()
      const result = await runInstaller(installer, { projectRoot: root })
      expect(read(root, MIGRATION_PATH)).toContain('tenant_feature_flag_overrides')
      expect(result.messages.map((m) => m.message).join('\n')).toContain(
        'Tenancy is on: team and per-team user overrides get their own table with the tenant column tenant_id',
      )
    })

    it.each([
      ['installing again', {}],
      ['installing again with --tenancy', { tenancy: true }],
    ])(
      '%s over a global migration refuses with the fix and changes nothing',
      async (_n, answers) => {
        const root = teamsApp()
        const wrong = migrationSource(false)
        writeFileSync(join(root, MIGRATION_PATH), wrong)
        const error = await refusal(runInstaller(installer, { projectRoot: root, answers }))
        expect(error.code).toBe('feature_flags_tenancy_mismatch')
        expect(error.message).toContain(`${MIGRATION_PATH} was written without a tenant column`)
        expect(error.message).toContain('tenancy is on with the tenant column tenant_id')
        expect(error.message).toContain(`delete ${MIGRATION_PATH}`)
        expect(error.message).toContain('node strut install:feature-flags --tenancy')
        expect(error.message).toContain('node strut migrate:rollback')
        expect(read(root, MIGRATION_PATH)).toBe(wrong)
        expect(existsSync(join(root, CONFIG_PATH))).toBe(false)
        expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
        // The fix it gives works: without the file, --tenancy writes the tenant table.
        rmSync(join(root, MIGRATION_PATH))
        await runInstaller(installer, { projectRoot: root, answers: { tenancy: true } })
        expect(read(root, MIGRATION_PATH)).toContain('tenant_feature_flag_overrides')
      },
    )

    it('refuses a tenant migration in an app without tenancy, or with another column', async () => {
      const off = skeleton(false)
      writeFileSync(join(off, MIGRATION_PATH), migrationSource(true))
      const error = await refusal(runInstaller(installer, { projectRoot: off }))
      expect(error.code).toBe('feature_flags_tenancy_mismatch')
      expect(error.message).toContain('with the tenant column tenant_id, but tenancy is off')
      expect(error.message).toContain('--no-tenancy')
      const other = skeleton(true, 'team_id')
      writeFileSync(join(other, MIGRATION_PATH), migrationSource(true, 'tenant_id'))
      const column = await refusal(runInstaller(installer, { projectRoot: other }))
      expect(column.message).toContain('tenancy is on with the tenant column team_id')
    })

    it('installing again over a matching migration still changes nothing', async () => {
      const root = teamsApp()
      await runInstaller(installer, { projectRoot: root })
      const first = read(root, MIGRATION_PATH)
      expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
      expect(read(root, MIGRATION_PATH)).toBe(first)
    })

    it('refuses an unreadable config/tenancy.ts unless an answer settles it', async () => {
      const root = skeleton()
      writeFileSync(
        join(root, 'config', 'tenancy.ts'),
        "export default { enabled: process.env['TEAMS'] === 'on' }\n",
      )
      const error = await refusal(runInstaller(installer, { projectRoot: root }))
      expect(error.code).toBe('feature_flags_tenancy_unreadable')
      expect(error.message).toContain('install:feature-flags --tenancy, or --no-tenancy')
      expect(existsSync(join(root, MIGRATION_PATH))).toBe(false)
      await runInstaller(installer, { projectRoot: root, answers: { tenancy: false } })
      expect(read(root, MIGRATION_PATH)).not.toContain('tenant_feature_flag_overrides')
    })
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

  it('writes UUID ids and a locked column on the global table only', async () => {
    const root = skeleton(true)
    await runInstaller(installer, { projectRoot: root })
    const replay = await replayInSandbox(join(root, 'database', 'migrations'), {
      timeoutMs: 60_000,
    })
    for (const name of ['feature_flag_overrides', 'tenant_feature_flag_overrides']) {
      const table = replay.state.tables.find((t) => t.name === name)
      expect(table?.columns.find((c) => c.name === 'id')?.kind, name).toBe('uuid')
    }
    const global = replay.state.tables.find((t) => t.name === 'feature_flag_overrides')
    const tenant = replay.state.tables.find((t) => t.name === 'tenant_feature_flag_overrides')
    expect(global?.columns.find((c) => c.name === 'locked')?.kind).toBe('boolean')
    expect(tenant?.columns.some((c) => c.name === 'locked')).toBe(false)
  })
})

const AUTH_CONFIG = `export default {
  roles: {
    admin: { scope: 'global', permissions: ['*'] },
    member: { scope: 'global', permissions: ['*.viewAny', '*.view'] },
  },
  // Records no \`*\` pattern ever reaches.
  wildcardExclude: [
    'user',
    'auditEvent',
  ],
  newModelDefaults: 'inherit-role-patterns',
}
`

describe('installer: role wildcards (config/auth.ts)', () => {
  it('adds feature_flags to wildcardExclude once, grants nothing, and keeps it on uninstall', async () => {
    const root = skeleton()
    writeFileSync(join(root, 'config', 'auth.ts'), AUTH_CONFIG)
    const result = await runInstaller(installer, { projectRoot: root })
    const auth = read(root, 'config/auth.ts')
    expect(auth).toContain("    'auditEvent',\n    'feature_flags',\n  ],")
    // No role is granted either permission.
    expect(auth).not.toContain('feature_flags.')
    expect(result.messages.map((m) => m.message).join('\n')).toContain(
      "Added 'feature_flags' to wildcardExclude",
    )
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'config/auth.ts')).toBe(auth)
  })

  it('prints the manual step for an auth config it does not recognise, or a missing one', async () => {
    const odd = skeleton()
    writeFileSync(join(odd, 'config', 'auth.ts'), 'export default makeAuth()\n')
    const oddRun = await runInstaller(installer, { projectRoot: odd })
    expect(read(odd, 'config/auth.ts')).toBe('export default makeAuth()\n')
    expect(oddRun.messages.filter((m) => m.level === 'warn').map((m) => m.message)).toEqual([
      "config/auth.ts has no single wildcardExclude list to edit. Add 'feature_flags' to wildcardExclude in config/auth.ts, or a role with '*.update' can change global overrides.",
    ])
    const missing = skeleton()
    const missingRun = await runInstaller(installer, {
      projectRoot: missing,
      installedPackages: ['@strutvane/auth'],
    })
    expect(
      missingRun.messages.some((m) => m.level === 'warn' && m.message.includes('was not found')),
    ).toBe(true)
    const none = skeleton()
    const noneRun = await runInstaller(installer, { projectRoot: none })
    expect(noneRun.messages.some((m) => m.level === 'warn')).toBe(false)
  })

  it('edits only a single flat wildcardExclude list, in its own layout', () => {
    const edit = (source: string) => {
      const result = excludeResource(source, 'feature_flags')
      return 'source' in result ? result.source : result.refused
    }
    expect(edit("wildcardExclude: ['user'],")).toBe("wildcardExclude: ['user', 'feature_flags'],")
    expect(edit("wildcardExclude: ['user',],")).toBe("wildcardExclude: ['user', 'feature_flags',],")
    expect(edit('wildcardExclude: [],')).toBe("wildcardExclude: ['feature_flags'],")
    expect(edit('wildcardExclude: [\n  ],')).toBe("wildcardExclude: [\n    'feature_flags',\n  ],")
    expect(edit("wildcardExclude: [\n  'user'\n],")).toBe(
      "wildcardExclude: [\n  'user',\n  'feature_flags'\n],",
    )
    const done = 'wildcardExclude: ["feature_flags"]'
    expect(edit(done)).toBe(done)
    expect(edit('roles: {}')).toBe('unknown_shape')
    expect(edit("a: { wildcardExclude: ['x'] }, b: { wildcardExclude: ['y'] }")).toBe(
      'unknown_shape',
    )
    expect(edit('wildcardExclude: [list[0]]')).toBe('unknown_shape')
  })

  it('edits the JSON-shaped config create-strutvane writes (quoted key)', () => {
    const json = `export default ${JSON.stringify({ roles: {}, wildcardExclude: ['user', 'auditEvent'] }, null, 2)}\n`
    const result = excludeResource(json, 'feature_flags')
    expect('source' in result && result.source).toBe(
      'export default {\n  "roles": {},\n  "wildcardExclude": [\n    "user",\n    "auditEvent",\n    \'feature_flags\'\n  ]\n}\n',
    )
  })

  it('reads code, not comments: a trailing comment stays valid, a commented list or name never counts', () => {
    const edit = (source: string) => {
      const result = excludeResource(source, 'feature_flags')
      return 'source' in result ? result.source : result.refused
    }
    // A comment after the last item: the comma goes after the item, the new item after the comment.
    expect(edit("wildcardExclude: [\n  'user',\n  'session' // identity\n],")).toBe(
      "wildcardExclude: [\n  'user',\n  'session', // identity\n  'feature_flags'\n],",
    )
    expect(edit("wildcardExclude: [\n  'user', /* a, b */\n],")).toBe(
      "wildcardExclude: [\n  'user', /* a, b */\n  'feature_flags',\n],",
    )
    // A list in a comment is not the list.
    expect(edit("// wildcardExclude: ['user']\nwildcardExclude: EXCLUDES,")).toBe('unknown_shape')
    expect(edit("/* wildcardExclude: ['x'] */ wildcardExclude: ['user']")).toBe(
      "/* wildcardExclude: ['x'] */ wildcardExclude: ['user', 'feature_flags']",
    )
    // A name in a comment is not listed.
    expect(edit("wildcardExclude: ['user' /* 'feature_flags' later */]")).toBe(
      "wildcardExclude: ['user', 'feature_flags' /* 'feature_flags' later */]",
    )
    // A `//` inside a string is not a comment.
    expect(edit("note: 'http://x', wildcardExclude: ['user']")).toBe(
      "note: 'http://x', wildcardExclude: ['user', 'feature_flags']",
    )
  })

  it("refuses when a role grants 'feature_flags.*', which auth refuses for an excluded resource", async () => {
    const source =
      "roles: { ops: { permissions: ['feature_flags.*'] } },\nwildcardExclude: ['user'],"
    expect(excludeResource(source, 'feature_flags')).toEqual({ refused: 'action_wildcard' })
    // In a comment it doesn't count.
    expect(
      'source' in
        excludeResource(`// 'feature_flags.*'\n${source.split('\n')[1]}`, 'feature_flags'),
    ).toBe(true)
    const root = skeleton()
    writeFileSync(join(root, 'config', 'auth.ts'), source)
    const run = await runInstaller(installer, { projectRoot: root })
    expect(read(root, 'config/auth.ts')).toBe(source)
    expect(run.messages.find((m) => m.level === 'warn')?.message).toContain(
      "replace it with 'feature_flags.view' and 'feature_flags.update'",
    )
  })
})

describe('installer: table-name clash', () => {
  it('refuses, changing nothing, when the app already declares one of the tables', async () => {
    const root = skeleton()
    const theirs =
      "export default migration({ up(schema) { schema.create('feature_flag_overrides', (t) => { t.id() }) } })\n"
    mkdirSync(join(root, 'database', 'migrations', 'old'), { recursive: true })
    writeFileSync(join(root, 'database', 'migrations', 'old', '2025_01_01_flags.ts'), theirs)
    // The installer kit wraps the installer's error; ours is its cause.
    const failed = await runInstaller(installer, { projectRoot: root }).catch((e: unknown) => e)
    expect((failed as Error).cause).toMatchObject({
      code: 'feature_flags_table_clash',
      message: expect.stringContaining('database/migrations/old/2025_01_01_flags.ts'),
    })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, '.env')).toBe('APP_NAME=Shop\n')
  })

  it('names every clash, and finds models and raw SQL too', async () => {
    const root = skeleton()
    mkdirSync(join(root, 'app', 'models'), { recursive: true })
    writeFileSync(
      join(root, 'app', 'models', 'flag.model.ts'),
      "export const Flag = Model('tenant_feature_flag_overrides')\n",
    )
    writeFileSync(
      join(root, 'database', 'migrations', '2025_01_02_raw.ts'),
      'db.execute(`CREATE TABLE IF NOT EXISTS "public"."feature_flag_overrides" (id int)`)\n',
    )
    const failed = await runInstaller(installer, { projectRoot: root }).catch((e: unknown) => e)
    const error = (failed as Error).cause
    expect(error).toBeInstanceOf(FeatureFlagsInstallError)
    expect((error as Error).message).toContain(
      'Also: "tenant_feature_flag_overrides" in app/models/flag.model.ts.',
    )
  })

  it('recognises declarations, not columns or other tables', () => {
    expect(packageTablesIn("schema.rename('legacy', 'feature_flag_overrides')")).toEqual([
      'feature_flag_overrides',
    ])
    expect(packageTablesIn('create table `tenant_feature_flag_overrides` (')).toEqual([
      'tenant_feature_flag_overrides',
    ])
    expect(packageTablesIn("t.string('feature_flag_overrides')")).toEqual([])
    expect(packageTablesIn("schema.create('feature_flags', (t) => {})")).toEqual([])
  })

  it('skips its own migration, so a second run still succeeds', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    const again = await runInstaller(installer, { projectRoot: root })
    expect(again.messages.some((m) => m.message.includes('needs the table'))).toBe(false)
  })
})
