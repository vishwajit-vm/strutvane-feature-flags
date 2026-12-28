/**
 * `config/feature-flags.ts`, validated once at boot.
 *
 * Unknown keys are refused (a typo such as `permission` for `permissions` must not silently fall
 * back to defaults), and so is every value outside its documented shape: a wrong setup is a boot
 * error that names the setting, never a quiet hole.
 *
 * @module
 */
import type { Permission } from '@strutvane/framework/contracts'
import { FeatureFlagsError } from './errors.ts'
import { PERMISSION_NAME, PLAN_NAME } from './names.ts'
import { isPlainObject } from './objects.ts'

/** The config key (`config/feature-flags.ts`, listed as `featureFlags` in `config/index.ts`). */
export const CONFIG_KEY = 'featureFlags'

/** The default API path. Its last segment starts with `_` so it never meets a resource route. */
export const DEFAULT_PATH = '/api/_features'

/** The default permission names (two-part, the shape auth's role maps grant). */
export const DEFAULT_PERMISSIONS: Readonly<{ view: Permission; update: Permission }> =
  Object.freeze({ view: 'feature_flags.view', update: 'feature_flags.update' })

/** The most plans `plans` may list. */
export const MAX_PLANS = 100

/**
 * The resolved settings.
 *
 * @example
 * resolveSettings({ plans: ['free', 'pro'] }).store // 'database'
 */
export interface FeatureFlagsSettings {
  /** Where overrides are kept: the database, or process memory (tests only). */
  readonly store: 'database' | 'memory'
  readonly path: string
  /** Serve the HTTP API (default `true`). */
  readonly routes: boolean
  /** Register the admin screens (default `true`). */
  readonly screens: boolean
  /** Let guests read client flags with the global scope (default `false`). */
  readonly clientGuests: boolean
  /** Allowed plan names, or `null` for any valid name. */
  readonly plans: readonly string[] | null
  readonly permissions: Readonly<{ view: Permission; update: Permission }>
}

const KNOWN_KEYS = [
  'store',
  'path',
  'routes',
  'screens',
  'clientGuests',
  'plans',
  'permissions',
] as const

/**
 * Validate `config/feature-flags.ts` (or nothing: every value has a default).
 *
 * @throws FeatureFlagsError `feature_flags_invalid_config`, naming the setting
 * @example
 * resolveSettings({ store: 'memory', plans: ['free', 'pro'] })
 */
export function resolveSettings(input: unknown): FeatureFlagsSettings {
  const raw = input ?? {}
  if (!isPlainObject(raw)) throw setting('(root)', 'an object')
  for (const key of Object.keys(raw))
    if (!(KNOWN_KEYS as readonly string[]).includes(key))
      throw setting(key.slice(0, 64), `one of the known settings (${KNOWN_KEYS.join(', ')})`)
  return Object.freeze({
    store: store(raw['store']),
    path: path(raw['path']),
    routes: bool(raw['routes'], 'routes', true),
    screens: bool(raw['screens'], 'screens', true),
    clientGuests: bool(raw['clientGuests'], 'clientGuests', false),
    plans: plans(raw['plans']),
    permissions: permissions(raw['permissions']),
  })
}

function store(raw: unknown): 'database' | 'memory' {
  if (raw === undefined) return 'database'
  if (raw !== 'database' && raw !== 'memory')
    throw setting('store', "'database' or 'memory' (FEATURE_FLAGS_STORE)")
  return raw
}

function path(raw: unknown): string {
  if (raw === undefined) return DEFAULT_PATH
  if (typeof raw !== 'string' || !/^(?:\/[A-Za-z0-9_-]{1,50}){1,5}$/.test(raw))
    throw setting('path', `a path such as ${DEFAULT_PATH} (segments of letters, digits, _ and -)`)
  if (!(raw.split('/').at(-1) ?? '').startsWith('_'))
    throw setting(
      'path',
      `a path whose last segment starts with _ (such as ${DEFAULT_PATH}), so it never shadows a resource route`,
    )
  return raw
}

function plans(raw: unknown): readonly string[] | null {
  if (raw === undefined || raw === null) return null
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > MAX_PLANS ||
    !raw.every((item) => typeof item === 'string' && PLAN_NAME.test(item))
  )
    throw setting('plans', `null, or a list of 1 to ${MAX_PLANS} lowercase plan names`)
  return Object.freeze([...new Set(raw as string[])])
}

function permissions(raw: unknown): Readonly<{ view: Permission; update: Permission }> {
  if (raw === undefined) return DEFAULT_PERMISSIONS
  if (!isPlainObject(raw)) throw setting('permissions', '{ view, update }')
  for (const key of Object.keys(raw))
    if (key !== 'view' && key !== 'update')
      throw setting(`permissions.${key.slice(0, 64)}`, 'view or update')
  const name = (key: 'view' | 'update'): Permission => {
    const value = raw[key] ?? DEFAULT_PERMISSIONS[key]
    if (typeof value !== 'string' || !PERMISSION_NAME.test(value))
      throw setting(`permissions.${key}`, 'a two-part permission such as feature_flags.view')
    return value as Permission
  }
  return Object.freeze({ view: name('view'), update: name('update') })
}

function bool(raw: unknown, name: string, fallback: boolean): boolean {
  if (raw === undefined) return fallback
  if (typeof raw !== 'boolean') throw setting(name, 'true or false')
  return raw
}

function setting(name: string, expected: string): FeatureFlagsError {
  return new FeatureFlagsError('feature_flags_invalid_config', {
    message: `config/feature-flags.ts: ${name} must be ${expected}.`,
  })
}
