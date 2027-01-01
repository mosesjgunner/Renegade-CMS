import type { PayloadRegistrations } from './core/payload-domains'

/**
 * Progressive-module registry — the single place that decides WHICH collections
 * a Renegade install registers with Payload.
 *
 * Why this exists
 * ---------------
 * Every collection stays in the codebase. This file only controls what is handed
 * to `buildConfig`. A default install registers the lean CMS FLOOR (everything a
 * person needs to set up, log in, write and publish). Everything else lives in an
 * OPTIONAL MODULE that is OFF by default and switched on with a single env var:
 *
 *     RENEGADE_MODULES="commerce,newsletter,media-studio"
 *
 * The FLOOR is derived, not hand-listed: any registered collection/global/task
 * that no optional module claims is floor. That guarantees nothing is silently
 * dropped and no collection can belong to two modules (both are validated below).
 *
 * Layering rule (RC2-DEBT-12, 2026-11-16)
 * ----------------------------------------------------------------
 * The import direction between `src/collections` and `src/modules` is:
 *
 *   - A collection definition may import LEAF helpers from modules: access
 *     predicates, hook functions, pure utilities — code that does not itself
 *     import any collection or registrar.
 *   - A collection must never import a module's service layer, tasks, or
 *     registrar; that direction is what turns the pervasive leaf imports into
 *     an import cycle.
 *   - The only modules → collections path is each domain's registrar
 *     (`src/modules/<domain>/payload-domain.ts`), and a registrar registers
 *     its OWN domain's collections. Recorded exception: the Community
 *     collections (discussions, forums, calendar entries) are registered by
 *     the editorial registrar — there is no community registrar — which is a
 *     standing arrangement, not an oversight to "fix" silently.
 *
 * The rule is enforced by `tests/unit/import-cycles.test.ts`, which fails if
 * any import cycle crosses the collections boundary. (Modules-internal
 * service cycles exist and are a separate, recorded finding — see the test's
 * scope note.)
 *
 * Deliberate floor residents (RC2-DEBT-09 disposition, 2026-11-16)
 * ----------------------------------------------------------------
 * The AI family — `ai-connections`, `ai-credentials`, `ai-proposals` — is floor
 * BY DESIGN, not by accident of registration. AI in Renegade is bring-your-own-
 * model: the collections are inert until an operator configures a provider
 * connection, so the family already has an activation switch (the connection
 * itself) and needs no module gate. Claiming them under a module would strip
 * them from every existing install whose RENEGADE_MODULES predates the module
 * id. If that trade is ever wanted, it is a product decision to make on its
 * own, not a registry cleanup.
 *
 * AI-EDIT slice 1 (2026-12-28): `ai-edit-requests` and `ai-edit-spend`
 * join the same floor family on the same reasoning — the surface is
 * ungated (pre-clear default 7) and inert until the owner connects
 * their own provider key, so no module gate applies.
 *
 * The PostgreSQL guard
 * --------------------
 * PostgreSQL caps a single function call at 100 arguments. Payload's built-in
 * "locked documents" dashboard query builds one `json_build_array(...)` with an
 * argument per lockable collection. Optional modules remain fully registered,
 * but their documents do not need Payload's editor-lock metadata; core publishing
 * collections retain locking and stay below the limit. The guard measures that
 * actual lockable set and turns a future regression into a clear config error.
 */

export type ModuleId =
  | 'collaboration'
  | 'community'
  | 'events'
  | 'sources'
  | 'media-studio'
  | 'social'
  | 'network'
  | 'integrations'
  | 'releases'
  | 'forms'
  | 'crm'
  | 'newsletter'
  | 'notifications'
  | 'analytics'
  | 'experiences'
  | 'quality'
  | 'commerce'
  | 'monetization'
  | 'app-builder'

export type ProviderBoundaryType =
  | 'local-only'
  | 'local-harness'
  | 'local-peer'
  | 'local-sink'
  | 'local-adapter'

export type ModuleManifestEntry = {
  providerBoundary: {
    type: ProviderBoundaryType
    claim: string
  }
  id: ModuleId
  title: string
  summary: string
  /** Collection slugs this module owns. Registered only when the module is enabled. */
  collections: readonly string[]
  /** Global slugs this module owns. */
  globals?: readonly string[]
  /** Task slugs this module owns. */
  tasks?: readonly string[]
}

/**
 * Optional modules, OFF by default. Slugs are the real collection/global/task
 * slugs (validated against the composed registration set at build time, so a
 * typo or a renamed collection fails loud rather than silently landing in floor).
 */
export const OPTIONAL_MODULES: readonly ModuleManifestEntry[] = [
  {
    id: 'collaboration',

    providerBoundary: {
      type: 'local-only',
      claim: 'Operational local realtime co-editing; no external provider.',
    },
    title: 'Team collaboration',
    summary: 'Team membership, editorial assignments and discussions, and realtime co-editing.',
    collections: [
      'team-memberships',
      'team-invitations',
      'team-audit-events',
      'editorial-assignments',
      'editorial-discussions',
      'editorial-comments',
      'work-conversations',
      'work-messages',
      'realtime-events',
      'realtime-presence',
    ],
  },
  {
    id: 'community',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local community forums, discussion threads, and moderation; no external community SaaS.',
    },
    title: 'Community & forums',
    summary: 'Public forums, threaded discussions, and member relationship graph.',
    collections: ['relationships', 'forum-sections', 'forums', 'discussions', 'discussion-posts'],
  },
  {
    id: 'events',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local events, calendars, timelines, and iCalendar feeds. Bidirectional external calendar synchronization is excluded.',
    },
    title: 'Events & calendars',
    summary: 'Timezone-aware events, public calendars, ordered timelines, and iCalendar feeds.',
    collections: ['events', 'timelines', 'timeline-memberships', 'calendar-entries'],
  },
  {
    id: 'sources',

    providerBoundary: {
      type: 'local-only',
      claim: 'Local citations and bibliography references; no external provider.',
    },
    title: 'Research sources',
    summary: 'Citation sources and bibliography references for long-form articles.',
    collections: ['sources'],
  },
  {
    id: 'media-studio',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local audio, video, graphics, and podcast metadata. Remote transcription, cloud rendering, and TTS APIs are deferred.',
    },
    title: 'Media studio',
    summary: 'Books, podcasts, video, graphics, photo albums, and the media processing pipeline.',
    collections: [
      'books',
      'book-parts',
      'book-chapters',
      'book-editions',
      'podcast-shows',
      'podcast-seasons',
      'podcast-episodes',
      'video-channels',
      'video-playlists',
      'videos',
      'video-assets',
      'video-captions',
      'interviews',
      'livestreams',
      'transcript-revisions',
      'media-jobs',
      'tts-outputs',
      'graphic-documents',
      'media-derivatives',
      'edit-sessions',
      'quick-capture-drafts',
    ],
    tasks: [
      'media-import',
      'media-render',
      'media-transcribe',
      'media-tts',
      'media-usage-reconcile',
      'video-process',
    ],
  },
  {
    id: 'social',

    providerBoundary: {
      type: 'local-harness',
      claim:
        'Local AT Protocol/Bluesky harness and ActivityPub runtime. Remote production network dispatches are unconfigured.',
    },
    title: 'Social distribution',
    summary: 'Social accounts, drafts, queues, and cross-network publishing.',
    collections: [
      'social-accounts',
      'social-drafts',
      'social-network-variants',
      'social-queue-items',
      'social-publish-attempts',
      'external-posts',
      'campaigns',
      // SOI-02: the inbound runtime is part of the social module, so a
      // Lean install without the module registers none of it and boots
      // and publishes exactly as before (charter §3).
      'social-inbound-events',
      'social-external-participants',
      'social-conversations',
      'social-interaction-items',
      'social-action-intents',
      'social-sync-checkpoints',
      // SOI-05: the operations inbox stores belong to the social
      // module with the rest of the inbound family — a Lean install
      // without the module registers none of them.
      'social-inbox-read-states',
      'social-saved-replies',
      'social-inbox-views',
      'social-inbox-settings',
      'social-inbox-audit',
      // SOI-08: AI-assist suggestions ride the social module with
      // the rest of the inbox family — a Lean install registers
      // none of it.
      'social-inbox-ai-suggestions',
      // WhatsApp slice: opt-in records and synced approved
      // templates ride the social module like the rest of the
      // inbound family — a Lean install registers neither.
      'social-whatsapp-opt-ins',
      'social-whatsapp-templates',
      // SOI-06: composer account groups and draft review comments
      // ride the social module with the rest of the publishing
      // family — a Lean install registers neither.
      'social-account-groups',
      'social-review-comments',
      // SOI-07: listening streams, observations and alerts ride
      // the social module with the rest of the inbound family — a
      // Lean install registers none of them.
      'social-listening-streams',
      'social-listening-observations',
      'social-listening-alerts',
      // SOI-09: metric snapshots, saved reports / weekly summaries
      // and analytics settings ride the social module with the
      // rest of the operations family — a Lean install registers
      // none of them.
      'social-metric-snapshots',
      'social-analytics-reports',
      'social-analytics-settings',
      // SOI-10: the advocacy library, enrollments, recorded
      // shares, handoffs and settings ride the social module with
      // the rest of the operations family — a Lean install
      // registers none of them.
      'social-advocacy-items',
      'social-advocacy-enrollments',
      'social-advocacy-shares',
      'social-advocacy-handoffs',
      'social-advocacy-settings',
      // SOI-12: per-site release settings ride the social module
      // with the rest of the operations family — a Lean install
      // registers none of it.
      'social-release-settings',
    ],
    tasks: [
      'social-publish',
      'social-digest',
      'social-inbound-project',
      'social-inbound-poll',
      'social-inbound-poll-sweep',
      'social-inbound-retention',
      // SOI-03: the action-intent executor belongs to the social
      // module with the rest of the inbound family.
      'social-action-execute',
      // SOI-07: listening sync, sweep and weekly digest ride the
      // social module with the rest of the inbound family.
      'social-listening-sync',
      'social-listening-sync-sweep',
      'social-listening-digest',
      // SOI-09: the analytics poll sweep and the weekly summary
      // ride the social module with the rest of the operations
      // family.
      'social-analytics-poll-sweep',
      'social-analytics-summary',
    ],
  },
  {
    id: 'network',

    providerBoundary: {
      type: 'local-peer',
      claim:
        'Experimental ActivityPub federation verified with an independent local peer. Remote production federation is deferred.',
    },
    title: 'Experimental federation (ActivityPub)',
    summary:
      'Local signing, outbox, and failure diagnostics. Remote interoperability is deferred for RC.',
    collections: [
      'network-signing-keys',
      'remote-instances',
      'remote-actors',
      'remote-objects',
      'network-relationships',
      'inbound-network-activities',
      'outbound-network-deliveries',
      'network-delivery-attempts',
      'network-access-decisions',
      'network-audit-events',
      'renegade-peer-links',
      'syndicated-items',
      'renegade-deliveries',
    ],
    globals: ['network-settings'],
    tasks: ['network-delivery', 'renegade-delivery'],
  },
  {
    id: 'integrations',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local API client credential records, webhook subscriptions, and delivery logs; no external integration broker.',
    },
    title: 'Integrations & webhooks',
    summary: 'External API clients, request records, and webhook subscriptions/deliveries.',
    collections: [
      'api-clients',
      'api-request-records',
      'extension-records',
      'extension-surface-placements',
      'extension-custom-records',
      'extension-workflow-subscriptions',
      'extension-workflow-runs',
      // EXTENSION-PRO A09: the commerce bridge — settlement facts,
      // CMS-owned orders, the entitlement ledger, the transactional
      // outbox and per-consumer delivery rows.
      'extension-commerce-facts',
      'extension-commerce-orders',
      'extension-commerce-entitlements',
      'extension-commerce-outbox',
      'extension-commerce-deliveries',
      'webhook-subscriptions',
      'webhook-deliveries',
      'integration-audit-events',
    ],
    tasks: [
      'webhook-delivery-dispatch',
      'extension-workflow-run',
      'extension-workflow-dispatch',
      // EXTENSION-PRO A09: the outbox delivery pump.
      'extension-commerce-deliver',
    ],
  },
  {
    id: 'releases',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local staged release coordination and transactional publication execution; no external scheduler.',
    },
    title: 'Content releases',
    summary: 'Staged, scheduled multi-document content releases.',
    collections: ['content-releases'],
    tasks: ['content-release-execute'],
  },
  {
    id: 'forms',

    providerBoundary: {
      type: 'local-only',
      claim: 'Local form definitions, schemas, and submissions; no external form SaaS.',
    },
    title: 'Forms',
    summary:
      'Public forms, schema snapshots, submissions, and supported contact/task intake actions.',
    collections: ['form-definitions', 'form-schemas', 'form-submissions', 'submission-attachments'],
  },
  {
    id: 'crm',

    providerBoundary: {
      type: 'local-only',
      claim: 'Local contacts, organizations, deals, and relationship notes; no external CRM.',
    },
    title: 'CRM',
    summary: 'Contacts, organizations, deals, interactions, and pipeline workflow.',
    collections: [
      'contacts',
      'organizations',
      'relationship-records',
      'contact-tags',
      'contact-taggings',
      'interaction-records',
      'relationship-notes',
      'deals-opportunities',
      'owner-assignments',
      'next-actions',
      'workflow-items',
    ],
  },
  {
    id: 'newsletter',

    providerBoundary: {
      type: 'local-sink',
      claim:
        'Local loopback SMTP/MIME sink and telecom test emulation. Remote email/telecom delivery is disabled/unconfigured.',
    },
    title: 'Newsletter & email',
    summary: 'Audience lists, subscribers, consent, and transactional/newsletter email delivery.',
    collections: [
      'audience-lists',
      'audience-segments',
      'audience-memberships',
      'subscriber-confirmation-tokens',
      'subscribers',
      'consent-events',
      'preferences',
      'suppressions',
      'email-messages',
      'delivery-identities',
      'email-deliveries',
      'delivery-receipts',
      'telecom-messages',
      'telecom-deliveries',
      'telecom-delivery-events',
    ],
    tasks: [
      'audience-email-delivery',
      'audience-newsletter-dispatch',
      'audience-telecom-delivery',
      'audience-telecom-dispatch',
    ],
  },
  {
    id: 'notifications',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local in-app notifications and reviewable email digests through configured transports. Remote push delivery is unconfigured.',
    },
    title: 'Notifications & digests',
    summary:
      'In-app notifications, preferences, and reviewable digests. General automation execution remains unproved for RC1.',
    collections: [
      'activity-events',
      'notifications',
      'notification-preferences',
      'notification-channels',
      'digest-definitions',
      'digest-runs',
      'automation-definitions',
      'automation-runs',
      'automation-failures',
    ],
  },
  {
    id: 'analytics',

    providerBoundary: {
      type: 'local-only',
      claim:
        'First-party consented analytics collection, rollup aggregation, and operator reporting. No external telemetry.',
    },
    title: 'Analytics',
    summary: 'First-party analytics events, rollups, goals, and command-center preferences.',
    collections: [
      'analytics-events',
      'analytics-consent-records',
      'analytics-rollups',
      'metric-snapshots',
      'analytics-goals',
      'command-center-preferences',
    ],
    tasks: ['analytics-retention-cleanup'],
  },
  {
    id: 'experiences',

    providerBoundary: {
      type: 'local-only',
      claim:
        'Local A/B experiment assignment, variant rendering, exposure recording, and human winner selection; no external optimization platform.',
    },
    title: 'Experiments & personalization',
    summary: 'Experience rules, A/B experiments, variants, and traffic allocation.',
    collections: [
      'experience-rules',
      'experience-variants',
      'experiments',
      'experiment-variants',
      'traffic-allocations',
      'experiment-assignments',
      'conversion-goals',
      'experiment-events',
      'experiment-analyses',
      'experiment-decisions',
    ],
  },
  {
    id: 'quality',

    providerBoundary: {
      type: 'local-only',
      claim: 'Local editorial quality scanning and issue reporting; no external audit provider.',
    },
    title: 'Quality scanning',
    summary: 'Editorial quality policies, rules, scans, issues, and reports.',
    collections: [
      'quality-policies',
      'quality-rules',
      'quality-scans',
      'quality-issues',
      'quality-exceptions',
      'quality-waivers',
      'quality-reports',
    ],
    tasks: ['quality-scan'],
  },
  {
    id: 'commerce',

    providerBoundary: {
      type: 'local-adapter',
      claim:
        'Local deterministic-test checkout, Stripe-test webhook contract, and POD loopback simulator; zero live charges, payouts, or physical orders.',
    },
    title: 'Commerce',
    summary: 'Products, carts, checkout, orders, payments, supporters, and entitlements.',
    collections: [
      'merchant-connections',
      'payment-method-capabilities',
      'products',
      'carts',
      'checkout-sessions',
      'payment-intents',
      'payment-attempts',
      'orders',
      'payment-webhook-events',
      'commerce-refunds',
      'commerce-disputes',
      'commerce-reconciliation-cases',
      'supporters',
      'entitlements',
      // RC2-DEBT-08: the donation/subscription family lived at floor
      // while the payment core it depends on is commerce-gated — a
      // floor install with the checkout capability on served donors a
      // 500 (unregistered merchant-connections find). The surfaces now
      // gate with the module they cannot function without.
      'donation-campaigns',
      'donation-intents',
      'donations',
      'donation-events',
      'subscriptions',
      'subscription-events',
      // RC4-10: the Market lives and dies with the commerce engine it
      // routes buyers into — a floor install without checkout has no
      // seller-owned checkout for a listing to hand off to.
      'market-sellers',
      'market-listings',
      'market-fees',
      'market-catalog-submissions',
    ],
    tasks: [
      'commerce-abandon-checkouts',
      'commerce-process-payment-event',
      'commerce-reconcile-payments',
      // RC2-DEBT-08: both reconcilers run over commerce collections;
      // at floor they would work a store that is not registered.
      'commerce-reconcile-subscriptions',
      'commerce-reconcile-referrals',
    ],
  },
  {
    id: 'monetization',

    providerBoundary: {
      type: 'local-adapter',
      claim:
        'Creator earnings layer over local commerce truth. External providers are per-creator connected accounts or manual/CSV import only; no provider is required, none is contacted by default, and no live provider call is enabled by this module.',
    },
    title: 'Creator earnings (Earn Center)',
    summary:
      'Monetization profiles, provider connections, external revenue evidence, sponsorships, representation, first-party ads, rights/licensing, and service bookings.',
    collections: [
      'monetization-profiles',
      'provider-connections',
      'external-revenue-evidence',
      'sponsor-advertisers',
      'sponsor-inventory',
      'sponsor-bookings',
      'representation-agreements',
      'ad-placements',
      'ad-deliveries',
      'rights-records',
      'license-offers',
      'license-grants',
      'service-slots',
      'service-bookings',
      'distribution-submissions',
    ],
  },
  {
    id: 'app-builder',
    title: 'App Builder',
    summary: 'Owner-controlled native application settings and export preparation.',
    providerBoundary: {
      type: 'local-only',
      claim: 'Draft and proof preparation only; a configured native runner is required to build.',
    },
    collections: [],
    tasks: ['app-builder-run'],
  },
] as const

const MODULE_IDS: ReadonlySet<string> = new Set(OPTIONAL_MODULES.map((entry) => entry.id))

/** PostgreSQL caps a single function call at 100 arguments. */
export const POSTGRES_FUNCTION_ARG_LIMIT = 100
/** Warn once the registered collection count approaches the hard limit. */
export const COLLECTION_WARN_THRESHOLD = 90

/**
 * Parse the enabled-module list from `RENEGADE_MODULES`.
 * - unset / empty      → floor only (no optional modules)
 * - "all"              → every optional module (used to regenerate the full-set
 *                        payload-types.ts / import map; optional collection
 *                        locks are disabled automatically to keep the runtime safe)
 * - "a, b , c"         → those modules (whitespace-tolerant, case-insensitive)
 * Unknown ids throw a clear error listing the valid module ids.
 */
export function parseEnabledModules(raw: string | undefined): Set<ModuleId> {
  const value = (raw ?? '').trim()
  if (!value) return new Set()
  if (value.toLowerCase() === 'all') return new Set(OPTIONAL_MODULES.map((entry) => entry.id))

  const requested = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
  const unknown = requested.filter((id) => !MODULE_IDS.has(id))
  if (unknown.length)
    throw new Error(
      `Unknown RENEGADE_MODULES entr${unknown.length === 1 ? 'y' : 'ies'}: ${unknown.join(', ')}. ` +
        `Valid modules: ${[...MODULE_IDS].sort().join(', ')}.`,
    )
  return new Set(requested as ModuleId[])
}

type OwnershipMaps = {
  collections: Map<string, ModuleId>
  globals: Map<string, ModuleId>
  tasks: Map<string, ModuleId>
}

function buildOwnership(): OwnershipMaps {
  const collections = new Map<string, ModuleId>()
  const globals = new Map<string, ModuleId>()
  const tasks = new Map<string, ModuleId>()
  for (const entry of OPTIONAL_MODULES) {
    for (const slug of entry.collections) {
      if (collections.has(slug))
        throw new Error(
          `Collection "${slug}" is claimed by both "${collections.get(slug)}" and "${entry.id}" modules.`,
        )
      collections.set(slug, entry.id)
    }
    for (const slug of entry.globals ?? []) {
      if (globals.has(slug))
        throw new Error(
          `Global "${slug}" is claimed by both "${globals.get(slug)}" and "${entry.id}" modules.`,
        )
      globals.set(slug, entry.id)
    }
    for (const slug of entry.tasks ?? []) {
      if (tasks.has(slug))
        throw new Error(
          `Task "${slug}" is claimed by both "${tasks.get(slug)}" and "${entry.id}" modules.`,
        )
      tasks.set(slug, entry.id)
    }
  }
  return { collections, globals, tasks }
}

export type GateOptions = {
  /** Enabled optional modules. */
  enabled: Set<ModuleId>
  /** Compatibility override for custom registrations that intentionally retain many locks. */
  allowUnsafeCollectionCount?: boolean
  /** Injected for tests; defaults to console. */
  warn?: (message: string) => void
}

/**
 * Validate that every module slug actually exists in the composed registration
 * set. Catches typos and collections renamed out from under the manifest before
 * they can silently fall into floor. Called once against the full registrations.
 */
export function assertManifestMatchesRegistrations(full: PayloadRegistrations): void {
  const collectionSlugs = new Set(full.collections.map((collection) => collection.slug))
  const globalSlugs = new Set(full.globals.map((global) => global.slug))
  const taskSlugs = new Set(full.tasks.map((task) => task.slug))
  const missing: string[] = []
  for (const entry of OPTIONAL_MODULES) {
    for (const slug of entry.collections)
      if (!collectionSlugs.has(slug)) missing.push(`collection "${slug}" (module ${entry.id})`)
    for (const slug of entry.globals ?? [])
      if (!globalSlugs.has(slug)) missing.push(`global "${slug}" (module ${entry.id})`)
    for (const slug of entry.tasks ?? [])
      if (!taskSlugs.has(slug)) missing.push(`task "${slug}" (module ${entry.id})`)
  }
  if (missing.length)
    throw new Error(
      `module-registry is out of sync with the codebase. Unknown ${missing.join('; ')}. ` +
        `Update src/modules/module-registry.ts.`,
    )
}

/**
 * Fail loud before PostgreSQL's 100-argument limit turns into a cryptic /admin
 * 500. `count` is the number of lockable collections, not total registrations.
 * Throws above the hard limit; warns as the count approaches it.
 */
export function assertCollectionCountWithinLimit(
  count: number,
  options: Pick<GateOptions, 'allowUnsafeCollectionCount' | 'warn'> = {},
): void {
  const warn = options.warn ?? ((message: string) => console.warn(message))
  if (count >= POSTGRES_FUNCTION_ARG_LIMIT && !options.allowUnsafeCollectionCount)
    throw new Error(
      `Renegade is configured to register ${count} collections, at or beyond PostgreSQL's ` +
        `${POSTGRES_FUNCTION_ARG_LIMIT}-argument function limit. Payload's locked-documents ` +
        `dashboard query would fail at runtime with a cryptic 500 (SQLSTATE 54023). ` +
        `Disable locking for additional collections or split the deployment.`,
    )
  if (count >= COLLECTION_WARN_THRESHOLD)
    warn(
      `[renegade] ${count} lockable collections — approaching PostgreSQL's ` +
        `${POSTGRES_FUNCTION_ARG_LIMIT}-argument limit (warn threshold ${COLLECTION_WARN_THRESHOLD}). ` +
        `Consider keeping optional module collections lock-free.`,
    )
}

/**
 * A registered target is any collection still in the registered set, plus
 * Payload's own internal collections (payload-jobs, payload-locked-documents,
 * payload-preferences, payload-migrations), which Payload always adds itself.
 */
function isRegisteredTarget(slug: string, registered: ReadonlySet<string>): boolean {
  return registered.has(slug) || slug.startsWith('payload-')
}

/**
 * Recursively rewrite a field tree so no relationship/upload field points at a
 * collection that is gated off. Payload's `buildConfig` hard-rejects a
 * relationship whose target is not registered (InvalidFieldRelationship), so a
 * floor collection that references an optional collection (e.g. media-assets ->
 * albums) would crash the whole config the moment that module is disabled.
 *
 * - Polymorphic relationship (relationTo: string[]): drop the missing targets,
 *   keeping the registered ones. If none remain, drop the field.
 * - Single-target relationship (relationTo: string): drop the field if its
 *   target is gated off.
 *
 * Fields are shallow-cloned only where something changed, so hook/validate/access
 * function references on untouched fields are preserved. The gated columns/tables
 * still exist in the database (migrations are unchanged); the field is merely not
 * surfaced at runtime, exactly like a gated collection's unused table.
 */
function pruneDanglingRelationships(fields: unknown[], registered: ReadonlySet<string>): unknown[] {
  const result: unknown[] = []
  for (const raw of fields) {
    const field = raw as Record<string, unknown>
    const type = field.type
    if ((type === 'relationship' || type === 'upload') && field.relationTo) {
      if (Array.isArray(field.relationTo)) {
        const kept = field.relationTo.filter((target: string) =>
          isRegisteredTarget(target, registered),
        )
        if (kept.length === 0) continue
        result.push(
          kept.length === field.relationTo.length ? field : { ...field, relationTo: kept },
        )
      } else if (isRegisteredTarget(field.relationTo as string, registered)) {
        result.push(field)
      }
      continue
    }

    let next = field
    if (Array.isArray(field.fields))
      next = { ...next, fields: pruneDanglingRelationships(field.fields, registered) }
    if (Array.isArray(field.blocks))
      next = {
        ...next,
        blocks: (field.blocks as Record<string, unknown>[]).map((block) => ({
          ...block,
          fields: pruneDanglingRelationships(block.fields as unknown[], registered),
        })),
      }
    if (Array.isArray(field.tabs))
      next = {
        ...next,
        tabs: (field.tabs as Record<string, unknown>[]).map((tab) => ({
          ...tab,
          fields: pruneDanglingRelationships(tab.fields as unknown[], registered),
        })),
      }
    result.push(next)
  }
  return result
}

function pruneEntityRelationships<T extends { fields?: unknown[] }>(
  entity: T,
  registered: ReadonlySet<string>,
): T {
  if (!Array.isArray(entity.fields)) return entity
  return { ...entity, fields: pruneDanglingRelationships(entity.fields, registered) }
}

/**
 * Filter the full, order-preserved registrations down to floor + enabled modules.
 * Floor is everything no optional module owns. Order is preserved because we
 * filter the already-ordered arrays rather than rebuilding them. After filtering,
 * relationship fields that point at gated-off collections are pruned so Payload's
 * config builder does not reject the (now dangling) relationships.
 */
export function gatePayloadRegistrations(
  full: PayloadRegistrations,
  options: GateOptions,
): PayloadRegistrations {
  assertManifestMatchesRegistrations(full)
  const ownership = buildOwnership()
  const { enabled } = options

  const keep = (owner: ModuleId | undefined): boolean => owner === undefined || enabled.has(owner)

  const selectedCollections = full.collections.filter((collection) =>
    keep(ownership.collections.get(collection.slug)),
  )
  const globals = full.globals.filter((global) => keep(ownership.globals.get(global.slug)))
  const tasks = full.tasks.filter((task) => keep(ownership.tasks.get(task.slug)))

  const registeredSlugs = new Set(selectedCollections.map((collection) => collection.slug))
  const collections = selectedCollections.map((collection) => {
    const pruned = pruneEntityRelationships(collection, registeredSlugs)
    // Payload's locked-documents relation is the PostgreSQL bottleneck. Core
    // publishing entities retain collaborative locking; optional module data
    // remains fully available but does not participate in that relation.
    return ownership.collections.has(collection.slug)
      ? { ...pruned, lockDocuments: false as const }
      : pruned
  })
  const prunedGlobals = globals.map((global) => {
    const pruned = pruneEntityRelationships(global, registeredSlugs)
    return ownership.globals.has(global.slug)
      ? { ...pruned, lockDocuments: false as const }
      : pruned
  })

  assertCollectionCountWithinLimit(
    collections.filter((collection) => collection.lockDocuments !== false).length,
    options,
  )

  return { collections, globals: prunedGlobals, tasks }
}

/** Collection slugs that make up the always-on floor (owned by no optional module). */
export function floorCollectionSlugs(full: PayloadRegistrations): string[] {
  const owned = buildOwnership().collections
  return full.collections.map((c) => c.slug).filter((slug) => !owned.has(slug))
}

export type ModuleBoundaryRecord = {
  id: ModuleId
  title: string
  summary: string
  enabledByDefault: boolean
  providerBoundary: {
    type: ProviderBoundaryType
    claim: string
  }
  collections: readonly string[]
  globals: readonly string[]
  tasks: readonly string[]
}

export function getModuleBoundaryRecords(): Record<ModuleId, ModuleBoundaryRecord> {
  const result = {} as Record<ModuleId, ModuleBoundaryRecord>
  for (const entry of OPTIONAL_MODULES) {
    result[entry.id] = {
      id: entry.id,
      title: entry.title,
      summary: entry.summary,
      enabledByDefault: false,
      providerBoundary: entry.providerBoundary,
      collections: entry.collections,
      globals: entry.globals ?? [],
      tasks: entry.tasks ?? [],
    }
  }
  return result
}
