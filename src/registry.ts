/**
 * The app's declared flags, by name.
 *
 * Built once when the provider boots from what the app bound to `FeatureDefinitionsToken`. Two
 * flags with one name, a value that isn't a `defineFlag` result, or more than {@link MAX_FLAGS}
 * flags stop the boot: a duplicate would make "which definition wins" depend on list order.
 *
 * @module
 */
import { accepts, type Flag } from './define.ts'
import { FeatureFlagsError } from './errors.ts'
import { isFlagName } from './names.ts'

/** The most flags one app may declare. */
export const MAX_FLAGS = 500

/**
 * The declared flags.
 *
 * @example
 * const registry = new FlagRegistry([newCheckout, checkoutTheme])
 * registry.get('new-checkout') // newCheckout
 */
export class FlagRegistry {
  readonly #flags: ReadonlyMap<string, Flag>
  readonly #sorted: readonly Flag[]

  /**
   * @throws FeatureFlagsError `feature_flags_invalid_definition`
   */
  constructor(flags: readonly unknown[]) {
    if (!Array.isArray(flags) || flags.length > MAX_FLAGS)
      throw definitions(`a list of at most ${MAX_FLAGS} flags`)
    const map = new Map<string, Flag>()
    for (const [index, flag] of flags.entries()) {
      if (!isFlag(flag)) throw definitions(`defineFlag results only (item ${index} is not one)`)
      if (map.has(flag.name))
        throw definitions(`one flag per name (${flag.name} is declared twice)`)
      map.set(flag.name, flag)
    }
    this.#flags = map
    this.#sorted = Object.freeze(
      [...map.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    )
  }

  /** How many flags are declared. */
  get size(): number {
    return this.#flags.size
  }

  /**
   * The flag named `name`, or `undefined`.
   *
   * @example
   * registry.get('new-checkout')
   */
  get(name: string): Flag | undefined {
    return this.#flags.get(name)
  }

  /**
   * Is this exact definition the one registered under its name? (A definition object made
   * elsewhere with the same name is not: it may say something else.)
   *
   * @example
   * registry.owns(newCheckout) // true
   */
  owns(flag: Flag): boolean {
    return this.#flags.get(flag.name) === flag
  }

  /**
   * Every flag, sorted by name.
   *
   * @example
   * registry.all().map((flag) => flag.name)
   */
  all(): readonly Flag[] {
    return this.#sorted
  }

  /**
   * Every flag name, sorted.
   *
   * @example
   * registry.names() // ['beta-reports', 'new-checkout']
   */
  names(): readonly string[] {
    return this.#sorted.map((flag) => flag.name)
  }
}

/** Does `value` look like a frozen `defineFlag` result (checked, not trusted by shape alone)? */
function isFlag(value: unknown): value is Flag {
  if (typeof value !== 'object' || value === null || !Object.isFrozen(value)) return false
  const flag = value as Partial<Flag>
  return (
    isFlagName(flag.name) &&
    (flag.kind === 'boolean' || flag.kind === 'variant') &&
    Array.isArray(flag.variants) &&
    typeof flag.client === 'boolean' &&
    accepts(flag as Flag, flag.default)
  )
}

function definitions(expected: string): FeatureFlagsError {
  return new FeatureFlagsError('feature_flags_invalid_definition', {
    message: `FeatureDefinitionsToken must hold ${expected}.`,
  })
}
