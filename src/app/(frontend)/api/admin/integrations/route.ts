/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import {
  diagnoseWebhookDelivery,
  issueMachineCredential,
  reconcileProviderState,
  resolveNextSafeRepairAction,
  rotateMachineCredential,
  safeDisconnectProviderState,
  type IntegrationScope,
  type ProviderProbeResult,
} from '@/modules/integrations/service'
import {
  redeliverWebhook,
  resolveWebhookSecret,
  verifyWebhookEndpoint,
} from '@/modules/integrations/webhooks'
import { reconcileWebhookSubscriptions } from '@/modules/integrations/reconciliation'
import {
  connectionCredential,
  rotateAiCredentialEnvelopes,
  testAiProvider,
} from '@/modules/ai/connections'
import { AI_PROBE_REQUESTS_PER_MINUTE, dbRateLimitConsumer } from '@/modules/ai/rate-limit'
import { credentialsForSocialAccount } from '@/modules/social/provider-runtime'
import { blueskyAdapter } from '@/modules/social/adapters/bluesky'
import { sanitizeSocialLog } from '@/modules/social/security'
import { adapterForPodConnection } from '@/modules/commerce/pod-adapters'
import {
  encryptCredential,
  revalidatePodConnection,
  type PodConnectionRecord,
} from '@/modules/commerce/pod-connection'
import { copyFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { RENEGRADE_TOOL_MANIFESTS } from '@/modules/extensions/agent-runtime'
import { invokeIntegrationAgentTool } from '@/modules/integrations/agent-service'
import {
  createExtensionLifecycleService,
  discoveredExtension,
  DEPLOYMENT_GRANT_POLICY,
} from '@/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '@/modules/extensions/payload-store'
import { GRANT_CATALOGUE_V1, isCatalogueGrantV1 } from '@/modules/extensions/contract-v1'
import {
  blockedAction,
  checkUninstallRequest,
  connectorCenterItem,
  extensionCenterItem,
  moduleCenterItem,
  themeCenterItem,
  validateExtensionConfig,
  type ExtensionCenterAuditEntry,
  type ExtensionCenterItem,
} from '@/modules/extensions/extension-center'
import {
  SURFACE_SLOTS,
  SurfaceError,
  insertBlockIntoLayout,
  type SurfaceSlotId,
} from '@/modules/extensions/surfaces'
import { CommerceError } from '@/modules/extensions/commerce'
import { createPayloadCommerceService } from '@/modules/extensions/commerce-service'
import { createPayloadWorkflowService } from '@/modules/extensions/workflow-service'
import { composePayloadRecordsChannel } from '@/modules/extensions/surface-service'
import { WorkflowError } from '@/modules/extensions/workflows'
import type { PageLayout } from '@/modules/public/page-builder'
import { planModuleProfile, exportModuleProfile } from '@/modules/module-adapter'
import {
  createDeploymentApplyEffects,
  createFileProfileStore,
  latestProfileBackup,
  runModuleApplyJob,
} from '@/modules/module-apply'
import { readModuleProfileFile, resolveEnabledModules } from '@/modules/module-profile-file'
import { parseEnabledModules } from '@/modules/module-registry'
import type { PayloadRegistrations } from '@/modules/core/payload-domains'
import {
  ExtensionActionGateway,
  InMemoryOperationJournal,
} from '@/modules/extensions/package-gateway'
import { sharedPackageRuntime } from '@/modules/extensions/package-runtime'
import { CapabilityRegistry } from '@/modules/extensions/registry'
import {
  developmentEmailAdapter,
  localFilesystemAdapter,
} from '@/modules/extensions/reference-adapters'
import { extensionManifestDigest, type ExtensionRecord } from '@/modules/extensions/lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { samePublicOrigin } from '@/modules/public/site-scope'

const ALLOWED_COLLECTIONS = [
  'merchant-connections',
  'social-accounts',
  'pod-connections',
  'ai-connections',
  'api-clients',
  'webhook-subscriptions',
] as const

type AllowedCollection = (typeof ALLOWED_COLLECTIONS)[number]

/**
 * Non-secret placeholder encrypted over a POD connection's API key on
 * disconnect. The field is required and must stay a valid envelope (the
 * collection hook decrypts it), so the operator's real key is destroyed by
 * overwriting it with an envelope of this tombstone value.
 */
const POD_CREDENTIAL_TOMBSTONE = 'renegade-credential-revoked'

const asId = (value: unknown) =>
  String(typeof value === 'object' && value ? (value as { id?: unknown }).id : (value ?? ''))

/**
 * RC4-12 (#72): builds the persisted extension lifecycle service for one
 * request — discovery set re-registered, then persisted records hydrated
 * over it so state survives restarts. The CapabilityRegistry is wired with
 * the lifecycle-state resolver, so non-enabled extensions fail closed here.
 * A02: hydration revalidates every persisted record against the current
 * environment (compatibility, grants, review digest) before any of it is
 * served, and an unregistered extension-records collection (floor, no
 * integrations module) hydrates safely instead of throwing.
 */
async function extensionService(payload: any) {
  const service = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
  // A04: verified staged packages join discovery alongside the static
  // entries when deployment policy configures them (unset staging dir
  // = feature off, behavior exactly as before). Registration happens
  // before hydration so persisted records overlay package candidates
  // the same way they overlay static ones.
  const packageRuntime = sharedPackageRuntime()
  if (packageRuntime) packageRuntime.registerInto(service)
  await service.hydrate()
  // A07-fix-2: the records channel is composed here, with the
  // lifecycle composition every action in this route runs on — not
  // only in the surfaces branch below. A records-backed invoke (or
  // an enable, whose worker launches from this composition) must
  // find the channel attached no matter which action a process
  // serves first (B06-rerun-3, F-11). One composition point:
  // composePayloadRecordsChannel, shared with the surface,
  // commerce and workflow compositions.
  if (packageRuntime) composePayloadRecordsChannel(payload, service)
  const registry = new CapabilityRegistry(
    [developmentEmailAdapter, localFilesystemAdapter],
    (key) => service.records().find((record) => record.manifest.key === key)?.state,
  )
  return { service, registry, packageRuntime }
}

/**
 * A04: the operation journal is process-shared (not per-request) so a
 * committed idempotency key replays across requests. It is in-memory
 * in v1: a host restart forgets replay records, which fails safe —
 * a retried mutation after a restart re-dispatches under the
 * generation fence rather than replaying a stale answer.
 */
const packageOperationJournal = new InMemoryOperationJournal()

const extensionView = (
  service: ReturnType<typeof createExtensionLifecycleService>,
  record: ExtensionRecord,
) => ({
  key: record.manifest.key,
  source: record.source,
  version: record.installedVersion ?? record.manifest.version,
  manifestVersion: record.manifest.version,
  state: record.state,
  diagnostics: record.diagnostics,
  permissionsReviewed: record.permissionsReviewed,
  grantedPermissions: record.grantedPermissions,
  approvedDigest: record.approvedDigest,
  // A06-fix: the staged successor and its own review binding, so an
  // operator (or a driver) can see which digest a review actually
  // bound and which version an upgrade would promote.
  candidateDigest: record.candidateDigest,
  candidateApprovedDigest: record.candidateReview?.digest ?? null,
  updatedVersion: record.updatedVersion,
  generation: record.generation,
  appliedMigrationVersions: record.appliedMigrationVersions,
  capabilities: service.capabilities(record.manifest.key).map((capability) => capability.key),
  config: record.config,
  lastExportAt: record.lastExportAt,
})

/**
 * A06: every Extension Center mutation (and every operator-gate denial)
 * leaves a row in the same audit store the sibling actions use, keyed by
 * the extension/module subject, so the Center's audit history is read
 * back from real records — never reconstructed from the request.
 */
async function auditExtensionAction(
  payload: any,
  input: {
    site: string
    action: string
    outcome: 'allowed' | 'denied' | 'failed'
    subject: Record<string, unknown>
  },
) {
  await payload
    .create({
      collection: 'integration-audit-events' as never,
      data: {
        site: input.site,
        action: input.action,
        subject: input.subject,
        outcome: input.outcome,
        occurredAt: new Date().toISOString(),
      } as never,
      overrideAccess: true,
    })
    .catch(() => null)
}

/**
 * A06: deployment-scoped mutations (extension lifecycle, module profile
 * applies) are operator-only. Staff authority is site-scoped and cannot
 * grant them — native modules and packages change what code runs for
 * every site. The denial is structured: error, reason, recovery.
 */
const operatorOnlyDenial = () =>
  NextResponse.json(
    blockedAction(
      'Forbidden. This change is operator-only.',
      'Extensions and native modules are deployment-scoped: they change what code runs for every site, so site-level staff authority cannot grant them.',
      'Ask the deployment operator (the global owner) to make this change, or sign in as the operator.',
    ),
    { status: 403 },
  )

/** A06: route action → audit action name for the extension lifecycle. */
const EXTENSION_AUDIT_ACTIONS: Record<string, string> = {
  'extensions.review': 'extension.reviewed',
  'extensions.install': 'extension.installed',
  'extensions.enable': 'extension.enabled',
  'extensions.disable': 'extension.disabled',
  'extensions.upgrade': 'extension.upgraded',
  'extensions.configure': 'extension.configured',
  'extensions.rollback': 'extension.rolled-back',
  'extensions.export': 'extension.exported',
  'extensions.uninstall': 'extension.uninstalled',
}

/** A06: lifecycle mutations are operator-only; reads and invoke are not. */
const OPERATOR_ONLY_ACTIONS = new Set(Object.keys(EXTENSION_AUDIT_ACTIONS))

/**
 * A06: the composed module registrations and the presentation theme
 * modules are loaded lazily inside the Center handlers. Both graphs are
 * heavy (every domain registrar; the theme component registry) and the
 * lifecycle actions that share this route must not pay for — or be
 * coupled to — them.
 */
async function loadFullRegistrations(): Promise<PayloadRegistrations> {
  const [{ registeredPayloadDomains }, { loadConfig }] = await Promise.all([
    import('@/modules/payload-domains'),
    import('@/modules/core/config'),
  ])
  return registeredPayloadDomains(loadConfig())
}

async function centerThemeItems(): Promise<ExtensionCenterItem[]> {
  const [{ discoverThemes }, { themes: bundledThemes }, { RENEGADE_PRESENTATION_VERSION }] =
    await Promise.all([
      import('@/modules/presentation/packages'),
      import('@/modules/presentation/registry'),
      import('@/modules/presentation/contracts'),
    ])
  const { satisfies } = await import('semver')
  const items: ExtensionCenterItem[] = []
  for (const theme of Object.values(bundledThemes)) {
    let compatible = false
    try {
      compatible = satisfies(RENEGADE_PRESENTATION_VERSION, theme.renegade)
    } catch {
      compatible = false
    }
    items.push(
      themeCenterItem({
        key: theme.id,
        label: theme.label,
        source: 'bundled-renderer',
        version: theme.version,
        renderer: theme.id,
        compatible,
        digest: theme.integrity?.release ?? null,
      }),
    )
  }
  const installedThemes = await discoverThemes().catch(() => [])
  for (const installed of installedThemes) {
    items.push(
      themeCenterItem({
        key: `theme-package:${installed.directory}`,
        label: installed.package?.label ?? installed.directory,
        source: 'theme-package',
        version: installed.package?.version ?? null,
        renderer: installed.package?.renderer ?? null,
        compatible: installed.compatible,
        digest: installed.digest ?? null,
        error: installed.error ?? null,
      }),
    )
  }
  return items
}

export async function GET(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized. Staff role required.' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const requestedSiteId = searchParams.get('siteId') || undefined
    if (
      requestedSiteId &&
      !grant.isGlobalOwner &&
      !grant.authorizedSiteIds.includes(requestedSiteId)
    ) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }

    const siteWhere = requestedSiteId
      ? { site: { equals: requestedSiteId } }
      : grant.isGlobalOwner
        ? undefined
        : grant.authorizedSiteIds.length === 1
          ? { site: { equals: grant.authorizedSiteIds[0] } }
          : { site: { in: grant.authorizedSiteIds } }

    const [apiClientsRes, webhooksRes, merchantsRes, socialsRes, podRes, aiRes, auditEventsRes] =
      await Promise.all([
        payload
          .find({
            collection: 'api-clients' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'webhook-subscriptions' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'merchant-connections' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'social-accounts' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'pod-connections' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'ai-connections' as never,
            where: siteWhere,
            limit: 100,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
        payload
          .find({
            collection: 'integration-audit-events' as never,
            where: siteWhere,
            limit: 50,
            sort: '-occurredAt',
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => ({ docs: [] })),
      ])

    const webhookIds = webhooksRes.docs.map((doc: any) => String(doc.id))
    const deliveriesWhere =
      webhookIds.length > 0
        ? { subscription: { in: webhookIds } }
        : { id: { in: ['00000000-0000-0000-0000-000000000000'] } }
    const deliveriesRes = await payload
      .find({
        collection: 'webhook-deliveries' as never,
        where: deliveriesWhere as never,
        limit: 100,
        sort: '-createdAt',
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => ({ docs: [] }))

    // Delivery reconciliation compares each subscription's recorded state
    // with the full persisted delivery pool (not just the recent-100 history
    // window above), so counts and findings reflect observed records.
    const reconciliationDeliveriesRes =
      webhookIds.length > 0
        ? await payload
            .find({
              collection: 'webhook-deliveries' as never,
              where: deliveriesWhere as never,
              limit: 1000,
              sort: 'createdAt',
              depth: 0,
              overrideAccess: true,
            })
            .catch(() => ({ docs: [] }))
        : { docs: [] }
    const webhookReconciliation = reconcileWebhookSubscriptions({
      subscriptions: webhooksRes.docs as any[],
      deliveries: reconciliationDeliveriesRes.docs as any[],
    })

    const deliveries = (deliveriesRes.docs as any[]).map((doc) => {
      const diagnosis = diagnoseWebhookDelivery({
        state: doc.state,
        attempts: Number(doc.attempts ?? 0),
        redactedResponse: doc.redactedResponse,
        lastError: doc.lastError,
      })
      return {
        id: String(doc.id),
        subscriptionId: asId(doc.subscription),
        eventId: String(doc.eventId),
        eventType: String(doc.eventType),
        state: doc.state,
        attempts: Number(doc.attempts ?? 0),
        nextAttemptAt: doc.nextAttemptAt ?? null,
        createdAt: doc.createdAt ? String(doc.createdAt) : null,
        redactedResponse: doc.redactedResponse ?? null,
        lastError: doc.lastError ?? null,
        diagnosis,
      }
    })

    const connections: any[] = []

    // 1. API Clients
    for (const doc of apiClientsRes.docs as any[]) {
      const isRevoked = Boolean(doc.revokedAt)
      const isExpired = doc.expiresAt ? new Date(doc.expiresAt) <= new Date() : false
      const status = isRevoked ? 'revoked' : isExpired ? 'expired' : 'active'
      const lastSuccessAt = doc.lastUsedAt ? String(doc.lastUsedAt) : null
      connections.push({
        id: String(doc.id),
        collection: 'api-clients',
        group: 'Security',
        providerKey: 'api-client',
        label: String(doc.name || 'API Client'),
        externalAccountId: String(doc.tokenPrefix || doc.id),
        status,
        healthState: status === 'active' ? 'healthy' : 'warning',
        scopes: Array.isArray(doc.scopes) ? doc.scopes : [],
        expiresAt: doc.expiresAt ? String(doc.expiresAt) : null,
        lastSuccessAt,
        lastHealthCheckAt: doc.lastUsedAt ? String(doc.lastUsedAt) : null,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: 'api-client',
          expiresAt: doc.expiresAt,
          lastHealthCheckAt: doc.lastUsedAt,
        }),
        unconfiguredFeatures: isRevoked ? ['Revoked Token'] : [],
        isUnknown: !doc.lastUsedAt && !isRevoked && !isExpired,
        canRotateSecret: true,
        canDisconnect: !isRevoked,
      })
    }

    // 2. Webhook Subscriptions
    for (const doc of webhooksRes.docs as any[]) {
      const failureCount = Number(doc.failureCount ?? 0)
      const isDeadLetter = failureCount >= 5
      const status = doc.status === 'disabled' ? 'disabled' : isDeadLetter ? 'degraded' : 'active'
      const relatedDeliveries = deliveries.filter((d) => d.subscriptionId === String(doc.id))
      // Deliveries are sorted newest-first. Success is claimed only from an
      // actually delivered delivery's timestamp — never from secret rotation.
      const lastDelivered = relatedDeliveries.find((d) => d.state === 'delivered')
      const lastAttemptAt = relatedDeliveries[0]?.createdAt ?? null

      connections.push({
        id: String(doc.id),
        collection: 'webhook-subscriptions',
        group: 'Webhooks',
        providerKey: 'webhook',
        label: `Webhook: ${doc.target ? new URL(doc.target).pathname : 'Endpoint'}`,
        externalAccountId: String(doc.target),
        status,
        healthState:
          status === 'active' ? 'healthy' : status === 'degraded' ? 'warning' : 'critical',
        scopes: Array.isArray(doc.events) ? doc.events : [],
        expiresAt: null,
        lastSuccessAt: lastDelivered?.createdAt ?? null,
        lastHealthCheckAt: lastAttemptAt,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: 'webhook',
          failureCount,
          lastHealthCheckAt: lastAttemptAt,
        }),
        unconfiguredFeatures: !doc.secretRef ? ['Secret Reference Unset'] : [],
        isUnknown: relatedDeliveries.length === 0 && failureCount === 0,
        canRotateSecret: true,
        canDisconnect: doc.status === 'active',
        failureCount,
        target: doc.target,
        secretRef: doc.secretRef,
      })
    }

    // 3. Merchant Connections
    for (const doc of merchantsRes.docs as any[]) {
      const status =
        doc.status === 'active' ? 'active' : doc.status === 'degraded' ? 'degraded' : 'disabled'
      connections.push({
        id: String(doc.id),
        collection: 'merchant-connections',
        group: 'Payments & Support',
        providerKey: String(doc.providerKey || 'merchant'),
        label: String(doc.label || doc.providerKey || 'Merchant Gateway'),
        externalAccountId: String(doc.merchantCountry || 'default'),
        status,
        // No live probe exists for merchant connections, so health stays
        // unverified ('unknown') and no success is derived from record edits.
        healthState: status === 'active' ? 'unknown' : 'warning',
        scopes: ['payments.checkout.one_time', 'payments.subscription.recurring'],
        expiresAt: null,
        lastSuccessAt: null,
        lastHealthCheckAt: null,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: doc.providerKey || 'merchant',
          lastHealthCheckAt: null,
        }),
        unconfiguredFeatures: !doc.credentialReference ? ['Vault Credential Missing'] : [],
        isUnknown: true,
        canRotateSecret: true,
        canDisconnect: status !== 'disabled',
      })
    }

    // 4. Social Accounts
    for (const doc of socialsRes.docs as any[]) {
      const health = doc.credentialHealth
      const status =
        health === 'healthy'
          ? 'active'
          : health === 'expired'
            ? 'expired'
            : health === 'revoked'
              ? 'revoked'
              : 'unconfigured'
      connections.push({
        id: String(doc.id),
        collection: 'social-accounts',
        group: 'Social',
        providerKey: String(doc.network || 'social'),
        label: String(doc.displayName || doc.network || 'Social Account'),
        externalAccountId: String(doc.externalAccountId || doc.id),
        status,
        healthState: status === 'active' ? 'healthy' : 'warning',
        scopes: Array.isArray(doc.capabilities?.postTypes)
          ? doc.capabilities.postTypes.map((pt: string) => `social.publish.${pt}`)
          : ['social.publish.text'],
        capabilityState: doc.capabilityState || 'manual-handoff',
        capabilities: doc.capabilities || {},
        expiresAt: doc.credentialExpiresAt ? String(doc.credentialExpiresAt) : null,
        // lastVerifiedAt stamps every test attempt; it counts as a success
        // only when the recorded credential health is actually healthy.
        lastSuccessAt:
          health === 'healthy' && doc.lastVerifiedAt ? String(doc.lastVerifiedAt) : null,
        lastHealthCheckAt: doc.lastVerifiedAt ? String(doc.lastVerifiedAt) : null,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: doc.network || 'social',
          expiresAt: doc.credentialExpiresAt,
          lastHealthCheckAt: doc.lastVerifiedAt,
        }),
        unconfiguredFeatures: !doc.connectionReference ? ['OAuth Token Reference'] : [],
        isUnknown: !doc.lastVerifiedAt && status === 'unconfigured',
        canRotateSecret: true,
        canDisconnect: status !== 'revoked',
      })
    }

    // 5. POD Connections
    for (const doc of podRes.docs as any[]) {
      const status =
        doc.status === 'active' ? 'active' : doc.status === 'degraded' ? 'degraded' : 'disabled'
      connections.push({
        id: String(doc.id),
        collection: 'pod-connections',
        group: 'Fulfillment',
        providerKey: String(doc.providerKey || 'pod'),
        label: String(doc.label || 'Print On Demand'),
        externalAccountId: String(doc.remoteStoreId || 'store'),
        status,
        healthState: status === 'active' ? 'healthy' : 'warning',
        scopes: ['commerce.orders', 'fulfillment.sync'],
        expiresAt: null,
        lastSuccessAt:
          doc.lastHealthStatus === 'healthy' && doc.lastHealthCheckedAt
            ? String(doc.lastHealthCheckedAt)
            : null,
        lastHealthCheckAt: doc.lastHealthCheckedAt ? String(doc.lastHealthCheckedAt) : null,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: doc.providerKey || 'pod',
          lastError: doc.lastHealthReason,
          lastHealthCheckAt: doc.lastHealthCheckedAt,
        }),
        unconfiguredFeatures: !doc.encryptedApiKey ? ['API Key Envelope'] : [],
        isUnknown: !doc.lastHealthCheckedAt,
        canRotateSecret: true,
        canDisconnect: status !== 'disabled',
      })
    }

    // 6. AI Connections
    for (const doc of aiRes.docs as any[]) {
      const status =
        doc.status === 'active'
          ? 'active'
          : doc.status === 'degraded'
            ? 'degraded'
            : doc.status === 'disconnected'
              ? 'disconnected'
              : 'disabled'
      connections.push({
        id: String(doc.id),
        collection: 'ai-connections',
        group: 'AI',
        providerKey: String(doc.providerKey || 'ai'),
        label: String(doc.label || 'AI Model Gateway'),
        externalAccountId: String(doc.model || 'model'),
        status,
        healthState:
          status === 'active' ? 'healthy' : status === 'disconnected' ? 'critical' : 'warning',
        scopes: Array.isArray(doc.capabilities) ? doc.capabilities : ['ai.text.rewrite'],
        expiresAt: null,
        // lastTestedAt stamps every probe attempt; a probe only counts as a
        // success when it left the connection active.
        lastSuccessAt: status === 'active' && doc.lastTestedAt ? String(doc.lastTestedAt) : null,
        lastHealthCheckAt: doc.lastTestedAt ? String(doc.lastTestedAt) : null,
        nextSafeRepairAction: resolveNextSafeRepairAction({
          status,
          providerKey: doc.providerKey || 'ai',
          lastError: doc.lastError,
          lastHealthCheckAt: doc.lastTestedAt,
        }),
        unconfiguredFeatures: !doc.endpoint ? ['Custom Endpoint'] : [],
        isUnknown: !doc.lastTestedAt,
        canRotateSecret: true,
        canDisconnect: status !== 'disabled' && status !== 'disconnected',
      })
    }

    const stats = {
      total: connections.length,
      healthy: connections.filter((c) => c.healthState === 'healthy').length,
      degraded: connections.filter((c) => c.healthState === 'warning').length,
      unconfigured: connections.filter((c) => c.isUnknown || c.status === 'unconfigured').length,
      pendingRetries: deliveries.filter((d) => d.state === 'retrying').length,
      deadLetters: deliveries.filter((d) => d.state === 'dead-letter').length,
    }

    return NextResponse.json({
      connections,
      deliveries: deliveries.slice(0, 50),
      subscriptions: webhooksRes.docs,
      webhookReconciliation,
      auditEvents: auditEventsRes.docs,
      stats,
    })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Failed to query operational integration records.',
      },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized. Staff role required.' }, { status: 403 })
    }

    const origin = request.headers.get('origin')
    if (origin) {
      const isSameOrigin = await samePublicOrigin(payload, request, false)
      if (!isSameOrigin) {
        return NextResponse.json(
          { error: 'Forbidden. Cross-origin request rejected.' },
          { status: 403 },
        )
      }
    }

    const body = await request.json().catch(() => null)
    if (!body || !body.action) {
      return NextResponse.json({ error: 'Missing operation action.' }, { status: 400 })
    }

    const defaultSiteId = grant.authorizedSiteIds[0] || 'default'

    switch (body.action) {
      case 'create-client': {
        if (!body.name || typeof body.name !== 'string') {
          return NextResponse.json({ error: 'Client name is required.' }, { status: 422 })
        }
        const siteId = body.siteId ? String(body.siteId) : defaultSiteId
        if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
          return NextResponse.json(
            { error: 'Forbidden. No operator access to target site.' },
            { status: 403 },
          )
        }
        const scopes: readonly IntegrationScope[] =
          Array.isArray(body.scopes) && body.scopes.length > 0 ? body.scopes : ['content.read']

        const clientId = `client_${Date.now()}`
        const issued = issueMachineCredential({
          id: clientId,
          name: body.name.trim(),
          siteId,
          publicationId: body.publicationId || null,
          spaceId: body.spaceId || null,
          scopes,
          expiresAt: body.expiresAt || null,
          revokedAt: null,
        })

        const created = await payload.create({
          collection: 'api-clients' as never,
          data: {
            site: siteId,
            publication: body.publicationId || undefined,
            space: body.spaceId || undefined,
            name: body.name.trim(),
            tokenPrefix: issued.credential.tokenPrefix,
            tokenHash: issued.credential.tokenHash,
            scopes,
            expiresAt: body.expiresAt || undefined,
          } as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: siteId,
              action: 'client.issued',
              client: (created as any).id,
              subject: { name: body.name, scopes, tokenPrefix: issued.credential.tokenPrefix },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        // SOC-SEC-1: the issuance response deliberately carries the
        // one-time plaintext token, but the stored token hash is
        // credential material and is not returned with the record.
        const publicClient = { ...(created as Record<string, unknown>) }
        delete publicClient.tokenHash

        return NextResponse.json(
          {
            client: publicClient,
            token: issued.token,
            tokenPrefix: issued.credential.tokenPrefix,
            message:
              'Machine credential issued successfully. Store token securely now; clear secret cannot be recovered.',
          },
          { status: 201 },
        )
      }

      case 'rotate-client-secret': {
        if (!body.clientId) {
          return NextResponse.json({ error: 'clientId is required.' }, { status: 422 })
        }
        const existing = await payload
          .findByID({
            collection: 'api-clients' as never,
            id: body.clientId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!existing) {
          return NextResponse.json({ error: 'API Client not found.' }, { status: 404 })
        }

        const targetSite = asId((existing as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        const rotated = rotateMachineCredential({
          id: String((existing as any).id),
          name: String((existing as any).name),
          siteId: asId((existing as any).site),
          publicationId: (existing as any).publication ? asId((existing as any).publication) : null,
          spaceId: (existing as any).space ? asId((existing as any).space) : null,
          tokenPrefix: String((existing as any).tokenPrefix),
          tokenHash: String((existing as any).tokenHash),
          scopes: Array.isArray((existing as any).scopes) ? (existing as any).scopes : [],
          expiresAt: (existing as any).expiresAt ? String((existing as any).expiresAt) : null,
          revokedAt: (existing as any).revokedAt ? String((existing as any).revokedAt) : null,
        })

        await payload.update({
          collection: 'api-clients' as never,
          id: body.clientId,
          data: {
            tokenPrefix: rotated.credential.tokenPrefix,
            tokenHash: rotated.credential.tokenHash,
            revokedAt: null,
          } as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: (existing as any).site,
              action: 'client.secret_rotated',
              client: body.clientId,
              subject: { tokenPrefix: rotated.credential.tokenPrefix },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json({
          token: rotated.token,
          tokenPrefix: rotated.credential.tokenPrefix,
          message: 'Machine credential secret rotated successfully. Copy new secret now.',
        })
      }

      case 'revoke-client': {
        if (!body.clientId) {
          return NextResponse.json({ error: 'clientId is required.' }, { status: 422 })
        }
        const existing = await payload
          .findByID({
            collection: 'api-clients' as never,
            id: body.clientId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!existing) {
          return NextResponse.json({ error: 'API Client not found.' }, { status: 404 })
        }

        const targetSite = asId((existing as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        await payload.update({
          collection: 'api-clients' as never,
          id: body.clientId,
          data: {
            revokedAt: new Date().toISOString(),
          } as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: (existing as any).site,
              action: 'client.revoked',
              client: body.clientId,
              subject: { tokenPrefix: (existing as any).tokenPrefix },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json({ success: true, message: 'Client credential revoked safely.' })
      }

      case 'create-webhook': {
        if (
          !body.target ||
          !body.secretRef ||
          !Array.isArray(body.events) ||
          body.events.length === 0
        ) {
          return NextResponse.json(
            { error: 'target URL, secretRef, and events are required.' },
            { status: 422 },
          )
        }
        const siteId = body.siteId ? String(body.siteId) : defaultSiteId
        if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
          return NextResponse.json(
            { error: 'Forbidden. No operator access to target site.' },
            { status: 403 },
          )
        }
        const secret = await resolveWebhookSecret(String(body.secretRef))
        if (!secret) {
          return NextResponse.json(
            { error: 'secretRef cannot be resolved in this environment.' },
            { status: 422 },
          )
        }

        try {
          await verifyWebhookEndpoint(String(body.target), secret)
        } catch (err) {
          return NextResponse.json(
            {
              error: err instanceof Error ? err.message : 'Target endpoint verification failed.',
            },
            { status: 422 },
          )
        }

        const created = await payload.create({
          collection: 'webhook-subscriptions' as never,
          data: {
            site: siteId,
            target: body.target,
            secretRef: body.secretRef,
            events: body.events,
            status: 'active',
            failureCount: 0,
            rotatedAt: new Date().toISOString(),
          } as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: siteId,
              action: 'webhook.subscribed',
              subject: { target: body.target, events: body.events, secretRef: body.secretRef },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json(
          { subscription: created, message: 'Webhook subscription verified and registered.' },
          { status: 201 },
        )
      }

      case 'rotate-webhook-secret': {
        if (!body.subscriptionId || !body.secretRef) {
          return NextResponse.json(
            { error: 'subscriptionId and secretRef are required.' },
            { status: 422 },
          )
        }
        const sub = await payload
          .findByID({
            collection: 'webhook-subscriptions' as never,
            id: body.subscriptionId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!sub)
          return NextResponse.json({ error: 'Webhook subscription not found.' }, { status: 404 })

        const targetSite = asId((sub as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        const secret = await resolveWebhookSecret(String(body.secretRef))
        if (!secret) {
          return NextResponse.json({ error: 'New secretRef cannot be resolved.' }, { status: 422 })
        }

        try {
          await verifyWebhookEndpoint(String((sub as any).target), secret)
        } catch (err) {
          return NextResponse.json(
            {
              error: err instanceof Error ? err.message : 'New secret endpoint challenge failed.',
            },
            { status: 422 },
          )
        }

        const updated = await payload.update({
          collection: 'webhook-subscriptions' as never,
          id: body.subscriptionId,
          data: {
            secretRef: body.secretRef,
            rotatedAt: new Date().toISOString(),
            status: 'active',
            failureCount: 0,
          } as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: (sub as any).site,
              action: 'webhook.secret_rotated',
              subject: { subscriptionId: body.subscriptionId, secretRef: body.secretRef },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json({
          subscription: updated,
          message: 'Webhook secret rotated and verified.',
        })
      }

      case 'toggle-webhook': {
        if (!body.subscriptionId || !body.status) {
          return NextResponse.json(
            { error: 'subscriptionId and status are required.' },
            { status: 422 },
          )
        }
        const sub = await payload
          .findByID({
            collection: 'webhook-subscriptions' as never,
            id: body.subscriptionId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!sub)
          return NextResponse.json({ error: 'Webhook subscription not found.' }, { status: 404 })

        const targetSite = asId((sub as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        const updated = await payload.update({
          collection: 'webhook-subscriptions' as never,
          id: body.subscriptionId,
          data: {
            status: body.status === 'active' ? 'active' : 'disabled',
            failureCount: body.status === 'active' ? 0 : undefined,
          } as never,
          overrideAccess: true,
        })

        return NextResponse.json({
          subscription: updated,
          message: `Webhook subscription is now ${body.status}.`,
        })
      }

      case 'redeliver-webhook': {
        if (!body.deliveryId) {
          return NextResponse.json({ error: 'deliveryId is required.' }, { status: 422 })
        }
        const delivery = await payload
          .findByID({
            collection: 'webhook-deliveries' as never,
            id: body.deliveryId,
            depth: 1,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!delivery) {
          return NextResponse.json({ error: 'Webhook delivery not found.' }, { status: 404 })
        }
        const sub = (delivery as any).subscription
        const subSite = asId(typeof sub === 'object' && sub ? sub.site : null)
        if (!grant.isGlobalOwner && (!subSite || !grant.authorizedSiteIds.includes(subSite))) {
          return NextResponse.json(
            { error: 'Forbidden. Delivery belongs to another site.' },
            { status: 403 },
          )
        }

        const redelivered = await redeliverWebhook(payload as any, body.deliveryId)

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: subSite || defaultSiteId,
              action: 'webhook.manual_redelivery',
              subject: { previousDeliveryId: body.deliveryId, newDeliveryId: redelivered.id },
              outcome: 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json(
          { delivery: redelivered, message: 'Delivery re-queued with fresh idempotency key.' },
          { status: 202 },
        )
      }

      case 'reconcile-provider': {
        if (!body.connectionId || !body.collection) {
          return NextResponse.json(
            { error: 'connectionId and collection are required.' },
            { status: 422 },
          )
        }
        if (!ALLOWED_COLLECTIONS.includes(body.collection as AllowedCollection)) {
          return NextResponse.json(
            { error: 'Disallowed or invalid provider collection.' },
            { status: 422 },
          )
        }

        const existing = await payload
          .findByID({
            collection: body.collection as never,
            id: body.connectionId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)

        if (!existing) {
          return NextResponse.json(
            { error: 'Connection record not found in provider collection.' },
            { status: 404 },
          )
        }

        const targetSite = asId((existing as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        // Reconciliation runs the family's real probe where one exists (AI test,
        // Bluesky session, POD adapter health) and records the observed result.
        // Families without a probe are reviewed configuration-only and never
        // have a success fabricated for them. Probes are read-only health
        // checks: no charges, emails, posts, or orders are performed.
        let probe: ProviderProbeResult = { performed: false }
        let probeMessage: string | null = null
        let effectiveStatus = String(
          (existing as any).status || (existing as any).credentialHealth || 'active',
        )
        if (body.collection === 'social-accounts') {
          effectiveStatus =
            (existing as any).credentialHealth === 'healthy'
              ? 'active'
              : (existing as any).credentialHealth === 'revoked'
                ? 'revoked'
                : (existing as any).credentialHealth === 'expired'
                  ? 'expired'
                  : 'unconfigured'
        }

        if (body.collection === 'ai-connections') {
          if ((existing as any).status === 'disconnected') {
            return NextResponse.json(
              {
                error: 'Connection is disconnected. Save a new connection to reconnect it.',
              },
              { status: 422 },
            )
          }
          const testedAt = new Date().toISOString()
          try {
            const apiKey = await connectionCredential(payload, String(body.connectionId))
            const result = await testAiProvider(
              {
                providerKey: (existing as any).providerKey as 'ai.ollama' | 'ai.openai-compatible',
                endpoint: String((existing as any).endpoint),
                apiKey,
                model: String((existing as any).model),
              },
              {
                scopeKey: `ai-probe:reconcile:${String(body.connectionId)}:${grant.user.id}`,
                limitPerMinute: AI_PROBE_REQUESTS_PER_MINUTE,
                consume: dbRateLimitConsumer(payload),
              },
            )
            probe = { performed: true, succeeded: true }
            effectiveStatus = 'active'
            await payload.update({
              collection: 'ai-connections' as never,
              id: body.connectionId,
              data: {
                status: 'active',
                models: result.models,
                capabilities: result.capabilities,
                lastError: null,
                lastTestedAt: testedAt,
              } as never,
              overrideAccess: true,
            })
          } catch (error) {
            if (
              error instanceof Error &&
              error.message.includes('credential encryption is not configured')
            ) {
              return NextResponse.json({ error: error.message }, { status: 500 })
            }
            probe = {
              performed: true,
              succeeded: false,
              error:
                'Connection test failed. Check endpoint, credentials, model, and provider health.',
            }
            effectiveStatus = 'degraded'
            await payload
              .update({
                collection: 'ai-connections' as never,
                id: body.connectionId,
                data: {
                  status: 'degraded',
                  models: [],
                  capabilities: [],
                  lastError: probe.error,
                  lastTestedAt: testedAt,
                } as never,
                overrideAccess: true,
              })
              .catch(() => null)
          }
        } else if (body.collection === 'social-accounts') {
          const network = String((existing as any).network || '')
          const resolvedCreds = credentialsForSocialAccount((existing as any).connectionReference)
          if (!resolvedCreds) {
            probeMessage =
              'No stored credentials were found for this account, so no live probe could run.'
          } else if (network === 'bluesky') {
            const identifier = resolvedCreds.identifier || resolvedCreds.handle
            const password = resolvedCreds.appPassword || resolvedCreds.password
            const service = resolvedCreds.service || 'http://127.0.0.1:3130'
            if (!identifier || !password) {
              probeMessage =
                'Bluesky identifier and app password are required before a live probe can run.'
            } else {
              const testedAt = new Date().toISOString()
              try {
                await blueskyAdapter.createSession(service, identifier, password)
                probe = { performed: true, succeeded: true }
                effectiveStatus = 'active'
                await payload.update({
                  collection: 'social-accounts' as never,
                  id: body.connectionId,
                  data: {
                    credentialHealth: 'healthy',
                    capabilityState: 'available',
                    lastVerifiedAt: testedAt,
                    diagnostics: {
                      ...((existing as any).diagnostics || {}),
                      testedAt,
                      status: 'healthy',
                      lastError: null,
                    },
                  } as never,
                  overrideAccess: true,
                })
              } catch (error) {
                probe = {
                  performed: true,
                  succeeded: false,
                  error: 'Bluesky session probe failed. Credentials were rejected.',
                }
                effectiveStatus = 'revoked'
                await payload
                  .update({
                    collection: 'social-accounts' as never,
                    id: body.connectionId,
                    data: {
                      credentialHealth: 'revoked',
                      capabilityState: 'unavailable',
                      lastVerifiedAt: testedAt,
                      diagnostics: {
                        ...((existing as any).diagnostics || {}),
                        testedAt,
                        status: 'revoked',
                        lastError: sanitizeSocialLog(
                          error instanceof Error ? error.message : String(error),
                        ),
                      },
                    } as never,
                    overrideAccess: true,
                  })
                  .catch(() => null)
              }
            }
          } else {
            probeMessage = `No live probe is available for the ${network || 'social'} network; health remains unverified.`
          }
        } else if (body.collection === 'pod-connections') {
          try {
            const adapter = adapterForPodConnection(existing as any)
            const revalidated = await revalidatePodConnection(
              {
                id: String((existing as any).id),
                siteId: asId((existing as any).site),
                providerKey: String((existing as any).providerKey),
                label: String((existing as any).label || 'Print On Demand'),
                remoteStoreId: (existing as any).remoteStoreId,
                remoteStoreName: (existing as any).remoteStoreName,
                encryptedApiKey: String((existing as any).encryptedApiKey || ''),
                encryptedWebhookSecret: (existing as any).encryptedWebhookSecret,
                status: (existing as any).status === 'degraded' ? 'degraded' : 'active',
                capabilities: ((existing as any).capabilities ||
                  {}) as PodConnectionRecord['capabilities'],
                lastHealthCheckedAt: (existing as any).lastHealthCheckedAt,
                lastHealthStatus: (existing as any).lastHealthStatus,
                lastHealthReason: (existing as any).lastHealthReason,
                disabledReason: (existing as any).disabledReason,
                createdAt: String((existing as any).createdAt),
                updatedAt: String((existing as any).updatedAt),
              },
              adapter,
            )
            probe = {
              performed: true,
              succeeded: revalidated.lastHealthStatus === 'healthy',
              error:
                revalidated.lastHealthStatus === 'healthy'
                  ? null
                  : revalidated.lastHealthReason || 'Provider health probe did not report healthy.',
            }
            effectiveStatus = revalidated.status
            await payload.update({
              collection: 'pod-connections' as never,
              id: body.connectionId,
              data: {
                status: revalidated.status,
                lastHealthCheckedAt: revalidated.lastHealthCheckedAt,
                lastHealthStatus: revalidated.lastHealthStatus,
                lastHealthReason: revalidated.lastHealthReason,
              } as never,
              overrideAccess: true,
            })
          } catch (error) {
            probeMessage = `Live POD health probe could not run: ${error instanceof Error ? error.message : 'adapter unavailable.'}`
          }
        }

        const reconciliation = reconcileProviderState({
          providerKey: String(
            (existing as any).providerKey || (existing as any).network || 'generic',
          ),
          status: effectiveStatus,
          credentialRef:
            (existing as any).credentialReference ||
            (existing as any).connectionReference ||
            (existing as any).encryptedApiKey ||
            null,
          scopes: Array.isArray((existing as any).scopes) ? (existing as any).scopes : [],
          expiresAt: (existing as any).expiresAt || (existing as any).credentialExpiresAt || null,
          probe,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: (existing as any).site || defaultSiteId,
              action: 'connection.reconciled',
              subject: {
                collection: body.collection,
                connectionId: body.connectionId,
                providerKey: (existing as any).providerKey || (existing as any).network,
                probePerformed: probe.performed,
                observedSuccess: reconciliation.observedSuccess,
                dryRun: !probe.performed,
                reconciliation,
              },
              outcome: probe.performed
                ? probe.succeeded
                  ? 'allowed'
                  : 'failed'
                : reconciliation.status === 'unconfigured' || reconciliation.status === 'expired'
                  ? 'failed'
                  : 'allowed',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json({
          reconciliation,
          probePerformed: probe.performed,
          message: probe.performed
            ? probe.succeeded
              ? 'Live provider probe succeeded and the observed result was recorded.'
              : 'Live provider probe failed; the observed failure was recorded and no success was claimed.'
            : probeMessage ||
              'Configuration reviewed without a live probe. No success was recorded; health remains unverified.',
        })
      }

      case 'disconnect-provider': {
        if (!body.connectionId || !body.collection) {
          return NextResponse.json(
            { error: 'connectionId and collection are required.' },
            { status: 422 },
          )
        }
        if (!ALLOWED_COLLECTIONS.includes(body.collection as AllowedCollection)) {
          return NextResponse.json(
            { error: 'Disallowed or invalid provider collection.' },
            { status: 422 },
          )
        }

        const existing = await payload
          .findByID({
            collection: body.collection as never,
            id: body.connectionId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)

        if (!existing) {
          return NextResponse.json({ error: 'Connection record not found.' }, { status: 404 })
        }

        const targetSite = asId((existing as any).site)
        if (
          !grant.isGlobalOwner &&
          (!targetSite || !grant.authorizedSiteIds.includes(targetSite))
        ) {
          return NextResponse.json(
            { error: 'Forbidden. Object belongs to another site.' },
            { status: 403 },
          )
        }

        const safeDisconnect = safeDisconnectProviderState({
          providerKey: String(
            (existing as any).providerKey || (existing as any).network || 'provider',
          ),
          label: String((existing as any).label || (existing as any).displayName || 'Connection'),
        })

        // Preserve all canonical records, orders, audit logs. Disconnect always
        // purges the usable credential, matching the family routes: AI envelope
        // rows are deleted, the POD API key envelope is overwritten with a
        // non-secret tombstone, and reference-only families lose their reference.
        let credentialsPurged = false
        const updateData: Record<string, any> = {}
        if (body.collection === 'merchant-connections') {
          updateData.status = 'disabled'
          updateData.credentialReference = null
          credentialsPurged = true
        } else if (body.collection === 'social-accounts') {
          updateData.credentialHealth = 'revoked'
          updateData.connectionReference = null
          credentialsPurged = true
        } else if (body.collection === 'pod-connections') {
          updateData.status = 'disabled'
          updateData.disabledReason = 'Disconnected safely by operator'
          updateData.encryptedApiKey = encryptCredential(POD_CREDENTIAL_TOMBSTONE)
          updateData.encryptedWebhookSecret = null
          credentialsPurged = true
        } else if (body.collection === 'ai-connections') {
          try {
            await payload.delete({
              collection: 'ai-credentials' as never,
              where: { connection: { equals: body.connectionId } },
              overrideAccess: true,
            })
          } catch {
            return NextResponse.json(
              {
                error: 'Credential purge failed; the connection was not disconnected.',
              },
              { status: 500 },
            )
          }
          updateData.status = 'disconnected'
          updateData.capabilities = []
          updateData.models = []
          updateData.lastError = null
          credentialsPurged = true
        } else if (body.collection === 'api-clients') {
          updateData.revokedAt = safeDisconnect.revokedAt
        } else if (body.collection === 'webhook-subscriptions') {
          updateData.status = 'disabled'
        }

        await payload.update({
          collection: body.collection as never,
          id: body.connectionId,
          data: updateData as never,
          overrideAccess: true,
        })

        await payload
          .create({
            collection: 'integration-audit-events' as never,
            data: {
              site: (existing as any).site || defaultSiteId,
              action: safeDisconnect.auditAction,
              subject: {
                collection: body.collection,
                connectionId: body.connectionId,
                label: (existing as any).label || (existing as any).displayName,
                canonicalDataPreserved: true,
                credentialsPurged,
              },
              outcome: 'allowed',
              occurredAt: safeDisconnect.revokedAt,
            } as never,
            overrideAccess: true,
          })
          .catch(() => null)

        return NextResponse.json({
          success: true,
          credentialsPurged,
          message: safeDisconnect.message,
        })
      }

      case 'rotate-credential-keys': {
        // Key rotation is instance-wide (every AI envelope shares the keyring),
        // so it is restricted to the global owner.
        if (!grant.isGlobalOwner) {
          return NextResponse.json(
            {
              error: 'Forbidden. Credential key rotation requires the global owner.',
            },
            { status: 403 },
          )
        }
        try {
          const summary = await rotateAiCredentialEnvelopes(payload)
          await payload
            .create({
              collection: 'integration-audit-events' as never,
              data: {
                site: defaultSiteId,
                action: 'credential_keys.rotated',
                subject: { family: 'ai-connections', ...summary },
                outcome: summary.failed > 0 ? 'failed' : 'allowed',
                occurredAt: new Date().toISOString(),
              } as never,
              overrideAccess: true,
            })
            .catch(() => null)
          return NextResponse.json({
            success: true,
            ...summary,
            message: `AI credential key rotation complete: ${summary.rotated} envelope(s) re-encrypted onto key ${summary.activeKeyId}, ${summary.alreadyCurrent} already current, ${summary.failed} failed.`,
          })
        } catch (error) {
          return NextResponse.json(
            {
              error: error instanceof Error ? error.message : 'Credential key rotation failed.',
            },
            { status: 500 },
          )
        }
      }

      case 'agent.draft-read': {
        // DEBT-02 / #60: the one mounted agent tool. The manifest, grants, and
        // target scope are all derived server-side — the request body only
        // names the site and the content record to read.
        if (!body.siteId || !body.contentId) {
          return NextResponse.json({ error: 'siteId and contentId are required.' }, { status: 422 })
        }
        const siteId = String(body.siteId)
        const contentId = String(body.contentId)

        const doc = await payload
          .findByID({
            collection: 'content' as never,
            id: contentId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!doc) {
          return NextResponse.json({ error: 'Content not found.' }, { status: 404 })
        }

        // Target scope comes from the loaded record, never the request body.
        // If the record lives on another site, the agent gate below denies
        // (and the denial is audited) instead of this route pre-empting it.
        const target = {
          siteId: asId((doc as any).site),
          publicationId: asId((doc as any).publication) || null,
          spaceId: asId((doc as any).space) || null,
        }

        const manifest = RENEGRADE_TOOL_MANIFESTS.find((m) => m.name === 'content.draft.read')

        // The tool grant exists only when the operator's access to the
        // requested site verified, exactly as sibling actions check it;
        // otherwise the gate denies on the missing grant.
        const siteAccessVerified = grant.isGlobalOwner || grant.authorizedSiteIds.includes(siteId)
        const grants = siteAccessVerified && manifest ? [manifest.permission] : []

        const result = await invokeIntegrationAgentTool({
          run: {
            id: randomUUID(),
            siteId,
            publicationId: target.publicationId,
            spaceId: target.spaceId,
            status: 'completed',
            audit: [],
          },
          manifest,
          tool: 'content.draft.read',
          target,
          // HARD-06 F6-1: bind any future idempotency key on this tool
          // to the record it read, so a key can never be replayed
          // against a different content record.
          toolInput: { contentId },
          grants,
          completed: new Map(),
          completedBindings: new Map(),
          // RC4-08 / #60: production dispatch goes through the durable
          // agent store (persisted run/call rows, database rate limit,
          // durable idempotency) instead of a per-request in-memory map.
          payload,
          actorId: auth?.user ? String(auth.user.id) : undefined,
          signal: request.signal,
          execute: async () => ({
            // Summary projection only (mirrors contentView in the v1 API):
            // the draft body / rich text never leaves through this tool.
            id: String((doc as any).id),
            title: (doc as any).title ?? null,
            status: (doc as any).status ?? null,
            contentType: (doc as any).contentType ?? null,
            canonicalPath: (doc as any).canonicalPath ?? null,
            updatedAt: (doc as any).updatedAt ? String((doc as any).updatedAt) : null,
          }),
        })

        // Unlike sibling actions, a failed audit write is NOT swallowed here:
        // this persisted row is the #60 evidence that the tool ran, so if it
        // cannot be written the action itself must fail rather than succeed
        // with no durable record.
        for (const entry of result.run.audit) {
          await payload.create({
            collection: 'integration-audit-events' as never,
            data: {
              site: siteId,
              action: 'agent.tool.content.draft.read',
              subject: {
                runId: result.run.id,
                auditId: entry.id,
                tool: entry.tool,
                targetCollection: 'content',
                targetId: contentId,
              },
              outcome: entry.status === 'completed' ? 'allowed' : 'denied',
              occurredAt: new Date().toISOString(),
            } as never,
            overrideAccess: true,
          })
        }

        if (result.run.status !== 'completed') {
          return NextResponse.json(
            {
              error: 'Forbidden. Agent tool invocation denied.',
              run: { id: result.run.id, status: result.run.status },
              output: null,
              audit: result.run.audit,
            },
            { status: 403 },
          )
        }

        return NextResponse.json({
          run: { id: result.run.id, status: result.run.status },
          output: result.output,
          audit: result.run.audit,
        })
      }

      case 'extensions.list':
      case 'extensions.review':
      case 'extensions.install':
      case 'extensions.enable':
      case 'extensions.disable':
      case 'extensions.upgrade':
      case 'extensions.invoke':
      case 'extensions.configure':
      case 'extensions.rollback':
      case 'extensions.export':
      case 'extensions.uninstall':
      case 'center.list':
      case 'center.modules.plan':
      case 'center.modules.apply':
      case 'center.modules.rollback':
      case 'surfaces.list':
      case 'surfaces.place':
      case 'surfaces.update':
      case 'surfaces.remove':
      case 'surfaces.render':
      case 'surfaces.inspect':
      case 'editor.insert':
      case 'records.list':
      case 'records.get':
      case 'records.put':
      case 'records.remove':
      case 'workflows.list':
      case 'workflows.runs':
      case 'workflows.subscribe':
      case 'workflows.unsubscribe':
      case 'workflows.setEnabled':
      case 'workflows.grants':
      case 'workflows.approveSubscription':
      case 'workflows.fire':
      case 'workflows.fireEvent':
      case 'workflows.execute':
      case 'workflows.approveRun':
      case 'workflows.cancel':
      case 'workflows.replay':
      case 'commerce.offers':
      case 'commerce.accountOrders':
      case 'commerce.entitlement':
      case 'commerce.membership':
      case 'commerce.support':
      case 'commerce.replay':
      case 'commerce.reconcile':
      case 'commerce.cursor':
      case 'commerce.checkoutReturn':
      case 'commerce.checkout':
      case 'commerce.applyFact':
      case 'commerce.pump':
      case 'commerce.redrive':
      case 'commerce.accountCancelOrder':
      case 'commerce.accountCancelEntitlement':
      case 'center.modules.export': {
        // RC4-12 (#72): staff-only extension lifecycle over the persisted
        // service. The body names a manifest KEY from the server-side
        // discovery set — never a manifest or code supplied by the caller.
        const { service, registry, packageRuntime } = await extensionService(payload)
        if (body.action === 'extensions.list') {
          return NextResponse.json({
            extensions: service.records().map((record) => extensionView(service, record)),
            // A04-fix (B08 F-13): a staged package discovery refused has
            // no lifecycle record, so the list above omits it entirely
            // and the operator's only signal was a bare 404 from the
            // keyed actions. The discovery diagnostics (frozen codes,
            // verbatim) ride along here — for the operator only:
            // deployment staging is operator-plane detail (the A06
            // operator gate's reasoning), so site-scoped staff keep
            // the plain list and never see the field.
            ...(grant.isGlobalOwner
              ? {
                  discoveryDiagnostics: (packageRuntime?.diagnostics() ?? []).map((diagnostic) => ({
                    key: diagnostic.plugin,
                    message: diagnostic.message,
                  })),
                }
              : {}),
            availableCapabilities: registry
              .available(
                service
                  .records()
                  .filter((record) => record.state === 'enabled')
                  .flatMap((record) =>
                    service.capabilities(record.manifest.key).map((capability) => ({
                      id: `${record.manifest.key}:${capability.key}`,
                      siteId: 'installation',
                      providerKey: record.manifest.key,
                      externalAccountId: record.manifest.key,
                      label: record.manifest.key,
                      status: 'active' as const,
                      encryptedSecretRef: null,
                      scopes: [],
                      expiresAt: null,
                      refreshMetadata: null,
                      capabilities: [capability],
                      lastHealthCheckAt: null,
                      lastError: null,
                      auditEventIds: [],
                    })),
                  ),
                new Date().toISOString(),
              )
              .map((capability) => capability.key),
          })
        }
        if (body.action === 'center.list') {
          // A06 Extension Center: one searchable catalog over the real
          // registries — native modules (A05 adapter plan), extensions
          // and packages (A02 lifecycle records + A04 runtime pointers),
          // connectors (the stored connection documents) and themes
          // (bundled renderers + discovered theme packages). Reads are
          // open to any authorized staff; the response carries
          // canOperate so the UI can explain, but mutations re-check
          // operator authority server-side regardless.
          const requestedSiteId = typeof body.siteId === 'string' ? body.siteId : undefined
          if (
            requestedSiteId &&
            !grant.isGlobalOwner &&
            !grant.authorizedSiteIds.includes(requestedSiteId)
          ) {
            return NextResponse.json(
              { error: 'Forbidden. You do not have operator access to this site.' },
              { status: 403 },
            )
          }
          const siteWhere = requestedSiteId
            ? { site: { equals: requestedSiteId } }
            : grant.isGlobalOwner
              ? undefined
              : grant.authorizedSiteIds.length === 1
                ? { site: { equals: grant.authorizedSiteIds[0] } }
                : { site: { in: grant.authorizedSiteIds } }

          const full = await loadFullRegistrations()
          const currentModules = resolveEnabledModules(process.env)
          const profilePath = process.env.RENEGADE_MODULE_PROFILE_FILE
          let profileFileError: string | null = null
          const stagedProfile = profilePath
            ? await readModuleProfileFile(profilePath).catch((error) => {
                profileFileError = error instanceof Error ? error.message : String(error)
                return null
              })
            : null
          const requestedModules = stagedProfile ? new Set(stagedProfile.modules) : currentModules
          const siteDocs = await payload
            .find({
              collection: 'sites' as never,
              where: grant.isGlobalOwner ? undefined : { id: { in: grant.authorizedSiteIds } },
              limit: 100,
              depth: 0,
              overrideAccess: true,
            })
            .catch(() => ({ docs: [] }))
          const plan = planModuleProfile({
            full,
            current: currentModules,
            requested: requestedModules,
            sites: (siteDocs.docs as any[]).map((doc) => ({
              id: String(doc.id),
              name: doc.name ? String(doc.name) : undefined,
            })),
          })

          const auditRes = await payload
            .find({
              collection: 'integration-audit-events' as never,
              where: siteWhere,
              limit: 200,
              sort: '-occurredAt',
              depth: 0,
              overrideAccess: true,
            })
            .catch(() => ({ docs: [] }))
          const auditByKey = new Map<string, ExtensionCenterAuditEntry[]>()
          for (const doc of auditRes.docs as any[]) {
            const action = String(doc.action ?? '')
            if (!action.startsWith('extension.')) continue
            const subject = (doc.subject ?? {}) as Record<string, unknown>
            const subjectKey = typeof subject.key === 'string' ? subject.key : null
            if (!subjectKey) continue
            const entries = auditByKey.get(subjectKey) ?? []
            entries.push({
              id: String(doc.id),
              action,
              outcome: String(doc.outcome ?? ''),
              occurredAt: doc.occurredAt ? String(doc.occurredAt) : '',
              subject,
            })
            auditByKey.set(subjectKey, entries)
          }

          const items: ExtensionCenterItem[] = plan.modules.map((report) =>
            moduleCenterItem(report),
          )
          for (const record of service.records()) {
            let pointer: { release: string; digest: string; activatedAt: string } | null = null
            let previous: { release: string; digest: string; activatedAt: string } | null = null
            if (record.source === 'trusted-package' && packageRuntime) {
              const pointers = await packageRuntime.pointers(record.manifest.key).catch(() => null)
              pointer = pointers?.current ?? null
              previous = pointers?.previous ?? null
            }
            items.push(
              extensionCenterItem({
                record,
                capabilities: service
                  .capabilities(record.manifest.key)
                  .map((capability) => capability.key),
                deploymentPolicy: DEPLOYMENT_GRANT_POLICY,
                catalogue: GRANT_CATALOGUE_V1.map((entry) => entry.key),
                audit: auditByKey.get(record.manifest.key) ?? [],
                packagePointer: pointer,
                packagePrevious: previous,
                candidateManifest: service.candidateManifest(record.manifest.key),
              }),
            )
          }
          for (const collection of ALLOWED_COLLECTIONS) {
            const res = await payload
              .find({
                collection: collection as never,
                where: siteWhere,
                limit: 100,
                depth: 0,
                overrideAccess: true,
              })
              .catch(() => ({ docs: [] }))
            for (const doc of res.docs as any[])
              items.push(connectorCenterItem(collection, doc as Record<string, unknown>))
          }
          items.push(...(await centerThemeItems()))

          return NextResponse.json({
            canOperate: grant.isGlobalOwner,
            role: grant.user.role ?? null,
            items,
            modulePlan: {
              current: plan.current,
              requested: plan.requested,
              diff: plan.diff,
              migrationRequired: plan.migrationRequired,
              migrationReason: plan.migrationReason,
              restartRequired: plan.restartRequired,
              restartReason: plan.restartReason,
              affectedSites: plan.affectedSites,
              diagnostics: plan.diagnostics,
              profileFileConfigured: Boolean(profilePath),
              profileFileError,
              export: exportModuleProfile(new Set(plan.requested)),
            },
            grantCatalogue: GRANT_CATALOGUE_V1,
            deploymentPolicy: DEPLOYMENT_GRANT_POLICY,
          })
        }
        if (body.action === 'center.modules.plan' || body.action === 'center.modules.export') {
          const raw =
            typeof body.modules === 'string'
              ? body.modules
              : Array.isArray(body.modules)
                ? body.modules.join(',')
                : ''
          if (body.action === 'center.modules.export') {
            try {
              const modules = parseEnabledModules(raw || undefined)
              return NextResponse.json({
                export: exportModuleProfile(modules),
                format: 'renegade-module-profile',
                version: 1,
              })
            } catch (error) {
              return NextResponse.json(
                blockedAction(
                  'The module profile could not be exported.',
                  error instanceof Error ? error.message : String(error),
                  'Use module ids from the registry (or "all"), then export again.',
                ),
                { status: 422 },
              )
            }
          }
          const plan = planModuleProfile({
            full: await loadFullRegistrations(),
            current: resolveEnabledModules(process.env),
            requestedRaw: raw,
          })
          return NextResponse.json({
            plan,
            export: exportModuleProfile(new Set(plan.requested)),
          })
        }
        if (body.action === 'center.modules.apply' || body.action === 'center.modules.rollback') {
          if (!grant.isGlobalOwner) {
            await auditExtensionAction(payload, {
              site: defaultSiteId,
              action:
                body.action === 'center.modules.apply'
                  ? 'module-profile.applied'
                  : 'module-profile.rolled-back',
              outcome: 'denied',
              subject: { attemptedAction: body.action },
            })
            return operatorOnlyDenial()
          }
          const profilePath = process.env.RENEGADE_MODULE_PROFILE_FILE
          if (!profilePath) {
            return NextResponse.json(
              blockedAction(
                'Module profile changes are not configured on this deployment.',
                'RENEGADE_MODULE_PROFILE_FILE is not set, so there is no managed profile file for the apply job to write; a browser action must never invent one or edit environment files.',
                'Set RENEGADE_MODULE_PROFILE_FILE in the deployment configuration, or use the self-host CLI: npm run modules:profile -- apply / rollback.',
              ),
              { status: 422 },
            )
          }
          if (body.action === 'center.modules.rollback') {
            const backup = await latestProfileBackup(profilePath)
            if (!backup) {
              return NextResponse.json(
                blockedAction(
                  'No module profile backup exists to roll back to.',
                  'Backups are created by the apply job each time it replaces a profile; none was found beside the profile file.',
                  'Apply a profile first, or restore a backup file manually and restart the deployment.',
                ),
                { status: 422 },
              )
            }
            await copyFile(backup, profilePath)
            const restored = await readModuleProfileFile(profilePath).catch(() => null)
            await auditExtensionAction(payload, {
              site: defaultSiteId,
              action: 'module-profile.rolled-back',
              outcome: 'allowed',
              subject: { modules: restored?.modules ?? [], backup },
            })
            return NextResponse.json({ restored, backup })
          }
          const raw =
            typeof body.modules === 'string'
              ? body.modules
              : Array.isArray(body.modules)
                ? body.modules.join(',')
                : ''
          const full = await loadFullRegistrations()
          const record = await runModuleApplyJob({
            full,
            store: createFileProfileStore(profilePath),
            effects: createDeploymentApplyEffects({ profilePath, full }),
            requestedRaw: raw,
            actor: { id: String(grant.user.id), isOperator: true },
            acceptMissingDependencies: body.acceptMissingDependencies === true,
          })
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'module-profile.applied',
            outcome: record.status === 'applied' ? 'allowed' : 'failed',
            subject: {
              modules: record.after,
              status: record.status,
              correlationId: record.correlationId,
            },
          })
          if (record.status !== 'applied') {
            return NextResponse.json(
              {
                ...blockedAction(
                  'Module profile was not applied.',
                  record.steps
                    .filter((step) => step.status === 'failed')
                    .map((step) => step.detail)
                    .join(' ') ||
                    record.diagnostics.map((diagnostic) => diagnostic.message).join(' '),
                  'Fix the issues named in the reason — or explicitly accept missing dependencies — then apply again.',
                ),
                record,
              },
              { status: 422 },
            )
          }
          return NextResponse.json({ record })
        }
        const key = typeof body.key === 'string' ? body.key : ''
        if (body.action === 'extensions.invoke') {
          // A04: the generic action gateway — versioned, namespaced
          // dispatch to a supervised package process through the same
          // staff auth as every sibling action. The endpoint, the
          // descriptor and the actor are all resolved server-side;
          // the body names only the plugin key, the declared command,
          // the site and the command body.
          if (body.version !== 1) {
            return NextResponse.json(
              { error: 'extensions.invoke requires protocol version 1.' },
              { status: 400 },
            )
          }
          if (!packageRuntime) {
            return NextResponse.json(
              { error: 'Package runtime is not configured on this deployment.' },
              { status: 503 },
            )
          }
          const siteId = typeof body.siteId === 'string' ? body.siteId : ''
          if (!siteId) {
            return NextResponse.json({ error: 'siteId is required.' }, { status: 422 })
          }
          if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
            return NextResponse.json(
              { error: 'Forbidden. Site is outside the operator grant.' },
              { status: 403 },
            )
          }
          const record = service.records().find((entry) => entry.manifest.key === key)
          const descriptor = packageRuntime.descriptorFor(key)
          if (!record || !descriptor) {
            return NextResponse.json(
              { error: `Unknown extension key: ${key || '(missing)'}` },
              { status: 404 },
            )
          }
          // V1 operator-plane actor rule (named decision, A04): the
          // authenticated operator acts with the plugin's recorded
          // review grants plus the descriptor's plugin-local command
          // grants — plugin-local grants have no other holder
          // registry in v1, and catalogue grants still require the
          // recorded review the gateway intersects against.
          const actorGrants = new Set<string>(record.grantedPermissions)
          for (const command of descriptor.commands)
            for (const grantKey of command.grants)
              if (!isCatalogueGrantV1(grantKey)) actorGrants.add(grantKey)
          const gateway = new ExtensionActionGateway({
            service,
            runtime: packageRuntime,
            journal: packageOperationJournal,
          })
          const response = await gateway.invoke({
            plugin: key,
            action: typeof body.command === 'string' ? body.command : '',
            site: siteId,
            actor: { id: String(grant.user.id), grants: [...actorGrants] },
            body:
              body.body && typeof body.body === 'object' && !Array.isArray(body.body)
                ? (body.body as Record<string, unknown>)
                : {},
            ...(typeof body.idempotencyKey === 'string' ? { key: body.idempotencyKey } : {}),
            ...(typeof body.expectedRevision === 'number'
              ? { expectedRevision: body.expectedRevision }
              : {}),
          })
          const httpStatus =
            response.status === 'accepted'
              ? 200
              : response.status === 'forbidden'
                ? 403
                : response.status === 'invalid'
                  ? 400
                  : response.status === 'conflict'
                    ? 409
                    : 503
          return NextResponse.json(response, { status: httpStatus })
        }
        if (
          body.action.startsWith('surfaces.') ||
          body.action.startsWith('records.') ||
          body.action === 'editor.insert'
        ) {
          // A07: native UI and content surfaces. Placements, editor
          // insertion and custom records are deployment-scoped host
          // data: reads are open to authorized staff (site-checked),
          // mutations are operator-only like every A06 deployment
          // change, and every denial/mutation is audited. Rendering
          // goes through the frozen A01 view model — the request names
          // slots and contribution IDs, never markup or code.
          // A07-fix-2: the same single composition point the
          // lifecycle composition above (and the commerce/workflow
          // compositions) run — descriptor map, Payload-backed
          // surface service, record-definition registration and the
          // records-channel attach are one step, never an inline
          // variant per branch.
          const { surfaces } = composePayloadRecordsChannel(payload, service)
          const surfaceSiteId = typeof body.siteId === 'string' ? body.siteId : null
          const siteAllowed =
            surfaceSiteId === null ||
            grant.isGlobalOwner ||
            grant.authorizedSiteIds.includes(surfaceSiteId)
          const siteForbidden = () =>
            NextResponse.json(
              { error: 'Forbidden. You do not have operator access to this site.' },
              { status: 403 },
            )
          const objectBody = (value: unknown): Record<string, unknown> =>
            value && typeof value === 'object' && !Array.isArray(value)
              ? (value as Record<string, unknown>)
              : {}
          try {
            if (body.action === 'surfaces.list') {
              if (!siteAllowed) return siteForbidden()
              const placements = await surfaces.listPlacements({ siteId: surfaceSiteId })
              return NextResponse.json({
                slots: SURFACE_SLOTS,
                placements,
                // availableContributions only lists effectively-enabled
                // plugins (A02 state), so every entry here is placeable.
                contributions: surfaces
                  .availableContributions()
                  .map(({ plugin, contribution }) => ({
                    id: contribution.id,
                    plugin,
                    surface: contribution.surface,
                    label: contribution.label,
                    propsVersion: contribution.propsVersion,
                    enabled: true,
                  })),
                canOperate: grant.isGlobalOwner,
              })
            }
            if (body.action === 'surfaces.render') {
              if (!siteAllowed) return siteForbidden()
              if (typeof body.slot !== 'string')
                return NextResponse.json({ error: 'slot is required.' }, { status: 422 })
              const rendered = await surfaces.renderSlot(body.slot as SurfaceSlotId, {
                siteId: surfaceSiteId,
                themeSlot: typeof body.themeSlot === 'string' ? body.themeSlot : null,
                mode: body.mode === 'preview' ? 'preview' : 'public',
              })
              return NextResponse.json(rendered)
            }
            if (body.action === 'surfaces.inspect') {
              const inspected = surfaces.inspector(
                typeof body.contributionId === 'string' ? body.contributionId : '',
              )
              if (!inspected)
                return NextResponse.json({ error: 'Unknown contribution.' }, { status: 404 })
              return NextResponse.json(inspected)
            }
            if (body.action === 'records.list') {
              if (!siteAllowed) return siteForbidden()
              const records = await surfaces.listRecords({
                plugin: typeof body.plugin === 'string' ? body.plugin : '',
                definition: typeof body.definition === 'string' ? body.definition : '',
                siteId: surfaceSiteId,
              })
              return NextResponse.json({ records })
            }
            if (body.action === 'records.get') {
              if (!siteAllowed) return siteForbidden()
              const record = await surfaces.getRecord(
                typeof body.plugin === 'string' ? body.plugin : '',
                typeof body.definition === 'string' ? body.definition : '',
                surfaceSiteId,
                typeof body.key === 'string' ? body.key : '',
              )
              if (!record) return NextResponse.json({ error: 'Record not found.' }, { status: 404 })
              return NextResponse.json({ record })
            }
            // Mutations below are operator-only (deployment-scoped).
            if (!grant.isGlobalOwner) {
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-surface.denied',
                outcome: 'denied',
                subject: { attemptedAction: body.action },
              })
              return operatorOnlyDenial()
            }
            if (body.action === 'surfaces.place') {
              const placement = await surfaces.place({
                slot: typeof body.slot === 'string' ? body.slot : '',
                themeSlot: typeof body.themeSlot === 'string' ? body.themeSlot : null,
                contributionId: typeof body.contributionId === 'string' ? body.contributionId : '',
                siteId: surfaceSiteId,
                props: objectBody(body.props),
                propsVersion: typeof body.propsVersion === 'number' ? body.propsVersion : undefined,
                status: body.status === 'published' ? 'published' : 'draft',
                position: typeof body.position === 'number' ? body.position : undefined,
              })
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-surface.placed',
                outcome: 'allowed',
                subject: { slot: placement.slot, contributionId: placement.contributionId },
              })
              return NextResponse.json({ placement })
            }
            if (body.action === 'surfaces.update') {
              const placement = await surfaces.updatePlacement(
                typeof body.id === 'string' ? body.id : '',
                {
                  props: body.props !== undefined ? objectBody(body.props) : undefined,
                  propsVersion:
                    typeof body.propsVersion === 'number' ? body.propsVersion : undefined,
                  status:
                    body.status === 'published' || body.status === 'draft'
                      ? body.status
                      : undefined,
                  position: typeof body.position === 'number' ? body.position : undefined,
                },
              )
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-surface.updated',
                outcome: 'allowed',
                subject: { slot: placement.slot, contributionId: placement.contributionId },
              })
              return NextResponse.json({ placement })
            }
            if (body.action === 'surfaces.remove') {
              await surfaces.removePlacement(typeof body.id === 'string' ? body.id : '')
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-surface.removed',
                outcome: 'allowed',
                subject: { id: typeof body.id === 'string' ? body.id : null },
              })
              return NextResponse.json({ removed: true })
            }
            if (body.action === 'editor.insert') {
              // Typed editor insertion: build the core contribution
              // block from the typed inspector input and append it to
              // the layout's block list, validated by the layout
              // system's own validateLayout before anything is saved —
              // a layout whose surface/slot refuses the component
              // (e.g. a global shell region with a fixed allowlist)
              // refuses the insert, with the reason surfaced here. The
              // collection hooks re-run the same validation on save.
              const layoutId = typeof body.layoutId === 'string' ? body.layoutId : ''
              if (!layoutId)
                return NextResponse.json({ error: 'layoutId is required.' }, { status: 422 })
              const doc = (await payload
                .findByID({
                  collection: 'page-layouts' as never,
                  id: layoutId,
                  depth: 0,
                  overrideAccess: true,
                })
                .catch(() => null)) as Record<string, any> | null
              if (!doc) return NextResponse.json({ error: 'Layout not found.' }, { status: 404 })
              const docSiteId =
                typeof doc.site === 'string' ? doc.site : ((doc.site as { id?: string })?.id ?? '')
              if (docSiteId && !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(docSiteId))
                return siteForbidden()
              // Doc → PageLayout, mirroring the layouts route's mapping.
              const layout: PageLayout = {
                version: Number(doc.layoutVersion ?? doc.version ?? 1) as 1,
                id: layoutId,
                siteId: docSiteId,
                name: typeof doc.name === 'string' ? doc.name : undefined,
                path: typeof doc.path === 'string' ? doc.path : '',
                status: doc.status === 'published' ? 'published' : 'draft',
                themeId: (typeof doc.themeId === 'string'
                  ? doc.themeId
                  : 'neutral-starter') as PageLayout['themeId'],
                surface: (doc.surface as PageLayout['surface']) ?? 'page',
                slot: (doc.slot as PageLayout['slot']) ?? 'main',
                templateId: typeof doc.templateId === 'string' ? doc.templateId : undefined,
                templateVersion:
                  typeof doc.templateVersion === 'number' ? doc.templateVersion : undefined,
                templateMode: doc.templateMode as PageLayout['templateMode'],
                isRetired: doc.isRetired === true,
                category: typeof doc.category === 'string' ? doc.category : undefined,
                blocks: Array.isArray(doc.blocks) ? doc.blocks : [],
                unknownBlocks: Array.isArray(doc.unknownBlocks) ? doc.unknownBlocks : [],
                revision: typeof doc.revision === 'number' ? doc.revision : 1,
                publishedRevision:
                  typeof doc.publishedRevision === 'number' ? doc.publishedRevision : undefined,
              }
              const block = surfaces.buildContributionBlock(
                typeof body.contributionId === 'string' ? body.contributionId : '',
                objectBody(body.props),
                typeof body.blockId === 'string' ? { blockId: body.blockId } : {},
              )
              const next = insertBlockIntoLayout(layout, block)
              const { validateLayout } = await import('@/modules/public/page-builder')
              const checked = validateLayout(next)
              const fatal = checked.errors.filter(
                (error) => !error.startsWith('Unavailable component preserved:'),
              )
              const insertedSurvives = checked.layout.blocks.some(
                (candidate) => candidate.id === block.id,
              )
              if (fatal.length > 0 || !insertedSurvives) {
                return NextResponse.json(
                  blockedAction(
                    'The layout refused this block.',
                    fatal.length > 0
                      ? fatal.join(' ')
                      : 'The contribution component is not available in this layout\u2019s surface or slot.',
                    'Insert into a page or article main slot, or fix the named layout problem.',
                  ),
                  { status: 422 },
                )
              }
              try {
                await payload.update({
                  collection: 'page-layouts' as never,
                  id: layoutId,
                  data: {
                    blocks: checked.layout.blocks,
                    unknownBlocks: checked.layout.unknownBlocks ?? layout.unknownBlocks,
                    revision: next.revision,
                  } as never,
                  depth: 0,
                  overrideAccess: true,
                })
              } catch (error) {
                return NextResponse.json(
                  blockedAction(
                    'The layout refused this block.',
                    error instanceof Error ? error.message : 'Layout validation failed.',
                    'Insert into a page or article main slot, or fix the named layout problem.',
                  ),
                  { status: 422 },
                )
              }
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-surface.inserted',
                outcome: 'allowed',
                subject: { layoutId, contributionId: block.props.contributionId },
              })
              return NextResponse.json({
                layout: { id: layoutId, revision: next.revision },
                block,
              })
            }
            if (body.action === 'records.put') {
              const record = await surfaces.putRecord({
                plugin: typeof body.plugin === 'string' ? body.plugin : '',
                definition: typeof body.definition === 'string' ? body.definition : '',
                siteId: surfaceSiteId,
                key: typeof body.key === 'string' ? body.key : '',
                data: objectBody(body.data),
                expectedRevision:
                  typeof body.expectedRevision === 'number' ? body.expectedRevision : undefined,
              })
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-record.written',
                outcome: 'allowed',
                subject: { plugin: record.plugin, definition: record.definition, key: record.key },
              })
              return NextResponse.json({ record })
            }
            if (body.action === 'records.remove') {
              const removed = await surfaces.removeRecord(
                typeof body.plugin === 'string' ? body.plugin : '',
                typeof body.definition === 'string' ? body.definition : '',
                surfaceSiteId,
                typeof body.key === 'string' ? body.key : '',
              )
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension-record.removed',
                outcome: 'allowed',
                subject: {
                  plugin: typeof body.plugin === 'string' ? body.plugin : null,
                  key: typeof body.key === 'string' ? body.key : null,
                },
              })
              return NextResponse.json({ removed })
            }
            return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
          } catch (error) {
            if (error instanceof SurfaceError) {
              return NextResponse.json(
                blockedAction(error.message, error.code, 'Correct the request and try again.'),
                { status: error.status },
              )
            }
            throw error
          }
        }
        if (body.action.startsWith('workflows.')) {
          // A08: open workflows and jobs. Bindings are code-registered
          // server-side — the request names binding IDs, subscription
          // IDs and run IDs, never code, crons or grant definitions.
          // Reads are open to authorized staff (site-checked);
          // subscriptions, approvals, fires and run controls are
          // operator-only and audited, in the A06/A07 shape. Execution
          // itself runs through the same service entry point the
          // `extension-workflow-run` Payload task calls.
          const workflows = await createPayloadWorkflowService(payload)
          const workflowSiteId = typeof body.siteId === 'string' ? body.siteId : null
          const siteAllowed =
            workflowSiteId === null ||
            grant.isGlobalOwner ||
            grant.authorizedSiteIds.includes(workflowSiteId)
          const siteForbidden = () =>
            NextResponse.json(
              { error: 'Forbidden. You do not have operator access to this site.' },
              { status: 403 },
            )
          const stringList = (value: unknown): string[] =>
            Array.isArray(value)
              ? value.filter((entry): entry is string => typeof entry === 'string')
              : []
          const objectBody = (value: unknown): Record<string, unknown> =>
            value && typeof value === 'object' && !Array.isArray(value)
              ? (value as Record<string, unknown>)
              : {}
          try {
            if (body.action === 'workflows.list') {
              if (!siteAllowed) return siteForbidden()
              const subscriptions = await workflows.listSubscriptions({
                siteId: workflowSiteId,
              })
              const runs = await workflows.listRuns({})
              return NextResponse.json({
                bindings: workflows.listBindings().map(({ binding, pluginState }) => ({
                  id: binding.id,
                  plugin: binding.plugin,
                  label: binding.label,
                  trigger: binding.trigger,
                  action: binding.action,
                  grants: binding.grants,
                  pluginState,
                })),
                subscriptions,
                runs: runs.slice(-50),
                canOperate: grant.isGlobalOwner,
              })
            }
            if (body.action === 'workflows.runs') {
              if (!siteAllowed) return siteForbidden()
              const runs = await workflows.listRuns({
                ...(typeof body.subscriptionId === 'string'
                  ? { subscriptionId: body.subscriptionId }
                  : {}),
                ...(typeof body.since === 'string' ? { since: body.since } : {}),
              })
              return NextResponse.json({ runs })
            }
            if (!grant.isGlobalOwner) {
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'workflow.action',
                outcome: 'denied',
                subject: { attemptedAction: body.action },
              })
              return operatorOnlyDenial()
            }
            if (body.action === 'workflows.subscribe') {
              if (!siteAllowed) return siteForbidden()
              const subscription = await workflows.subscribe({
                bindingId: typeof body.bindingId === 'string' ? body.bindingId : '',
                siteId: workflowSiteId,
                approvedGrants: stringList(body.approvedGrants),
                approveSensitive: body.approveSensitive === true,
                config: objectBody(body.config),
                actorId: String(grant.user.id),
              })
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'workflow.subscription.created',
                outcome: 'allowed',
                subject: {
                  subscriptionId: subscription.id,
                  bindingId: subscription.bindingId,
                  approval: subscription.approval,
                },
              })
              return NextResponse.json({ subscription })
            }
            if (body.action === 'workflows.unsubscribe') {
              const id = typeof body.subscriptionId === 'string' ? body.subscriptionId : ''
              await workflows.unsubscribe(id)
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'workflow.subscription.removed',
                outcome: 'allowed',
                subject: { subscriptionId: id },
              })
              return NextResponse.json({ removed: true })
            }
            if (body.action === 'workflows.setEnabled') {
              const subscription = await workflows.setSubscriptionEnabled(
                typeof body.subscriptionId === 'string' ? body.subscriptionId : '',
                body.enabled === true,
              )
              return NextResponse.json({ subscription })
            }
            if (body.action === 'workflows.grants') {
              const subscription = await workflows.setSubscriptionGrants(
                typeof body.subscriptionId === 'string' ? body.subscriptionId : '',
                { by: String(grant.user.id), grants: stringList(body.grants) },
              )
              return NextResponse.json({ subscription })
            }
            if (body.action === 'workflows.approveSubscription') {
              const subscription = await workflows.approveSubscription(
                typeof body.subscriptionId === 'string' ? body.subscriptionId : '',
                { by: String(grant.user.id), grants: stringList(body.grants) },
              )
              return NextResponse.json({ subscription })
            }
            if (body.action === 'workflows.fire') {
              const run = await workflows.fire({
                subscriptionId: typeof body.subscriptionId === 'string' ? body.subscriptionId : '',
                input: objectBody(body.input),
                ...(typeof body.idempotencyKey === 'string'
                  ? { idempotencyKey: body.idempotencyKey }
                  : {}),
                actorId: String(grant.user.id),
              })
              return NextResponse.json({ run })
            }
            if (body.action === 'workflows.fireEvent') {
              if (!siteAllowed) return siteForbidden()
              const runs = await workflows.fireEvent({
                event: typeof body.event === 'string' ? body.event : '',
                siteId: workflowSiteId,
                input: objectBody(body.input),
                ...(typeof body.idempotencyKey === 'string'
                  ? { idempotencyKey: body.idempotencyKey }
                  : {}),
                actorId: String(grant.user.id),
              })
              return NextResponse.json({ runs })
            }
            if (body.action === 'workflows.execute') {
              const run = await workflows.executeRun(
                typeof body.runId === 'string' ? body.runId : '',
              )
              return NextResponse.json({ run })
            }
            if (body.action === 'workflows.approveRun') {
              const run = await workflows.approveRun(
                typeof body.runId === 'string' ? body.runId : '',
                { by: String(grant.user.id) },
              )
              return NextResponse.json({ run })
            }
            if (body.action === 'workflows.cancel') {
              const run = await workflows.cancelRun(
                typeof body.runId === 'string' ? body.runId : '',
                { by: String(grant.user.id) },
              )
              return NextResponse.json({ run })
            }
            if (body.action === 'workflows.replay') {
              const run = await workflows.replayRun(
                typeof body.runId === 'string' ? body.runId : '',
              )
              return NextResponse.json({ run })
            }
            return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
          } catch (error) {
            if (error instanceof WorkflowError) {
              return NextResponse.json(
                blockedAction(error.message, error.code, 'Correct the request and try again.'),
                { status: error.status },
              )
            }
            throw error
          }
        }
        if (body.action.startsWith('commerce.')) {
          // A09: commerce and durable events. Offers are code-registered
          // server-side — the request names offer IDs, order IDs and
          // fact payloads, never prices or entitlement definitions.
          // Reads are open to authorized staff (site-checked); checkout,
          // fact application, the delivery pump, dead-letter re-drive
          // and support-assisted account cancels are operator-only.
          // Settlement is applied
          // only from verified facts: the checkout-return action is a
          // status read and can never fulfill an order.
          const commerce = await createPayloadCommerceService(payload)
          const commerceSiteId = typeof body.siteId === 'string' ? body.siteId : null
          const siteAllowed =
            commerceSiteId === null ||
            grant.isGlobalOwner ||
            grant.authorizedSiteIds.includes(commerceSiteId)
          const siteForbidden = () =>
            NextResponse.json(
              { error: 'Forbidden. You do not have operator access to this site.' },
              { status: 403 },
            )
          const requiredSiteId = () => {
            if (!commerceSiteId)
              throw new CommerceError('commerce.invalid', 'This action requires a siteId.')
            return commerceSiteId
          }
          try {
            if (body.action === 'commerce.offers') {
              if (!siteAllowed) return siteForbidden()
              const offers = await commerce.listOffers()
              return NextResponse.json({ offers, canOperate: grant.isGlobalOwner })
            }
            if (body.action === 'commerce.accountOrders') {
              if (!siteAllowed) return siteForbidden()
              const accountId = typeof body.accountId === 'string' ? body.accountId : ''
              const orders = await commerce.listAccountOrders({
                actorId: accountId,
                siteId: requiredSiteId(),
                accountId,
              })
              return NextResponse.json({ orders })
            }
            if (body.action === 'commerce.entitlement') {
              if (!siteAllowed) return siteForbidden()
              const entitlement = await commerce.readEntitlement({
                siteId: requiredSiteId(),
                accountId: typeof body.accountId === 'string' ? body.accountId : '',
                entitlement: typeof body.entitlement === 'string' ? body.entitlement : '',
              })
              return NextResponse.json({ entitlement })
            }
            if (body.action === 'commerce.membership') {
              if (!siteAllowed) return siteForbidden()
              const membership = await commerce.readMembership({
                siteId: requiredSiteId(),
                accountId: typeof body.accountId === 'string' ? body.accountId : '',
              })
              return NextResponse.json({ membership })
            }
            if (body.action === 'commerce.support') {
              if (!siteAllowed) return siteForbidden()
              const support = await commerce.readSupportHandoff({
                siteId: requiredSiteId(),
                orderId: typeof body.orderId === 'string' ? body.orderId : '',
              })
              return NextResponse.json({ support })
            }
            if (body.action === 'commerce.replay') {
              if (!siteAllowed) return siteForbidden()
              const feed = await commerce.replayFeed({
                siteId: requiredSiteId(),
                ...(typeof body.plugin === 'string' ? { plugin: body.plugin } : {}),
                ...(typeof body.afterSequence === 'number'
                  ? { afterSequence: body.afterSequence }
                  : {}),
                ...(typeof body.beforeSequence === 'number'
                  ? { beforeSequence: body.beforeSequence }
                  : {}),
                ...(typeof body.limit === 'number' ? { limit: body.limit } : {}),
              })
              return NextResponse.json({ feed })
            }
            if (body.action === 'commerce.reconcile') {
              if (!siteAllowed) return siteForbidden()
              const report = await commerce.reconcile({ siteId: requiredSiteId() })
              return NextResponse.json({ report })
            }
            if (body.action === 'commerce.cursor') {
              if (!siteAllowed) return siteForbidden()
              const cursor = await commerce.deliveryCursor({
                plugin: typeof body.plugin === 'string' ? body.plugin : '',
                siteId: requiredSiteId(),
              })
              return NextResponse.json({ cursor })
            }
            if (body.action === 'commerce.checkoutReturn') {
              // A paid redirect never fulfills: this returns the
              // order's current state and changes nothing.
              const result = await commerce.noteCheckoutReturn({
                orderId: typeof body.orderId === 'string' ? body.orderId : '',
              })
              return NextResponse.json({ order: result.order })
            }
            if (!grant.isGlobalOwner) {
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'commerce.action',
                outcome: 'denied',
                subject: { attemptedAction: body.action },
              })
              return operatorOnlyDenial()
            }
            if (body.action === 'commerce.checkout') {
              if (!siteAllowed) return siteForbidden()
              const order = await commerce.beginCheckout({
                siteId: requiredSiteId(),
                accountId: typeof body.accountId === 'string' ? body.accountId : '',
                offerId: typeof body.offerId === 'string' ? body.offerId : '',
                checkoutKey: typeof body.checkoutKey === 'string' ? body.checkoutKey : '',
                ...(typeof body.lineId === 'string' ? { lineId: body.lineId } : {}),
              })
              return NextResponse.json({ order })
            }
            if (body.action === 'commerce.applyFact') {
              const fact = body.fact
              if (!fact || typeof fact !== 'object' || Array.isArray(fact))
                throw new CommerceError('commerce.invalid', 'applyFact requires a fact object.')
              const record = fact as Record<string, unknown>
              const applied = await commerce.applyFact({
                factId: typeof record.factId === 'string' ? record.factId : '',
                kind:
                  record.kind === 'pending' || record.kind === 'refunded' ? record.kind : 'settled',
                siteId: typeof record.siteId === 'string' ? record.siteId : '',
                orderId: typeof record.orderId === 'string' ? record.orderId : '',
                revision: typeof record.revision === 'number' ? record.revision : 0,
                ...(typeof record.amountMinor === 'string'
                  ? { amountMinor: record.amountMinor }
                  : {}),
                ...(typeof record.currency === 'string' ? { currency: record.currency } : {}),
                renewal: record.renewal === true,
                ...(typeof record.periodEndsAt === 'string'
                  ? { periodEndsAt: record.periodEndsAt }
                  : {}),
                occurredAt:
                  typeof record.occurredAt === 'string'
                    ? record.occurredAt
                    : new Date().toISOString(),
              })
              return NextResponse.json({ fact: applied })
            }
            if (body.action === 'commerce.pump') {
              const summary = await commerce.pumpDeliveries()
              return NextResponse.json({ summary })
            }
            if (body.action === 'commerce.redrive') {
              // A09-fix-2: operator re-drive of a dead-lettered
              // delivery. Operator-only (the gate above), site-checked
              // like the other mutations, and audited by the service:
              // the dead-lettered chapter closes into the row's
              // history and the row returns to the pump's queue.
              if (!siteAllowed) return siteForbidden()
              const delivery = await commerce.redriveDelivery({
                eventId: typeof body.eventId === 'string' ? body.eventId : '',
                plugin: typeof body.plugin === 'string' ? body.plugin : '',
                by: String(grant.user.id),
              })
              return NextResponse.json({ delivery })
            }
            if (body.action === 'commerce.accountCancelOrder') {
              // Support-assisted: the operator acts for the named
              // account; the service's private-account rule is met by
              // naming the account as its own actor, and the operator
              // gate above plus the audit trail carry the authority.
              const accountId = typeof body.accountId === 'string' ? body.accountId : ''
              const order = await commerce.cancelAccountOrder({
                actorId: accountId,
                siteId: requiredSiteId(),
                accountId,
                orderId: typeof body.orderId === 'string' ? body.orderId : '',
              })
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'commerce.order.cancelled',
                outcome: 'allowed',
                subject: { orderId: order.id, accountId, by: 'support' },
              })
              return NextResponse.json({ order })
            }
            if (body.action === 'commerce.accountCancelEntitlement') {
              const accountId = typeof body.accountId === 'string' ? body.accountId : ''
              const entitlement = await commerce.cancelAccountEntitlement({
                actorId: accountId,
                siteId: requiredSiteId(),
                accountId,
                entitlementId: typeof body.entitlementId === 'string' ? body.entitlementId : '',
              })
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'commerce.entitlement.cancelled',
                outcome: 'allowed',
                subject: { entitlementId: entitlement.id, accountId, by: 'support' },
              })
              return NextResponse.json({ entitlement })
            }
            return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
          } catch (error) {
            if (error instanceof CommerceError) {
              return NextResponse.json(
                blockedAction(error.message, error.code, 'Correct the request and try again.'),
                { status: error.status },
              )
            }
            throw error
          }
        }
        if (OPERATOR_ONLY_ACTIONS.has(body.action) && !grant.isGlobalOwner) {
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: EXTENSION_AUDIT_ACTIONS[body.action] ?? 'extension.action',
            outcome: 'denied',
            subject: { key, attemptedAction: body.action },
          })
          return operatorOnlyDenial()
        }
        const discovered =
          discoveredExtension(key) ??
          (service.records().find((entry) => entry.manifest.key === key)
            ? {
                manifest: service.records().find((entry) => entry.manifest.key === key)!.manifest,
              }
            : undefined)
        if (!discovered) {
          // A04-fix (B08 F-13): a key the lifecycle does not know may
          // still be a staged package that discovery refused. Its
          // refusal reason — the frozen diagnostic, verbatim — is the
          // operator's answer, not a bare 404 that cannot distinguish
          // a digest typo from a contract-version refusal. The package
          // stays exactly as contained as before: no record is created
          // here, nothing is discovered, enabled or served; the
          // attempt is audited as denied, like the operator-gate
          // denial above, so the failure is identifiable from records.
          const refusal = packageRuntime
            ?.diagnostics()
            .find((diagnostic) => diagnostic.plugin !== null && diagnostic.plugin === key)
          if (refusal) {
            await auditExtensionAction(payload, {
              site: defaultSiteId,
              action: EXTENSION_AUDIT_ACTIONS[body.action] ?? 'extension.action',
              outcome: 'denied',
              subject: { key, attemptedAction: body.action, diagnostic: refusal.message },
            })
            return NextResponse.json(
              blockedAction(
                `Extension package refused at discovery: ${key}`,
                refusal.message,
                'Fix the staged pair in the deployment staging area so discovery verification passes (descriptor, pinned publisher and archive digest), then try again.',
              ),
              { status: 422 },
            )
          }
          return NextResponse.json(
            { error: `Unknown extension key: ${key || '(missing)'}` },
            { status: 404 },
          )
        }
        if (body.action === 'extensions.review') {
          // A02: the explicit, recorded permission review. This is the
          // ONLY action that approves permissions — install/enable no
          // longer auto-approve whatever the manifest requests. The
          // review is persisted, stamped with the reviewing operator and
          // bound to the manifest digest it approved.
          const approved = Array.isArray(body.approved)
            ? body.approved.filter(
                (permission: unknown): permission is string => typeof permission === 'string',
              )
            : []
          const record = service.reviewPermissions(key, approved, String(grant.user.id))
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.reviewed',
            outcome: 'allowed',
            // A06-fix: while a successor is staged the review binds
            // the CANDIDATE — the audit names the digest it actually
            // bound, never the installed release's by implication.
            subject: record.candidateReview
              ? {
                  key,
                  approved: record.candidateReview.permissionsReviewed,
                  digest: record.candidateReview.digest,
                  candidate: true,
                }
              : { key, approved: record.permissionsReviewed, digest: record.approvedDigest },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.install') {
          const record = service.install(key)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.installed',
            outcome: 'allowed',
            subject: { key, state: record.state },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.enable') {
          const record = await service.enable(key)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.enabled',
            outcome: 'allowed',
            subject: { key, state: record.state },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.disable') {
          const record = await service.disable(key)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.disabled',
            outcome: 'allowed',
            subject: { key, state: record.state },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.upgrade') {
          const current = service.records().find((entry) => entry.manifest.key === key)!
          if (current.source === 'trusted-package' && packageRuntime) {
            // A06-fix (B07 F-07): a package upgrade promotes the STAGED
            // successor pair — never the record's own current manifest,
            // which is what this action resolved before, making every
            // package upgrade a 200-wearing no-op and every rollback
            // impossible (no second activation ever produced a previous
            // pointer). The lifecycle gate runs first (recorded review
            // bound to the staged digest, grant diff against the
            // candidate); only a passing gate flips the runtime's
            // current/previous pointers via stageAndActivate.
            const staged = packageRuntime.descriptorFor(key)
            if (!staged) {
              return NextResponse.json(
                blockedAction(
                  'Upgrade is not available for this package.',
                  'No verified staged pair exists for this package in the deployment staging area, so there is no successor release to promote.',
                  'Stage the successor release pair (archive plus digest-bound descriptor) in the deployment staging area, then run the upgrade again.',
                ),
                { status: 422 },
              )
            }
            if (
              extensionManifestDigest(staged.manifest) === extensionManifestDigest(current.manifest)
            ) {
              return NextResponse.json(
                blockedAction(
                  'No newer release is staged for this package.',
                  `The staged pair is the installed release itself (${staged.versions.release}); an upgrade needs a distinct successor, and re-activating the same bytes is not an upgrade.`,
                  'Stage the successor release pair in the deployment staging area, record its review, then run the upgrade again.',
                ),
                { status: 422 },
              )
            }
            const record = await service.upgradeStagedCandidate(key, async () => {
              const pointer = await packageRuntime.stageAndActivate(key)
              return { release: pointer.release, digest: pointer.digest }
            })
            await service.flushPersistence()
            if (
              record.installedVersion !== staged.versions.release ||
              record.approvedDigest !== extensionManifestDigest(staged.manifest)
            ) {
              // Refused at the review gate or failed during activation:
              // the diagnostics are the gate's own errors, surfaced in
              // the Center's structured shape — never a success view.
              await auditExtensionAction(payload, {
                site: defaultSiteId,
                action: 'extension.upgraded',
                outcome: 'denied',
                subject: { key, diagnostics: record.diagnostics },
              })
              return NextResponse.json(
                blockedAction(
                  'Upgrade refused.',
                  record.diagnostics.join(' ') || 'The staged candidate could not be promoted.',
                  'Record a review of the staged release (its permissions and digest) in the Extension Center, then run the upgrade again.',
                ),
                { status: 422 },
              )
            }
            if (record.state !== 'enabled' && record.state !== 'degraded') {
              // The promotion flipped the pointers and handshook the
              // new worker; a package whose record is not enabled does
              // not keep a live worker.
              await packageRuntime.stopWorker(key).catch(() => undefined)
            }
            await auditExtensionAction(payload, {
              site: defaultSiteId,
              action: 'extension.upgraded',
              outcome: 'allowed',
              subject: {
                key,
                state: record.state,
                version: record.installedVersion,
                digest: record.approvedDigest,
              },
            })
            const pointers = await packageRuntime.pointers(key).catch(() => null)
            return NextResponse.json({
              extension: extensionView(service, record),
              pointer: pointers?.current ?? null,
            })
          }
          const record = await service.upgrade(key, discovered.manifest)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.upgraded',
            outcome: 'allowed',
            subject: { key, state: record.state, version: record.installedVersion },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.configure') {
          // A06: operator configuration, validated against the manifest's
          // own configSchema before anything is stored.
          if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) {
            return NextResponse.json(
              blockedAction(
                'Configuration must be a JSON object.',
                'The configure action stores one JSON object per extension; arrays and scalars have no fields the manifest schema could describe.',
                'Send a JSON object whose fields match the extension’s config schema.',
              ),
              { status: 422 },
            )
          }
          const current = service.records().find((entry) => entry.manifest.key === key)!
          const issues = validateExtensionConfig(
            current.manifest.configSchema,
            body.config as Record<string, unknown>,
          )
          if (issues.length) {
            return NextResponse.json(
              blockedAction(
                'Configuration does not match this extension’s config schema.',
                issues.join(' '),
                `Fix the fields named in the reason so they match the manifest’s config schema (version ${current.manifest.configSchema.version}), then save again.`,
              ),
              { status: 422 },
            )
          }
          const record = service.configure(key, body.config as Record<string, unknown>)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.configured',
            outcome: 'allowed',
            subject: { key },
          })
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.rollback') {
          // A06: package rollback flips the A04 runtime pointers back to
          // the previous reviewed release and reconciles the record.
          const current = service.records().find((entry) => entry.manifest.key === key)!
          if (current.source !== 'trusted-package' || !packageRuntime) {
            await auditExtensionAction(payload, {
              site: defaultSiteId,
              action: 'extension.rolled-back',
              outcome: 'denied',
              subject: { key, attemptedAction: body.action },
            })
            return NextResponse.json(
              blockedAction(
                'Rollback is not available for this extension.',
                'Only independently released packages keep a previous release pointer; this extension is a local deployment (or the package runtime is not configured), so there is no previous release recorded to return to.',
                'Redeploy the previous version through your release process, or restore the deployment from its own backups.',
              ),
              { status: 422 },
            )
          }
          let pointer
          try {
            pointer = await packageRuntime.rollback(key)
          } catch (error) {
            return NextResponse.json(
              blockedAction(
                'Rollback failed.',
                error instanceof Error ? error.message : String(error),
                'Stage the previous release in the staging area again, then retry the rollback.',
              ),
              { status: 422 },
            )
          }
          const record = await service.notePackageRollback(key, pointer.release)
          await service.flushPersistence()
          if (record.state !== 'enabled' && record.state !== 'degraded') {
            // The pointer flip relaunched the previous release's
            // worker; a package whose record is not enabled does not
            // keep a live worker (A06-fix, mirroring the upgrade path).
            await packageRuntime.stopWorker(key).catch(() => undefined)
          }
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.rolled-back',
            outcome: 'allowed',
            subject: { key, release: pointer.release, digest: pointer.digest },
          })
          return NextResponse.json({ extension: extensionView(service, record), pointer })
        }
        if (body.action === 'extensions.export') {
          // A06: the export bundle is the extension's own data (manifest
          // snapshot, record state, configuration) — and completing it
          // stamps the record, which is what an export-policy uninstall
          // checks. The stamp is server-side truth, never a request flag.
          const current = service.records().find((entry) => entry.manifest.key === key)!
          const bundle = {
            format: 'renegade-extension-export',
            version: 1,
            key,
            exportedAt: new Date().toISOString(),
            exportedBy: String(grant.user.id),
            manifest: current.manifest,
            state: current.state,
            installedVersion: current.installedVersion,
            config: current.config,
            grantedPermissions: current.grantedPermissions,
            appliedMigrationVersions: current.appliedMigrationVersions,
          }
          const record = service.markExported(key)
          await service.flushPersistence()
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.exported',
            outcome: 'allowed',
            subject: { key },
          })
          return NextResponse.json({ export: bundle, extension: extensionView(service, record) })
        }
        // extensions.uninstall — A06: the choice must match the manifest's
        // declared uninstall policy. Retain and archive keep the
        // extension's data; export requires a completed export on record;
        // delete is a separately confirmed choice, never a default.
        const current = service.records().find((entry) => entry.manifest.key === key)!
        const uninstallCheck = checkUninstallRequest(current.manifest.uninstall, {
          mode: typeof body.mode === 'string' ? body.mode : undefined,
          confirmDelete: body.confirmDelete === true,
          exported: current.lastExportAt !== null,
        })
        if (!uninstallCheck.ok) {
          await auditExtensionAction(payload, {
            site: defaultSiteId,
            action: 'extension.uninstalled',
            outcome: 'denied',
            subject: { key, mode: typeof body.mode === 'string' ? body.mode : null },
          })
          return NextResponse.json(
            {
              error: uninstallCheck.error,
              reason: uninstallCheck.reason,
              recovery: uninstallCheck.recovery,
            },
            { status: 422 },
          )
        }
        const result = await service.uninstall(key, {
          confirmDelete: body.confirmDelete === true,
          exported: current.lastExportAt !== null,
        })
        await service.flushPersistence()
        await auditExtensionAction(payload, {
          site: defaultSiteId,
          action: 'extension.uninstalled',
          outcome: 'allowed',
          subject: { key, mode: uninstallCheck.mode },
        })
        return NextResponse.json({ success: true, ...result })
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Operation failed.' },
      { status: 500 },
    )
  }
}
