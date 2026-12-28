/**
 * The domain events the package emits after a change commits (RFC-0034 §4.4), on the framework's
 * event bus (`EventBusToken`; integration map mechanism 4), plus one structured log line per change.
 *
 * - **One package namespace** (`feature_flags.*`, like `comments.*` and `logs.*`), so the names
 *   never meet the framework's `<model>.*` events of an app model called `FeatureFlag`.
 * - **`eventId`** is a UUIDv7, so consumers can deduplicate once the outbox (RFC-0006) delivers.
 *   **`tenantId`** is always present (`null` for global-table writes). **`actor`** (id and type
 *   only) is there when the change came over HTTP.
 * - Payloads carry flag names, scopes and ids only (never names or emails).
 *
 * **Why a log line too:** the bus is in-process and at-most-once today, so a crash between the
 * commit and the emit loses the event. The info line (flag, scope, scope id, actor id, tenant id)
 * goes through the framework's logger either way. A listener that throws is logged and never undoes
 * the write.
 *
 * @module
 */
import type { ActorStamp, Logger } from '@strutvane/framework/contracts'
import type { EventBus } from '@strutvane/framework/core'
import { errorName } from './errors.ts'
import type { OverrideScope } from './scope.ts'

/** The event names. */
export const FEATURE_EVENTS: Readonly<{
  changed: 'feature_flags.changed'
  cleared: 'feature_flags.cleared'
  purged: 'feature_flags.purged'
}> = Object.freeze({
  changed: 'feature_flags.changed',
  cleared: 'feature_flags.cleared',
  purged: 'feature_flags.purged',
} as const)

/** What every payload carries. */
interface EventBase {
  /** A UUIDv7: the same event delivered twice has the same id. */
  readonly eventId: string
  /** The tenant whose overrides changed; `null` for the global table. */
  readonly tenantId: string | null
  /** Who made the change (HTTP changes only). */
  readonly actor?: ActorStamp
}

/**
 * `feature_flags.changed` (version 1): an override was set. `previous` is `null` when there was none.
 *
 * @example
 * const payload: FlagChanged = { eventId: '0193…', flag: 'new-checkout', scope: 'tenant', scopeId: '', value: true, previous: null, locked: false, tenantId: '0193…' }
 */
export interface FlagChanged extends EventBase {
  readonly flag: string
  readonly scope: OverrideScope
  readonly scopeId: string
  readonly value: boolean | string
  readonly previous: boolean | string | null
  /** Is it a locked global override (the kill switch)? */
  readonly locked: boolean
}

/**
 * `feature_flags.cleared` (version 1): an override was removed.
 *
 * @example
 * const payload: FlagCleared = { eventId: '0193…', flag: 'new-checkout', scope: 'user', scopeId: '42', previous: true, tenantId: null }
 */
export interface FlagCleared extends EventBase {
  readonly flag: string
  readonly scope: OverrideScope
  readonly scopeId: string
  readonly previous: boolean | string | null
}

/**
 * `feature_flags.purged` (version 1): overrides of these flags were removed.
 *
 * @example
 * const payload: FlagsPurged = { eventId: '0193…', flags: ['old-banner'], removed: 3, tenantId: null }
 */
export interface FlagsPurged extends EventBase {
  readonly flags: readonly string[]
  readonly removed: number
}

/** What {@link emit} needs. */
export interface EmitDeps {
  readonly bus: EventBus<Record<string, unknown>> | undefined
  readonly logger: Logger
}

/** The log line of each event (fixed text; the fields say what changed). */
const LOG_LINES: Readonly<Record<string, string>> = Object.freeze({
  [FEATURE_EVENTS.changed]: 'feature-flags: an override was set',
  [FEATURE_EVENTS.cleared]: 'feature-flags: an override was cleared',
  [FEATURE_EVENTS.purged]: 'feature-flags: overrides were purged',
})

/**
 * Log one change and emit its event; listener errors and a failing bus are logged, never thrown.
 *
 * @example
 * await emit({ bus, logger }, FEATURE_EVENTS.changed, payload)
 */
export async function emit(
  deps: EmitDeps,
  type: string,
  payload: FlagChanged | FlagCleared | FlagsPurged,
): Promise<void> {
  const { bus, logger } = deps
  logger.info(LOG_LINES[type] ?? 'feature-flags: a change', logFields(payload))
  if (bus === undefined) return
  try {
    const result = await bus.emit(type, payload, {
      ...(payload.tenantId === null ? {} : { tenantId: payload.tenantId }),
      ...(payload.actor === undefined ? {} : { actor: payload.actor }),
    })
    for (const error of result.errors)
      logger.warn('feature-flags: an event listener failed', {
        event: type,
        error: errorName(error),
      })
  } catch (error) {
    logger.warn('feature-flags: an event could not be emitted', {
      event: type,
      error: errorName(error),
    })
  }
}

/** The fields of a change's log line: names and ids only, never values of other records. */
function logFields(payload: FlagChanged | FlagCleared | FlagsPurged): Record<string, unknown> {
  const common = {
    eventId: payload.eventId,
    tenantId: payload.tenantId,
    actorId: payload.actor?.id ?? null,
  }
  if ('flags' in payload) return { ...common, flags: payload.flags, removed: payload.removed }
  return {
    ...common,
    flag: payload.flag,
    scope: payload.scope,
    scopeId: payload.scopeId,
    ...('locked' in payload ? { locked: payload.locked } : {}),
  }
}
