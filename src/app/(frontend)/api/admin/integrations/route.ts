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
import { randomUUID } from 'node:crypto'
import { RENEGRADE_TOOL_MANIFESTS } from '@/modules/extensions/agent-runtime'
import { invokeIntegrationAgentTool } from '@/modules/integrations/agent-service'
import {
  createExtensionLifecycleService,
  discoveredExtension,
} from '@/modules/extensions/discovery'
import { PayloadExtensionRecordStore } from '@/modules/extensions/payload-store'
import { CapabilityRegistry } from '@/modules/extensions/registry'
import {
  developmentEmailAdapter,
  localFilesystemAdapter,
} from '@/modules/extensions/reference-adapters'
import type { ExtensionRecord } from '@/modules/extensions/lifecycle'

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
 */
async function extensionService(payload: any) {
  const service = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
  await service.hydrate()
  const registry = new CapabilityRegistry(
    [developmentEmailAdapter, localFilesystemAdapter],
    (key) => service.records().find((record) => record.manifest.key === key)?.state,
  )
  return { service, registry }
}

const extensionView = (
  service: ReturnType<typeof createExtensionLifecycleService>,
  record: ExtensionRecord,
) => ({
  key: record.manifest.key,
  version: record.installedVersion ?? record.manifest.version,
  manifestVersion: record.manifest.version,
  state: record.state,
  diagnostics: record.diagnostics,
  permissionsReviewed: record.permissionsReviewed,
  appliedMigrationVersions: record.appliedMigrationVersions,
  capabilities: service.capabilities(record.manifest.key).map((capability) => capability.key),
})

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
      case 'extensions.install':
      case 'extensions.enable':
      case 'extensions.disable':
      case 'extensions.upgrade':
      case 'extensions.uninstall': {
        // RC4-12 (#72): staff-only extension lifecycle over the persisted
        // service. The body names a manifest KEY from the server-side
        // discovery set — never a manifest or code supplied by the caller.
        const { service, registry } = await extensionService(payload)
        if (body.action === 'extensions.list') {
          return NextResponse.json({
            extensions: service.records().map((record) => extensionView(service, record)),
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
        const key = typeof body.key === 'string' ? body.key : ''
        const discovered = discoveredExtension(key)
        if (!discovered) {
          return NextResponse.json(
            { error: `Unknown extension key: ${key || '(missing)'}` },
            { status: 404 },
          )
        }
        if (body.action === 'extensions.install') {
          // A staff install action is the permission review for the
          // manifest's declared permissions.
          service.reviewPermissions(key, discovered.manifest.permissions)
          const record = service.install(key)
          await service.flushPersistence()
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.enable') {
          service.reviewPermissions(key, discovered.manifest.permissions)
          const record = await service.enable(key)
          await service.flushPersistence()
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.disable') {
          const record = await service.disable(key)
          await service.flushPersistence()
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        if (body.action === 'extensions.upgrade') {
          const record = await service.upgrade(key, discovered.manifest)
          await service.flushPersistence()
          return NextResponse.json({ extension: extensionView(service, record) })
        }
        const result = await service.uninstall(key, {
          confirmDelete: body.confirmDelete === true,
          exported: body.exported === true,
        })
        await service.flushPersistence()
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
