/**
 * EXTENSION-PRO A09: the workbook's own example plugin —
 * `example.workshops` — gains its commerce presence.
 *
 * The workshops descriptor is the A01 fixture's plugin, authored here
 * in code next to a manifest that actually provides the commerce
 * capabilities, so the offer/checkout/outbox path has a real native
 * contribution set to sell, gate and deliver to:
 *
 * - one published one-time offer (the workbook's `class-1` seat) and
 *   one subscription offer (membership with renewal settlements);
 * - a reference consumer running the frozen protocol's inbox rules —
 *   the same decision procedure Agent B's consumers implement against
 *   the replay feed.
 *
 * The workshops manifest is discovered into a commerce service's
 * lifecycle by composition code that wants it live (tests, and any
 * future in-tree enablement); it is deliberately NOT added to the
 * global discovery set — in production this plugin arrives as an A04
 * staged package, whose runtime discovery registers it everywhere.
 */
import type { ExtensionDescriptorV1 } from './contract-v1'
import type { ExtensionManifest } from './contracts'
import { CommerceEventInbox, registerCommerceOffer, type CommerceOffer } from './commerce'
import { registerNativeDescriptor } from './surfaces'

export const WORKSHOPS_PLUGIN = 'example.workshops'

export const workshopsManifest: ExtensionManifest = {
  key: WORKSHOPS_PLUGIN,
  version: '1.2.0',
  family: 'module',
  compatibleCore: '^0.1.0',
  compatibleSchema: '^1.0.0',
  dependencies: [],
  conflicts: [],
  provides: ['commerce.orders', 'payments.checkout.one_time', 'payments.subscription.recurring'],
  requires: [],
  permissions: [],
  configSchema: { version: 1, jsonSchema: { type: 'object', additionalProperties: false } },
  migrations: { owner: WORKSHOPS_PLUGIN, versions: [] },
  failureMode: 'degraded',
  dataOwner: WORKSHOPS_PLUGIN,
  exportOwner: WORKSHOPS_PLUGIN,
  retention: 'module-owned',
  uninstall: 'retain',
  budget: {
    baseline: 'one supervised worker',
    peak: 'burst of four concurrent commands',
    separateWorker: true,
    externalProvider: false,
    concurrency: 4,
    degradedMode: 'cached availability; booking commands unavailable',
  },
}

export const workshopsDescriptor: ExtensionDescriptorV1 = {
  kind: 'renegade.extension-descriptor',
  protocol: 1,
  plugin: WORKSHOPS_PLUGIN,
  versions: {
    release: workshopsManifest.version,
    contract: 1,
    sdkRange: '^0.1.0',
    coreRange: workshopsManifest.compatibleCore,
    schemaRange: workshopsManifest.compatibleSchema,
    dataRevision: workshopsManifest.configSchema.version,
  },
  family: workshopsManifest.family,
  publisher: {
    keyId: 'publisher-example',
    digest: `sha256:${'a1'.repeat(32)}`,
  },
  manifest: workshopsManifest,
  commands: [
    {
      id: 'booking.reserve',
      kind: 'command',
      grants: ['booking.reserve'],
      idempotency: 'required',
    },
    { id: 'booking.availability', kind: 'read', grants: [], idempotency: 'none' },
  ],
  contributions: [
    {
      id: 'example.workshops.booking-panel',
      surface: 'account',
      label: 'Workshop bookings',
      requiredGrants: ['booking.reserve'],
      propsVersion: 1,
      view: {
        primitive: 'table',
        props: { columns: ['Workshop', 'Starts', 'Seats'], rows: [] },
      },
    },
    {
      id: 'example.workshops.availability-note',
      surface: 'public',
      label: 'Availability',
      requiredGrants: [],
      propsVersion: 1,
      view: {
        primitive: 'progress',
        props: { label: 'Seats remaining', max: 100, value: 0 },
      },
    },
  ],
  propMigrations: [],
}

export const workshopsIntroOffer: CommerceOffer = {
  id: 'example.workshops.intro-class',
  plugin: WORKSHOPS_PLUGIN,
  label: 'Intro workshop seat',
  kind: 'one-time',
  entitlement: 'workshops.access',
  amountMinor: '2500',
  currency: 'USD',
  revision: 'class-1',
  published: true,
  checkoutCapability: 'payments.checkout.one_time',
}

export const workshopsMembershipOffer: CommerceOffer = {
  id: 'example.workshops.membership',
  plugin: WORKSHOPS_PLUGIN,
  label: 'Workshop membership',
  kind: 'subscription',
  entitlement: 'workshops.member',
  amountMinor: '900',
  currency: 'USD',
  revision: 'member-1',
  published: true,
  checkoutCapability: 'payments.subscription.recurring',
}

/** The workshops plugin's reference consumer inbox (protocol rules, A01 §6). */
export const workshopsInbox = new CommerceEventInbox()

const nativeConsumers = new Map<string, CommerceEventInbox>()

/**
 * Native (in-process) event consumers, keyed by plugin — a plugin's
 * consumer in its native incarnation. The delivery transport treats
 * a registered inbox as the key's consumer of record ONLY while no
 * staged package owns the key: the inbox and a package worker are
 * the same plugin's one consumer in two runtimes, so once the
 * plugin arrives as a package, the worker's ack — or refusal — is
 * the delivery outcome and this inbox is never consulted for that
 * key (A09-fix, B06-rerun-3 F-10). Registering an inbox can
 * therefore never impersonate a staged package's consumption.
 */
export function registerCommerceConsumer(plugin: string, inbox: CommerceEventInbox): void {
  nativeConsumers.set(plugin, inbox)
}

export function commerceConsumer(plugin: string): CommerceEventInbox | undefined {
  return nativeConsumers.get(plugin)
}

let registered = false

/**
 * Register the in-tree commerce artifacts (descriptor, offers,
 * consumer) exactly once per process. Route handlers and service
 * composition call this before composing a commerce service.
 *
 * The consumer registered here serves the A09 in-tree reference
 * path — the workshops plugin running natively, in tests and demo
 * compositions. In a deployment where workshops arrives as an A04
 * staged package (production), the package worker is the consumer
 * of record for `example.workshops` and this inbox is shadowed for
 * delivery: it receives nothing while the package is staged, so it
 * cannot ack an event the package refused or never saw (A09-fix).
 */
export function ensureNativeCommerce(): void {
  if (registered) return
  registerNativeDescriptor(workshopsDescriptor)
  registerCommerceOffer(workshopsIntroOffer)
  registerCommerceOffer(workshopsMembershipOffer)
  registerCommerceConsumer(WORKSHOPS_PLUGIN, workshopsInbox)
  registered = true
}
