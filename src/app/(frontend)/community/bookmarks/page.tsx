import type { Metadata } from 'next'
import Link from 'next/link'
import { headers } from 'next/headers'
import config from '@payload-config'
import { getPayload } from 'payload'

import { BookmarkList } from '@/modules/community/components/BookmarkList'
import { communitySiteForHost } from '@/modules/community/site-scope'
import { currentMember, readMemberSession } from '@/modules/identity/member-identity'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Saved posts',
  description: 'Your private saved list.',
}

/** RC4-05: the member's private saved list — visible only to them. */
export default async function BookmarksPage() {
  const payload = await getPayload({ config })
  const requestHeaders = await headers()
  const siteId = await communitySiteForHost(payload, requestHeaders.get('host')).catch(
    () => 'default',
  )
  const viewerId = await currentMember(payload as never, readMemberSession(requestHeaders)).catch(
    () => null,
  )

  return (
    <main className="container mx-auto max-w-3xl px-6 py-12">
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight">Saved</h1>
        <p className="mt-2 text-stone-600 dark:text-stone-300">
          Posts and threads you saved. This list is private — only you can see it.
        </p>
      </header>
      {viewerId ? (
        <BookmarkList siteId={siteId} />
      ) : (
        <p className="text-sm text-stone-500">
          <Link href="/member-auth" className="text-red-700 dark:text-red-400 hover:underline">
            Sign in
          </Link>{' '}
          to see your saved posts.
        </p>
      )}
    </main>
  )
}
