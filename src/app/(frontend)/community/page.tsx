import type { Metadata } from 'next'
import Link from 'next/link'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import config from '@payload-config'
import { getPayload } from 'payload'

import { CommunityFeed } from '@/modules/community/components/CommunityFeed'
import { CommunitySearch } from '@/modules/community/components/CommunitySearch'
import { Leaderboard } from '@/modules/community/components/Leaderboard'
import { getCommunityFeatures } from '@/modules/community/features'
import { communitySiteForHost } from '@/modules/community/site-scope'
import { currentMember, readMemberSession } from '@/modules/identity/member-identity'
import { isRegisteredCollection } from '@/modules/public/registered-collections'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Community',
  description: 'The newest posts from the people and places you follow — chronological, always.',
}

/**
 * RC4-05: the community home — the hallway.
 *
 * Signed-in members get their own feed (followed members + their
 * own posts + newest forum threads). Everyone else gets the
 * admin-placed feed when one is placed, and the community's public
 * surfaces either way. Community stays its own area; the feed an
 * admin places on the main page is the bridge, not a merger.
 */
export default async function CommunityHomePage() {
  const payload = await getPayload({ config })
  if (!isRegisteredCollection(payload, 'discussions')) notFound()
  const requestHeaders = await headers()
  const siteId = await communitySiteForHost(payload, requestHeaders.get('host')).catch(
    () => 'default',
  )
  const viewerId = await currentMember(payload as never, readMemberSession(requestHeaders)).catch(
    () => null,
  )
  const features = await getCommunityFeatures(payload, siteId).catch(() => null)

  return (
    <main className="container mx-auto max-w-5xl px-6 py-12">
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight">Community</h1>
        <p className="mt-2 text-stone-600 dark:text-stone-300">
          The newest posts from your people — chronological, no algorithm.
        </p>
        <nav className="mt-4 flex gap-4 text-sm">
          <Link href="/forums" className="text-red-700 dark:text-red-400 hover:underline">
            Forums
          </Link>
          <Link href="/members" className="text-red-700 dark:text-red-400 hover:underline">
            Members
          </Link>
          {viewerId ? (
            <Link
              href="/community/bookmarks"
              className="text-red-700 dark:text-red-400 hover:underline"
            >
              Saved
            </Link>
          ) : null}
        </nav>
      </header>

      <div className="grid gap-10 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-8">
          <CommunitySearch siteId={siteId} />
          {features?.feed === false ? (
            <p className="text-sm text-stone-600 dark:text-stone-400">
              The feed is switched off on this site.
            </p>
          ) : viewerId ? (
            <CommunityFeed siteId={siteId} mode="member" />
          ) : (
            <CommunityFeed
              siteId={siteId}
              mode="placed"
              emptyMessage="No feed is placed here right now. Browse the forums to see what the community is discussing."
            />
          )}
        </div>
        <aside className="min-w-0 space-y-8">
          {features?.xp === false ? null : <Leaderboard siteId={siteId} />}
        </aside>
      </div>
    </main>
  )
}
