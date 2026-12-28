import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'
import {
  APP_PROTOCOL,
  CapabilitiesSchema,
  FeatureDTOSchema,
  NativeGrantSchema,
  validateNativeGrant,
  type AppSpec,
  type Capabilities,
} from './contracts'
import { canDiscoverPublic } from '../public/contracts'
import { resolveDiscoveryDocument } from '../public/discovery'
import type { ActorBinding } from './native-grants'

/** Only live native resource handlers are advertised as ready. Other declared
 * features stay unavailable pending their actual APP-PRO client/server passes. */
export function nativeCapabilities(
  spec: AppSpec,
  now = new Date(),
  podcastsRegistered = false,
  physicalStoreReviewRegistered = false,
): Capabilities {
  const features = spec.features.map((key) => ({
    key,
    enabled:
      spec.audience === 'reader' &&
      (key === 'articles' ||
        (key === 'podcasts' && podcastsRegistered) ||
        (key === 'store' && physicalStoreReviewRegistered)),
    reason:
      spec.audience === 'reader' &&
      (key === 'articles' ||
        (key === 'podcasts' && podcastsRegistered) ||
        (key === 'store' && physicalStoreReviewRegistered))
        ? ('ready' as const)
        : key === 'store' && spec.audience === 'reader'
          ? ('configuration-required' as const)
          : ('unavailable' as const),
  }))
  return CapabilitiesSchema.parse({
    protocol: APP_PROTOCOL,
    siteId: spec.siteId,
    appId: spec.appId,
    origin: spec.origin,
    audience: spec.audience,
    specRevision: spec.revision,
    permissionRevision: spec.revision,
    issuedAt: now.toISOString(),
    expiresAt: new Date(+now + 60_000).toISOString(),
    features,
  })
}

/** Published public metadata only, never drafts, member-only bodies or raw
 * Payload records. Scope comes from verified host, not client filters. */
export async function nativeArticles(
  payload: Payload,
  spec: AppSpec,
  actor: ActorBinding | null,
  now = new Date(),
) {
  const capabilities = nativeCapabilities(spec, now)
  if (!capabilities.features.some((f) => f.key === 'articles' && f.enabled)) return null
  const found = await payload.find({
    collection: 'content',
    where: {
      and: [
        { site: { equals: spec.siteId } },
        { contentType: { equals: 'article' } },
        { status: { in: ['published', 'updated'] } },
        { visibility: { equals: 'public' } },
      ],
    },
    depth: 0,
    limit: 25,
    sort: '-publishedAt',
    overrideAccess: true,
  })
  const visible = found.docs.filter(
    (record) =>
      record.requiredEntitlement == null &&
      canDiscoverPublic(
        { ...record, removeFromDiscovery: record.removeFromDiscovery === true },
        now,
      ),
  )
  const results = await Promise.all(
    visible.map(async (record) => {
      const doc = await resolveDiscoveryDocument(payload, {
        collection: 'content',
        record: record as unknown as Record<string, unknown>,
        siteId: spec.siteId,
        path: String(record.canonicalPath),
      })
      if (!doc.indexability.indexable || doc.canonicalUrl !== doc.publicUrl) return null
      const dto = FeatureDTOSchema.safeParse({
        protocol: APP_PROTOCOL,
        siteId: spec.siteId,
        appId: spec.appId,
        resourceId: String(record.id),
        revision: spec.revision,
        audience: 'reader',
        kind: 'article',
        title: doc.title.value.slice(0, 200),
        summary: (doc.description.value ?? '').slice(0, 2000),
      })
      if (!dto.success) return null
      if (actor) {
        // A server-side, request-local grant is not a bearer credential. Canonical
        // actor check and live public resource selection precede this validation.
        const expected = {
          origin: spec.origin,
          siteId: spec.siteId,
          appId: spec.appId,
          audience: spec.audience,
          actorId: actor.actorId,
          permissionRevision: spec.revision,
          resourceId: String(record.id),
          feature: 'articles' as const,
          action: 'read' as const,
        }
        const grant = NativeGrantSchema.parse({
          protocol: APP_PROTOCOL,
          ...expected,
          issuer: spec.origin,
          grantId: randomUUID(),
          correlationId: randomUUID(),
          issuedAt: now.toISOString(),
          expiresAt: new Date(+now + 60_000).toISOString(),
        })
        if (!validateNativeGrant(grant, expected, capabilities, now)) return null
      }
      return dto.data
    }),
  )
  return results.filter(Boolean)
}
