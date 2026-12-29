/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A09: Payload composition of the commerce service.
 *
 * - lifecycle is the A02 service over the Payload record store, with
 *   the A04 package runtime registered into it — an offer's checkout
 *   is gated on the plugin's effective state, recorded grants and
 *   runtime health, exactly as the frozen contract requires;
 * - facts, orders, the entitlement ledger, the outbox and delivery
 *   rows live in the integrations-owned Payload collections
 *   (commerce-store.ts) — one database, one commit sequence, no
 *   dual-write between separate databases;
 * - the delivery transport resolves exactly one consumer of record
 *   per plugin key (see CompositeCommerceTransport): a staged
 *   package's worker, or — only when no package is staged for the
 *   key — the in-process native consumer (native-commerce.ts). Only
 *   that consumer's ack delivers the event; a refusal is the
 *   delivery outcome, never a cue to try another consumer, and a
 *   plugin with no consumer of record keeps its delivery rows
 *   pending for the pump instead of losing events;
 * - operator alerts land as `activity-events` of type
 *   `extension.commerce.alert` (the same operator surface A08's
 *   workflow notifications use); audit writes the shared
 *   `integration-audit-events` store.
 */
import {
  ExtensionCommerceService,
  commerceOffers,
  type CommerceAlert,
  type CommerceAlertSink,
  type CommerceAuditEntry,
  type CommerceAuditSink,
  type CommerceEventTransport,
} from './commerce'
import {
  PayloadCommerceDeliveryStore,
  PayloadCommerceEntitlementStore,
  PayloadCommerceFactStore,
  PayloadCommerceOrderStore,
  PayloadCommerceOutboxStore,
} from './commerce-store'
import { createExtensionLifecycleService } from './discovery'
import { commerceConsumer, ensureNativeCommerce } from './native-commerce'
import { sharedPackageRuntime } from './package-runtime'
import { PayloadExtensionRecordStore } from './payload-store'
import { composePayloadRecordsChannel } from './surface-service'

/**
 * The composite delivery transport: delivery identity is per
 * consumer, and each plugin key has exactly one consumer of record.
 *
 * An outbox event is addressed to a plugin, and the consumer
 * protocol's inbox is that plugin's own — so the native consumer
 * registered for a key and a staged package's worker are two
 * incarnations of the SAME consumer (the plugin running in-process
 * vs. as a supervised package), never two subscribers. Ownership is
 * therefore exclusive, resolved per delivery:
 *
 * - A staged package owns its key. When the A04 runtime knows the
 *   plugin, the package worker is the consumer of record: its ack —
 *   after its own commit — is the only ack that delivers the event,
 *   and its refusal is the delivery outcome in full (the pump
 *   retries, then dead-letters with the refusal's diagnosis, per
 *   A08-fix-2). The transport NEVER falls through to another
 *   consumer registered under the same key: an ack from a different
 *   consumer would record a delivery the plugin never applied —
 *   the F-08 symptom, one layer up (B06-rerun-3, F-10: the native
 *   workshops inbox acked events a hook-less staged workshops
 *   package had refused, the cursor advanced, reconcile stayed
 *   silent, and the events were consumed beyond the package's
 *   recovery).
 * - A native consumer registered for a key with no staged package
 *   is that key's consumer of record — the A09 reference path,
 *   where the plugin runs in-tree.
 * - No consumer of record: unavailable; the delivery row stays
 *   pending for the pump.
 */
export class CompositeCommerceTransport implements CommerceEventTransport {
  async deliver(plugin: string, event: Parameters<CommerceEventTransport['deliver']>[1]) {
    const runtime = sharedPackageRuntime()
    if (runtime && runtime.knownPlugins().includes(plugin)) {
      // The staged package owns this key: its outcome — ack or
      // refusal, with the refusal's reason (A08-fix-2: a package
      // with no onEvent hook names it) — IS the delivery outcome.
      const result = await runtime.deliverEvent(plugin, event)
      return { delivered: result.delivered, duplicate: result.duplicate, error: result.error }
    }
    const inbox = commerceConsumer(plugin)
    if (inbox) {
      const result = inbox.receive(event)
      if (result.ack) return { delivered: true, duplicate: result.duplicate === true }
      return { delivered: false, duplicate: false, error: 'consumer rejected the event' }
    }
    return { delivered: false, duplicate: false, error: 'no consumer reachable for this plugin' }
  }
}

class PayloadCommerceAlertSink implements CommerceAlertSink {
  constructor(private readonly payload: any) {}

  async alert(alert: CommerceAlert): Promise<void> {
    await this.payload
      .create({
        collection: 'activity-events',
        data: {
          site: alert.siteId,
          type: 'extension.commerce.alert',
          actor: { kind: 'extension-commerce', plugin: alert.plugin },
          object: { orderId: alert.orderId },
          payload: { kind: alert.kind, detail: alert.detail },
          occurredAt: alert.occurredAt,
        },
        overrideAccess: true,
      })
      .catch(() => null)
  }
}

class PayloadCommerceAuditSink implements CommerceAuditSink {
  constructor(private readonly payload: any) {}

  async record(entry: CommerceAuditEntry): Promise<void> {
    const siteId = entry.subject.siteId
    if (typeof siteId !== 'string' || !siteId) return
    await this.payload
      .create({
        collection: 'integration-audit-events',
        data: {
          site: siteId,
          action: entry.action,
          subject: entry.subject,
          outcome: entry.outcome,
          occurredAt: entry.occurredAt,
        },
        overrideAccess: true,
      })
      .catch(() => null)
  }
}

export async function createPayloadCommerceService(
  payload: any,
): Promise<ExtensionCommerceService> {
  ensureNativeCommerce()
  const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
  const packageRuntime = sharedPackageRuntime()
  if (packageRuntime) packageRuntime.registerInto(lifecycle)
  await lifecycle.hydrate()
  // A07-fix-2: the event path serves records-backed consumers too —
  // a worker answering a delivered event may write through
  // `context.records`. Compose the channel through the one shared
  // point so an event-first process serves records exactly like an
  // invoke-first one (B06-rerun-3, F-11).
  if (packageRuntime) composePayloadRecordsChannel(payload, lifecycle)

  return new ExtensionCommerceService({
    lifecycle,
    offers: () => commerceOffers(),
    facts: new PayloadCommerceFactStore(payload),
    orders: new PayloadCommerceOrderStore(payload),
    entitlements: new PayloadCommerceEntitlementStore(payload),
    outbox: new PayloadCommerceOutboxStore(payload),
    deliveries: new PayloadCommerceDeliveryStore(payload),
    transport: new CompositeCommerceTransport(),
    alerts: new PayloadCommerceAlertSink(payload),
    audit: new PayloadCommerceAuditSink(payload),
  })
}
