/**
 * The admin screens (RFC-0016), registered with the framework's screen registry and drawn by
 * `@strutvane/ui` from the JSON API. The package ships no UI code of its own.
 *
 * - `feature-flags`: every declared flag (name, kind, default, browser-visible), with its
 *   description, variants and rollout in the detail panel, and a link to its overrides.
 * - `feature-flags.overrides`: the overrides the viewer's request reaches (RFC-0034 §8.2), newest
 *   first, with a tab per scope.
 *
 * **Read-only.** The framework's screen types (`table-timeline`, `widget-grid`) have no actions
 * yet (RFC-0034 §11 gap 3), so overrides are changed through `PUT`/`DELETE` on the API (or app
 * code); the screens show the result.
 *
 * **Who sees them:** `permission` is the view permission (the API checks it again on every request),
 * `audience: 'any'` (a tenant admin sees their tenant's overrides, a platform admin the global
 * ones), never guests.
 *
 * **Labels** are `feature_flags.*` catalog keys (`src/messages.ts`).
 *
 * @module
 */
import type {
  ScreenRegistration,
  ScreenText,
  TableTimelineScreen,
} from '@strutvane/framework/contracts'
import { MAX_FLAG_NAME } from './names.ts'
import { OVERRIDE_SCOPES } from './scope.ts'
import type { FeatureFlagsSettings } from './settings.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './store/types.ts'

/** The flags screen's id (the package owns the prefix `feature-flags`). */
export const FLAGS_SCREEN_ID = 'feature-flags'

/** The overrides screen's id. */
export const OVERRIDES_SCREEN_ID = 'feature-flags.overrides'

/** A catalog key as a screen label (the package registers every key). */
function t(key: string): ScreenText {
  return { key: `feature_flags.${key}` }
}

const PAGE = { default: DEFAULT_PAGE_SIZE, max: MAX_PAGE_SIZE } as const

/**
 * The flags screen. Flags are listed by name (`oldest-first` is the screen contract's word for
 * "in the API's order"); `updatedAt` is always `null`, because flags are declared in code.
 *
 * @example
 * flagsScreen({ path: '/api/_features' }).list.endpoint // '/api/_features/admin/flags'
 */
export function flagsScreen(
  settings: Pick<FeatureFlagsSettings, 'path'>,
): TableTimelineScreen<ScreenText> {
  const base = `${settings.path}/admin/flags`
  return {
    id: FLAGS_SCREEN_ID,
    type: 'table-timeline',
    typeVersion: 1,
    path: '/feature-flags',
    title: t('screen.title'),
    description: t('screen.description'),
    nav: { group: t('screen.group'), icon: 'flag', order: 40 },
    list: {
      endpoint: base,
      cursorParam: 'cursor',
      limitParam: 'limit',
      pageSize: PAGE,
      order: 'oldest-first',
    },
    rowKey: 'name',
    timeField: 'updatedAt',
    columns: [
      { key: 'name', label: t('column.name'), format: 'id' },
      { key: 'kind', label: t('column.kind'), format: 'badge' },
      { key: 'default', label: t('column.default'), format: 'text' },
      { key: 'client', label: t('column.client'), format: 'badge' },
    ],
    filters: [{ kind: 'text', param: 'q', label: t('filter.name'), maxLength: MAX_FLAG_NAME }],
    detail: {
      endpoint: `${base}/{name}`,
      fields: [
        { key: 'description', label: t('field.description'), format: 'text' },
        { key: 'variants', label: t('field.variants'), format: 'json' },
        { key: 'rollout', label: t('field.rollout'), format: 'json' },
        { key: 'resolver', label: t('field.resolver'), format: 'badge' },
      ],
    },
    links: [
      {
        from: 'row',
        label: t('link.overrides'),
        screen: OVERRIDES_SCREEN_ID,
        filters: { flag: '{name}' },
      },
    ],
  }
}

/**
 * The overrides screen.
 *
 * @example
 * overridesScreen({ path: '/api/_features' }).detail?.endpoint // '/api/_features/admin/overrides/{id}'
 */
export function overridesScreen(
  settings: Pick<FeatureFlagsSettings, 'path'>,
): TableTimelineScreen<ScreenText> {
  const base = `${settings.path}/admin/overrides`
  return {
    id: OVERRIDES_SCREEN_ID,
    type: 'table-timeline',
    typeVersion: 1,
    path: '/feature-flags/overrides',
    title: t('screen.overrides_title'),
    description: t('screen.overrides_description'),
    nav: { group: t('screen.group'), icon: 'adjustments', order: 41 },
    list: {
      endpoint: base,
      cursorParam: 'cursor',
      limitParam: 'limit',
      pageSize: PAGE,
      order: 'newest-first',
    },
    rowKey: 'id',
    timeField: 'updatedAt',
    columns: [
      { key: 'flag', label: t('column.flag'), format: 'id' },
      { key: 'scope', label: t('column.scope'), format: 'badge' },
      { key: 'scopeId', label: t('column.scope_id'), format: 'id' },
      { key: 'value', label: t('column.value'), format: 'text' },
      { key: 'updatedAt', label: t('column.updated'), format: 'datetime' },
    ],
    filters: [
      { kind: 'text', param: 'flag', label: t('filter.flag'), maxLength: MAX_FLAG_NAME },
      {
        kind: 'enum',
        param: 'scope',
        label: t('filter.scope'),
        options: OVERRIDE_SCOPES.map((scope) => ({ value: scope, label: t(`scope.${scope}`) })),
      },
    ],
    tabs: [
      { id: 'all', label: t('tab.all'), filters: {} },
      ...OVERRIDE_SCOPES.map((scope) => ({
        id: scope,
        label: t(`scope.${scope}`),
        filters: { scope },
      })),
    ],
    detail: {
      endpoint: `${base}/{id}`,
      fields: [
        { key: 'flag', label: t('column.flag'), format: 'id' },
        { key: 'scope', label: t('column.scope'), format: 'badge' },
        { key: 'scopeId', label: t('column.scope_id'), format: 'id' },
        { key: 'value', label: t('column.value'), format: 'text' },
        { key: 'stale', label: t('field.stale'), format: 'badge' },
        { key: 'createdAt', label: t('field.created'), format: 'datetime' },
        { key: 'updatedAt', label: t('column.updated'), format: 'datetime' },
      ],
    },
  }
}

/**
 * The two registrations the provider adds.
 *
 * @example
 * for (const registration of screenRegistrations(settings)) registry.for(PACKAGE_NAME).add(registration)
 */
export function screenRegistrations(
  settings: Pick<FeatureFlagsSettings, 'path' | 'permissions'>,
): readonly ScreenRegistration[] {
  return [flagsScreen(settings), overridesScreen(settings)].map((screen) => ({
    screen,
    permission: settings.permissions.view,
    audience: 'any',
  }))
}
