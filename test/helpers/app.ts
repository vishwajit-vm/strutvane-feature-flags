/**
 * Shared test setup: a real booted v2 `Application` with the feature-flags provider and a real
 * database (SQLite through `node:sqlite`, or PGlite: real PostgreSQL in WebAssembly). The
 * installer's own migration is replayed through the framework's real migration sandbox and run with
 * its real migrator, so the tenancy variant gets the tenant table and, on PostgreSQL, the ADR-0007
 * row-level-security policy.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
  Application,
  DatabaseConnectionToken,
  defineConfig,
  ServiceProvider,
} from '@strutvane/framework'
import {
  type Actor,
  type Decision,
  HTTP_HOOKS,
  type HttpRequestHookPayload,
  type LogFields,
  type Logger,
  type LogLevel,
  type Permission,
  type PermissionProvider,
} from '@strutvane/framework/contracts'
import {
  type Clock,
  ClockToken,
  EventBusToken,
  HooksToken,
  IdGeneratorToken,
  LoggerToken,
  PermissionProviderToken,
} from '@strutvane/framework/core'
import {
  Connection,
  pgliteDriver,
  registerSchema,
  replayInSandbox,
  runMigrations,
  runWithoutTenant,
  runWithTenant,
  sql,
  sqliteDriver,
  unsafeRaw,
} from '@strutvane/framework/database'
import { afterEach } from 'vitest'
import { type BooleanFlag, defineFlag, type Flag, type VariantFlag } from '../../src/define.ts'
import { features } from '../../src/facade.ts'
import { MIGRATION_FILE_NAME, migrationSource } from '../../src/install/stubs.ts'
import { FeatureFlagsServiceProvider } from '../../src/provider.ts'
import type { FeatureFlags } from '../../src/service.ts'
import { FeatureDefinitionsToken, FeaturePlanResolverToken } from '../../src/tokens.ts'
import type { PlanResolver } from '../../src/view.ts'

/** A generated 32-byte key (never a fixed test value). */
export const APP_KEY: string = `base64:${randomBytes(32).toString('base64')}`

/** Tenant ids (the framework requires UUIDs). */
export const TENANT_A = '01937e2a-0000-7000-8000-00000000000a'
export const TENANT_B = '01937e2a-0000-7000-8000-00000000000b'

/** The flags most suites declare. */
export const newCheckout: BooleanFlag = defineFlag('new-checkout', {
  default: false,
  client: true,
  tenantOverridable: true,
  description: 'The new checkout.',
})
export const theme: VariantFlag<'control' | 'blue' | 'green'> = defineFlag('checkout-theme', {
  variants: ['control', 'blue', 'green'],
  default: 'control',
  client: true,
  tenantOverridable: true,
})
/** Not tenantOverridable: with tenancy on, only the platform decides it. */
export const serverOnly: BooleanFlag = defineFlag('server-only', { default: true })
export const rolled: BooleanFlag = defineFlag('rolled', {
  default: false,
  rollout: { by: 'user', percent: 50 },
})
export const FLAGS: readonly Flag[] = [newCheckout, theme, serverOnly, rolled]

/** A logger that keeps every entry. */
export class MemoryLogger implements Logger {
  readonly entries: { level: LogLevel; message: string; fields: LogFields | undefined }[] = []
  trace(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'trace', message, fields })
  }
  debug(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'debug', message, fields })
  }
  info(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'info', message, fields })
  }
  warn(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'warn', message, fields })
  }
  error(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'error', message, fields })
  }
  fatal(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'fatal', message, fields })
  }
  child(): Logger {
    return this
  }
  isLevelEnabled(): boolean {
    return true
  }
  async flush(): Promise<void> {}
  /** Messages at one level. */
  messages(level: LogLevel): string[] {
    return this.entries.filter((e) => e.level === level).map((e) => e.message)
  }
}

/** A clock that only moves when told to. */
export class StepClock implements Clock {
  #now: number
  constructor(start: number = Date.UTC(2026, 11, 28, 10, 0, 0)) {
    this.#now = start
  }
  now(): number {
    return this.#now
  }
  advance(ms: number): void {
    this.#now += ms
  }
}

const temps: string[] = []
const cleanups: (() => Promise<void>)[] = []

/** A fresh temp folder, removed after the test. */
export function tempDir(prefix = 'feature-flags-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** An actor for `call()`; `tenantId` becomes the request's tenant (the test hook below). */
export function actor(id: string, roles: readonly string[] = [], tenantId?: string): Actor {
  return {
    id,
    type: 'user',
    roles: [...roles],
    attrs: {},
    ...(tenantId === undefined ? {} : { tenantId }),
  } as Actor
}

/** One permission check the test provider saw. */
export interface SeenCheck {
  readonly actor: string | undefined
  readonly permission: Permission
  readonly context: Readonly<Record<string, unknown>> | undefined
}

/**
 * A permission provider like an app's role map: `viewer` may view, `editor` may view and update,
 * `plan-editor` may update only plan overrides (via the context), anything else is denied.
 */
export class RolePermissions implements PermissionProvider {
  readonly seen: SeenCheck[] = []
  async can(
    who: Actor | null,
    action: Permission,
    _resource?: unknown,
    context?: Readonly<Record<string, unknown>>,
  ): Promise<Decision> {
    this.seen.push({ actor: who?.id, permission: action, context })
    const roles = who?.roles ?? []
    const allowed =
      (action === 'feature_flags.view' &&
        (roles.includes('viewer') || roles.includes('editor') || roles.includes('plan-editor'))) ||
      (action === 'feature_flags.update' &&
        (roles.includes('editor') ||
          (roles.includes('plan-editor') && context?.['scope'] === 'plan')))
    return { allowed, reason: allowed ? 'allow:test' : 'default-deny' }
  }
  async filterFor(): Promise<never> {
    throw new Error('not used')
  }
}

type Replay = Awaited<ReturnType<typeof replayInSandbox>>
const replays = new Map<boolean, Promise<Replay>>()

/** The replayed migration for a variant (the sandbox runs once per variant per file). */
function replayFor(tenancy: boolean): Promise<Replay> {
  let found = replays.get(tenancy)
  if (found === undefined) {
    found = (async () => {
      const dir = mkdtempSync(join(tmpdir(), 'feature-flags-migrations-'))
      writeFileSync(join(dir, MIGRATION_FILE_NAME), migrationSource(tenancy))
      try {
        // 60 s instead of the default 10 s: on a loaded machine the sandbox child alone can take
        // longer than 10 s to start.
        return await replayInSandbox(dir, { timeoutMs: 60_000 })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })()
    replays.set(tenancy, found)
  }
  return found
}

/** Database engines the suites run on. */
export type EngineName = 'sqlite' | 'pglite'

/** Options for {@link flagsApp}. */
export interface FlagsAppOptions {
  readonly engine?: EngineName
  readonly tenancy?: boolean
  /** `config/feature-flags.ts`; `null`: none at all. */
  readonly settings?: Readonly<Record<string, unknown>> | null
  /** The declared flags (default {@link FLAGS}); `null`: none bound. */
  readonly flags?: readonly unknown[] | null
  /** The permission provider (default {@link RolePermissions}); `null`: none bound. */
  readonly permissions?: PermissionProvider | null
  readonly planResolver?: PlanResolver
  /** Skip creating the tables. */
  readonly tables?: boolean
  /** Run as a non-owner role after migrating (PostgreSQL: row-level security applies). */
  readonly runtimeRole?: boolean
  /** APP_ENV (default testing). */
  readonly environment?: string
  /** More config files by key (for example `auth`, as `config/auth.ts` would give it). */
  readonly config?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  /** Rebind the framework's id generator (default: its UUIDv7 one). */
  readonly ids?: () => string
}

/** What {@link flagsApp} returns. */
export interface FlagsApp {
  readonly app: Application
  readonly logger: MemoryLogger
  readonly clock: StepClock
  readonly connection: Connection
  readonly permissions: PermissionProvider | null
  readonly events: { type: string; payload: unknown; tenantId: string | undefined }[]
  call(
    method: string,
    path: string,
    init?: {
      readonly actor?: Actor | null
      readonly body?: unknown
      readonly raw?: string
      readonly headers?: Record<string, string>
    },
  ): Promise<Response>
  json(
    method: string,
    path: string,
    init?: { readonly actor?: Actor | null; readonly body?: unknown; readonly raw?: string },
  ): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }>
  /** Run `work` inside the app, in `tenant` when given, with the app's service. */
  as<T>(tenant: string | undefined, work: (service: FeatureFlags) => Promise<T>): Promise<T>
  /** Run raw SQL as the connection's role, outside any tenant (test inspection). */
  raw(statement: ReturnType<typeof sql>): Promise<Record<string, unknown>[]>
}

/** A real Application with the feature-flags provider, booted. */
export async function flagsApp(options: FlagsAppOptions = {}): Promise<FlagsApp> {
  const tenancy = options.tenancy ?? false
  const engine = options.engine ?? 'sqlite'
  const basePath = tempDir('feature-flags-app-')
  mkdirSync(join(basePath, 'storage', 'framework'), { recursive: true })
  mkdirSync(join(basePath, 'storage', 'logs'), { recursive: true })
  const replay = await replayFor(tenancy)
  const connection =
    engine === 'sqlite'
      ? new Connection(sqliteDriver(':memory:'))
      : new Connection(pgliteDriver(await PGlite.create()))
  cleanups.push(() => connection.close())
  if (options.tables !== false) await runMigrations(connection, replay)
  if (options.runtimeRole === true && engine === 'pglite') {
    await runWithoutTenant('test setup', async () => {
      await connection.run(sql`CREATE ROLE app_runtime NOLOGIN`)
      await connection.run(sql`GRANT USAGE ON SCHEMA public TO app_runtime`)
      await connection.run(
        sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(
        sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(sql`SET ROLE app_runtime`)
    })
  }
  registerSchema({
    version: 1,
    tables:
      options.tables === false
        ? {}
        : Object.fromEntries(replay.state.tables.map((table) => [table.name, table])),
  })
  const flags = options.flags === undefined ? FLAGS : options.flags
  const events: FlagsApp['events'] = []
  class TestProvider extends ServiceProvider {
    override register(app: Application): void {
      if (flags !== null) app.container.value(FeatureDefinitionsToken, flags)
      if (options.planResolver !== undefined)
        app.container.value(FeaturePlanResolverToken, options.planResolver)
    }
    override boot(app: Application): void {
      // The auth package's job in a real app: the actor's tenant becomes the request's tenant.
      app.make(HooksToken).on(
        HTTP_HOOKS.request,
        (payload) => {
          const p = payload as HttpRequestHookPayload
          const tenantId = (p.actor as { tenantId?: string } | null)?.tenantId
          if (tenantId === undefined) return undefined
          return { ...p, tenant: { id: tenantId } } as HttpRequestHookPayload
        },
        { name: 'test.tenant' },
      )
      if (app.container.has(EventBusToken)) {
        const bus = app.make(EventBusToken)
        for (const type of [
          'feature_flags.changed',
          'feature_flags.cleared',
          'feature_flags.purged',
        ])
          bus.on(type, (event) => {
            events.push({ type, payload: event.payload, tenantId: event.tenantId })
          })
      }
    }
  }
  const settings = options.settings === undefined ? {} : options.settings
  const environment = options.environment ?? 'testing'
  const app = Application.configure({
    basePath,
    env: { APP_ENV: environment, APP_KEY, APP_URL: 'http://localhost' },
  })
    .withConfig({
      app: defineConfig(() => ({
        name: 'feature-flags',
        env: environment,
        debug: false,
        url: 'http://localhost',
        key: APP_KEY,
      })),
      tenancy: defineConfig(() => ({ enabled: tenancy, column: 'tenant_id' })),
      ...(settings === null ? {} : { featureFlags: defineConfig(() => settings) }),
      ...Object.fromEntries(
        Object.entries(options.config ?? {}).map(([key, value]) => [
          key,
          defineConfig(() => value),
        ]),
      ),
    })
    .withProviders([TestProvider, FeatureFlagsServiceProvider])
    .create()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  const permissions =
    options.permissions === undefined ? new RolePermissions() : options.permissions
  app.container.value(LoggerToken, logger)
  app.container.value(ClockToken, clock)
  if (options.ids !== undefined) app.container.value(IdGeneratorToken, options.ids)
  app.container.value(DatabaseConnectionToken, connection)
  if (permissions !== null) app.container.value(PermissionProviderToken, permissions)
  await app.boot()
  cleanups.push(async () => {
    await app.shutdown()
  })
  const call: FlagsApp['call'] = (method, path, init = {}) => {
    const { actor: who = null, body, raw } = init
    const text = raw ?? (body === undefined ? undefined : JSON.stringify(body))
    return app.handle(
      new Request(`http://localhost${path}`, {
        method,
        ...(text === undefined
          ? {}
          : { body: text, headers: { 'content-type': 'application/json', ...init.headers } }),
      }),
      { testing: { withoutCsrf: true, ...(who === null ? {} : { actor: who }) } },
    )
  }
  return {
    app,
    logger,
    clock,
    connection,
    permissions,
    events,
    call,
    async json(method, path, init) {
      const response = await call(method, path, init)
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
        headers: response.headers,
      }
    },
    as(tenant, work) {
      return app.run(() =>
        tenant === undefined ? work(features()) : runWithTenant(tenant, () => work(features())),
      )
    },
    async raw(statement) {
      const result = await runWithoutTenant('test inspection', () =>
        connection.run(unsafeRaw('test inspection', statement)),
      )
      return result.rows.map((row) => ({ ...row }))
    },
  }
}
