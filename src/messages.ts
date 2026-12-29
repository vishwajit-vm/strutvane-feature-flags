/**
 * The package's message catalog (RFC-0003: messages come from catalogs, never hard-coded).
 *
 * - `feature_flags.screen.*`, `.column.*`, `.field.*`, `.tab.*`, `.filter.*`, `.scope.*`, `.link.*`:
 *   the labels of the admin screens (RFC-0016). The screen registrations name these **keys**; the
 *   framework resolves them per request in the request's locale, so an app rewords or translates
 *   the screens by defining the same keys in its own catalog, which always wins over a package's.
 * - `feature_flags.problem.<code>.title` / `.hint`: the problem titles and fixes (the same texts as
 *   {@link PROBLEMS}, under keys an app can translate).
 *
 * The provider registers {@link FEATURE_FLAGS_MESSAGES_EN} with `app.addMessages(…)`.
 *
 * @module
 */
import { defineMessages, type MessageCatalog } from '@strutvane/framework/core'
import { PROBLEMS } from './errors.ts'

const SCREEN_TEXTS: Readonly<Record<string, string>> = {
  'feature_flags.screen.title': 'Feature flags',
  'feature_flags.screen.description': 'Flags declared in code, their defaults and rollouts.',
  'feature_flags.screen.group': 'Settings',
  'feature_flags.screen.overrides_title': 'Feature flag overrides',
  'feature_flags.screen.overrides_description':
    'Values set for everyone, a plan, a team or a user. Change them through the API.',
  'feature_flags.column.name': 'Flag',
  'feature_flags.column.kind': 'Kind',
  'feature_flags.column.default': 'Default',
  'feature_flags.column.client': 'Browser',
  'feature_flags.column.flag': 'Flag',
  'feature_flags.column.scope': 'Scope',
  'feature_flags.column.scope_id': 'For',
  'feature_flags.column.value': 'Value',
  'feature_flags.column.updated': 'Updated',
  'feature_flags.field.description': 'Description',
  'feature_flags.field.variants': 'Variants',
  'feature_flags.field.rollout': 'Rollout',
  'feature_flags.field.resolver': 'Decided in code too',
  'feature_flags.field.stale': 'Stale',
  'feature_flags.field.created': 'Created',
  'feature_flags.tab.all': 'All',
  'feature_flags.filter.flag': 'Flag',
  'feature_flags.filter.scope': 'Scope',
  'feature_flags.filter.name': 'Name starts with',
  'feature_flags.scope.global': 'Everyone',
  'feature_flags.scope.plan': 'Plan',
  'feature_flags.scope.tenant': 'Team',
  'feature_flags.scope.user': 'User',
  'feature_flags.link.overrides': 'Overrides',
}

/**
 * The English texts, key → text.
 *
 * @example
 * FEATURE_FLAGS_MESSAGES['feature_flags.screen.title'] // 'Feature flags'
 */
export const FEATURE_FLAGS_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  ...SCREEN_TEXTS,
  ...Object.fromEntries(
    Object.entries(PROBLEMS).flatMap(([code, problem]) => [
      [`feature_flags.problem.${code}.title`, problem.title],
      [`feature_flags.problem.${code}.hint`, problem.hint],
    ]),
  ),
})

/**
 * The catalog in the framework's form, for `app.addMessages(FEATURE_FLAGS_MESSAGES_EN)` (the
 * provider does this). Package catalogs only fill keys the app doesn't define.
 *
 * @example
 * app.addMessages(FEATURE_FLAGS_MESSAGES_EN)
 */
export const FEATURE_FLAGS_MESSAGES_EN: MessageCatalog = defineMessages('en', {
  ...FEATURE_FLAGS_MESSAGES,
})
