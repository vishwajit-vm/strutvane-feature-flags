/**
 * The name rules for every identifier the feature-flags package accepts: flag names, variants,
 * plans, user ids, tenant ids, permission names, and the package's own table names.
 *
 * **Why so strict?** These strings reach URLs, message catalog keys, log fields and SQL (always as
 * bound values, never as identifiers). Anything outside the patterns is refused, never escaped, so
 * an odd value can't become a second spelling of a flag or a way into another scope.
 *
 * @module
 */

/** A flag name: lowercase words joined by single `-`, `_` or `.`, at most 64 characters. */
export const FLAG_NAME: RegExp = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/

/** The longest flag name. */
export const MAX_FLAG_NAME = 64

/** A variant of a variant flag (`control`, `blue-v2`). */
export const VARIANT_NAME: RegExp = /^[a-z][a-z0-9_-]{0,31}$/

/** A plan name (`free`, `pro`, `enterprise`), as the app's plan resolver answers it. */
export const PLAN_NAME: RegExp = /^[a-z][a-z0-9_-]{0,63}$/

/**
 * A user id in a scope or an override: what the identity layer uses as `Actor.id` (an integer, a
 * UUID, a prefixed id, an OIDC subject such as `google-oauth2|123`). Never an email address (`@`
 * is refused), at most 128 characters.
 */
export const USER_ID: RegExp = /^[A-Za-z0-9][A-Za-z0-9_.:|-]{0,127}$/

/** A tenant id: a UUID, the framework's rule for tenant ids. */
export const TENANT_ID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A permission name: two-part `<resource>.<action>`, the shape auth's role maps grant. */
export const PERMISSION_NAME: RegExp = /^[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$/

/**
 * An override id in a URL: a UUID as the framework's `IdGenerator` writes it (lowercase hex, version
 * 7). Only this exact spelling is accepted, so a case-folding engine can never match another id.
 */
export const OVERRIDE_ID: RegExp =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The global table: global and plan overrides (and user overrides when tenancy is off). */
export const GLOBAL_TABLE = 'feature_flag_overrides'

/** The tenant table (tenancy only): tenant and user overrides, with row-level security. */
export const TENANT_TABLE = 'tenant_feature_flag_overrides'

/** The package name screens are registered for (it owns the screen id prefix `feature-flags`). */
export const PACKAGE_NAME = '@strutvane/feature-flags'

/**
 * Is `name` a valid flag name?
 *
 * @example
 * isFlagName('new-checkout') // true
 */
export function isFlagName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_FLAG_NAME && FLAG_NAME.test(name)
}
