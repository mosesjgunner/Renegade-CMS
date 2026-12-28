import type { Payload } from 'payload'
import type { AppSpec } from './contracts'
import type { ActorBinding } from './native-grants'
import { checkNativeActor } from './native-authority'
import { hasEntitlement } from '../commerce/subscription-service'
import { membershipAccessState, readRequiredEntitlement } from './native-entitlement-policy'

/** Server-side effective-grant adapter, separate from billing.
 * Never infer access from billing state or expose payment and grant evidence. */
export async function nativeMembershipAccess(payload: Payload, spec: AppSpec, actor: ActorBinding) {
  if (
    spec.audience !== 'reader' ||
    actor.audience !== 'reader' ||
    !spec.features.includes('membership') ||
    !payload.collections.entitlements ||
    !(await checkNativeActor(payload, spec, actor))
  )
    return null
  const now = new Date().toISOString()
  const found = await payload.find({
    collection: 'entitlements',
    where: {
      and: [
        { 'supporter.member': { equals: actor.actorId } },
        { site: { equals: spec.siteId } },
        { startsAt: { less_than_equal: now } },
        { or: [{ endsAt: { exists: false } }, { endsAt: { greater_than: now } }] },
        { or: [{ revokedAt: { exists: false } }, { revokedAt: { equals: null } }] },
      ],
    },
    depth: 0,
    limit: 25,
    sort: 'id',
    overrideAccess: true,
  })
  const policies = new Map<string, NonNullable<ReturnType<typeof readRequiredEntitlement>>>()
  for (const row of found.docs) {
    const policy = readRequiredEntitlement(row)
    if (policy) policies.set(JSON.stringify(policy), policy)
  }
  const effective = (
    await Promise.all(
      [...policies.values()].map(async (policy) =>
        (await hasEntitlement(payload, {
          subjectId: actor.actorId,
          siteId: spec.siteId,
          ...policy,
          now,
        }))
          ? policy
          : null,
      ),
    )
  ).filter((x) => x !== null)
  // Paid status is a separate billing question. A truncated/incompatible page
  // cannot prove there are no effective grants.
  const incomplete = found.hasNextPage || found.docs.some((x) => !readRequiredEntitlement(x))
  if (!(await checkNativeActor(payload, spec, actor))) return null
  return {
    siteId: spec.siteId,
    appId: spec.appId,
    specRevision: spec.revision,
    checkedAt: now,
    state: membershipAccessState(effective.length, incomplete),
    incomplete,
    effective,
    // No store checkout/cancellation promises or provider URLs are returned.
    accountSettingsPath: '/members/settings',
  }
}
