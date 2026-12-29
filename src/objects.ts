/**
 * Small object helpers shared by the config and definition checks.
 *
 * @module
 */

/**
 * Is `value` a plain object (an object literal or `Object.create(null)`), not an array, a class
 * instance or `null`? Config and definitions accept only these, so a getter-laden class or a
 * proxy can't smuggle values past the checks.
 *
 * @example
 * isPlainObject({ a: 1 }) // true
 */
export function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Freeze `value` and everything it holds (functions are frozen as values, not walked).
 *
 * @example
 * const frozen = deepFreeze({ list: [1, 2] })
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}
