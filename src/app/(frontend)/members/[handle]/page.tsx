import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound, permanentRedirect } from 'next/navigation'
import config from '@payload-config'
import { getPayload } from 'payload'

import { resolveSiteSettings } from '@/modules/core/site-settings'
import { currentMember, readMemberSession } from '@/modules/identity/member-identity'
import { loadProfileProjection, ProfileAccessError } from '@/modules/community/profile-projection'
import { getSpaceFeed } from '@/modules/community/feed'
import { getCommunityFeatures } from '@/modules/community/features'
import { getMemberXpSummary } from '@/modules/community/xp'
import { ProfileRelationshipActions } from '@/modules/community/ProfileRelationshipActions'
import { communitySiteForHost } from '@/modules/community/site-scope'

export const dynamic = 'force-dynamic'

async function profileForRequest(handle: string) {
  const payload = await getPayload({ config })
  const requestHeaders = await headers()
  const siteId = await communitySiteForHost(payload, requestHeaders.get('host')).catch(() =>
    notFound(),
  )
  const viewerId = await currentMember(payload as never, readMemberSession(requestHeaders))
  try {
    return {
      ...(await loadProfileProjection(payload, handle, siteId, viewerId ?? undefined)),
      siteId,
      viewerId,
    }
  } catch (error) {
    if (error instanceof ProfileAccessError) notFound()
    throw error
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>
}): Promise<Metadata> {
  const { handle } = await params
  const { profile, siteId } = await profileForRequest(handle)
  const payload = await getPayload({ config })
  const settings = await resolveSiteSettings(payload as never).catch(() => null)
  const origin = settings
    ? settings.canonicalOriginsBySite[siteId] || settings.canonicalOrigin
    : null
  return {
    title: `${profile.displayName} · Community`,
    description: profile.bio?.slice(0, 160),
    robots: { index: profile.discoverable, follow: profile.discoverable },
    ...(profile.discoverable && origin
      ? { alternates: { canonical: `${origin}/members/${profile.handle}` } }
      : {}),
  }
}

export default async function MemberProfilePage({
  params,
}: {
  params: Promise<{ handle: string }>
}) {
  const { handle } = await params
  const { profile, redirected, siteId, viewerId } = await profileForRequest(handle)
  if (redirected) permanentRedirect(`/members/${profile.handle}`)
  // RC4-05: the Space is the source; the profile renders the
  // member's own newest posts (the feed is the aggregation layer
  // that carries them to followers) plus their play-layer summary.
  const payload = await getPayload({ config })
  const features = await getCommunityFeatures(payload, siteId).catch(() => null)
  const xpSummary =
    features?.xp === false
      ? null
      : await getMemberXpSummary(payload, siteId, profile.memberId).catch(() => null)
  const spaceFeed =
    features?.feed === false
      ? null
      : await getSpaceFeed(payload, { siteId, memberId: profile.memberId, limit: 10 }).catch(
          () => null,
        )
  return (
    <main className="max-w-2xl mx-auto px-6 py-16">
      {profile.coverUrl ? (
        <img
          src={profile.coverUrl}
          alt={profile.coverAlt || ''}
          className="mb-6 aspect-[3/1] w-full rounded-lg object-cover"
        />
      ) : null}
      <h1 className="text-3xl font-bold">{profile.displayName}</h1>
      {profile.avatarUrl ? (
        <img
          src={profile.avatarUrl}
          alt={profile.avatarAlt || `${profile.displayName}'s avatar`}
          className="mt-5 h-24 w-24 rounded-full object-cover"
        />
      ) : null}
      {profile.bio ? <p className="mt-4 whitespace-pre-wrap">{profile.bio}</p> : null}
      {profile.links?.length ? (
        <ul className="mt-6 grid gap-2">
          {profile.links.map(
            (link, index) =>
              link && (
                <li key={index}>
                  <a href={link.url} rel="noopener noreferrer me" target="_blank">
                    {link.label}
                  </a>
                </li>
              ),
          )}
        </ul>
      ) : null}
      {viewerId && viewerId !== profile.memberId ? (
        <ProfileRelationshipActions siteId={siteId} targetMemberId={profile.memberId} />
      ) : null}
      {xpSummary ? (
        <section aria-label="Community standing" className="mt-8" data-testid="profile-xp">
          <p className="text-sm text-stone-600 dark:text-stone-300">
            Level {xpSummary.level.index + 1} · {xpSummary.level.name} · {xpSummary.points} points
          </p>
          {xpSummary.badges.length ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {xpSummary.badges.map((badge) => (
                <li
                  key={badge.key}
                  className="rounded-full border border-stone-200 dark:border-stone-800 px-2.5 py-1 text-xs"
                >
                  {badge.label}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {spaceFeed ? (
        <section aria-label="Latest posts" className="mt-10" data-testid="space-feed">
          <h2 className="text-xl font-semibold">Latest posts</h2>
          {spaceFeed.entries.length === 0 ? (
            <p className="mt-3 text-sm text-stone-500">No public posts yet.</p>
          ) : (
            <ul className="mt-4 space-y-3">
              {spaceFeed.entries.map((entry) => (
                <li
                  key={entry.id}
                  className="rounded-lg border border-stone-200 dark:border-stone-800 p-4"
                >
                  <p className="text-sm font-semibold">{entry.discussionTitle}</p>
                  <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">{entry.body}</p>
                  <time className="mt-2 block text-xs text-stone-400">
                    {new Date(entry.createdAt).toLocaleString()}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </main>
  )
}
