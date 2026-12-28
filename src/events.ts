/**
 * The domain events the package emits after a change commits (RFC-0034 §4.4), on the framework's
 * event bus (`EventBusToken`; integration map mechanism 4).
 *
 * Payloads carry flag names, scopes and ids only (never names or emails). A listener that throws
 * is logged and never undoes the write. The bus is in-process today; delivery through the outbox
 * comes with RFC-0006, and an audit trail (`@strutvane/activity-log`) can listen to these.
 *
 * @module
 */
import type { ActorStamp, Logger } from '@strutvane/framework/contracts'
import type { EventBus } from '@strutvane/framework/core'
import { errorName } from './errors.ts'
import type { OverrideScope } from './scope.ts'

/** The event names. */
export const FEATURE_EVENTS: Readonly<{
  changed: 'feature_flag.changed'
  cleared: 'feature_flag.cleared'
  purged: 'feature_flags.purged'
}> = Object.freeze({
  changed: 'feature_flag.changed',
  cleared: 'feature_flag.cleared',
  purged: 'feature_flags.purged',
} as const)

/**
 * `feature_flag.changed` (version 1): an override was set. `previous` is `null` when there was none.
 *
 * @example
 * const payload: FlagChanged = { flag: 'new-checkout', scope: 'tenant', scopeId: '', value: true, previous: null }
 */
export interface FlagChanged {
  readonly flag: string
  readonly scope: OverrideScope
  readonly scopeId: string
  readonly value: boolean | string
  readonly previous: boolean | string | null
}

/**
 * `feature_flag.cleared` (version 1): an override was removed.
 *
 * @example
 * const payload: FlagCleared = { flag: 'new-checkout', scope: 'user', scopeId: '42', previous: true }
 */
export interface FlagCleared {
  readonly flag: string
  readonly scope: OverrideScope
  readonly scopeId: string
  readonly previous: boolean | string | null
}

/**
 * `feature_flags.purged` (version 1): overrides of these flags were removed.
 *
 * @example
 * const payload: FlagsPurged = { flags: ['old-banner'], removed: 3 }
 */
export interface FlagsPurged {
  readonly flags: readonly string[]
  readonly removed: number
}

/** Who caused a change, and in which tenant. */
export interface EventContext {
  readonly tenantId?: string | undefined
  readonly actor?: ActorStamp | undefined
}

/**
 * Emit one event; listener errors and a failing bus are logged, never thrown.
 *
 * @example
 * await emit(bus, logger, FEATURE_EVENTS.changed, payload, { tenantId })
 */
export async function emit(
  bus: EventBus<Record<string, unknown>> | undefined,
  logger: Logger,
  type: string,
  payload: FlagChanged | FlagCleared | FlagsPurged,
  context: EventContext = {},
): Promise<void> {
  if (bus === undefined) return
  try {
    const result = await bus.emit(type, payload, {
      ...(context.tenantId === undefined ? {} : { tenantId: context.tenantId }),
      ...(context.actor === undefined ? {} : { actor: context.actor }),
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
