import Link from 'next/link'
import type { Payload } from 'payload'

import { getPlacedFeed } from '../feed'

/**
 * RC4-05: the admin-placed feed, rendered on the site's main page.
 *
 * The website is the website and the community is the community —
 * this section is the bridge an admin chose to build between them:
 * it renders only when the site's feed placement is enabled, with
 * the sources the admin picked, newest first. No placement, no
 * section; the main page is otherwise untouched.
 */
export async function PlacedFeedSection({ payload, siteId }: { payload: Payload; siteId: string }) {
  const page = await getPlacedFeed(payload, siteId).catch(() => null)
  if (!page || !page.placementEnabled || page.entries.length === 0) return null
  return (
    <section
      aria-label="Latest from the community"
      data-testid="placed-feed"
      className="container mx-auto max-w-5xl px-6 py-10"
    >
      <h2 className="text-xl font-semibold">Latest from the community</h2>
      <div className="mt-4 space-y-3">
        {page.entries.map((entry) => (
          <article
            key={`${entry.kind}:${entry.id}`}
            className="rounded-lg border border-stone-200 dark:border-stone-800 p-4"
          >
            <header className="flex items-baseline justify-between gap-2">
              {entry.canonicalPath ? (
                <Link href={entry.canonicalPath} className="text-sm font-semibold hover:underline">
                  {entry.discussionTitle ?? 'Post'}
                </Link>
              ) : (
                <span className="text-sm font-semibold">{entry.discussionTitle ?? 'Post'}</span>
              )}
              <time className="shrink-0 text-xs text-stone-500">
                {new Date(entry.createdAt).toLocaleString()}
              </time>
            </header>
            <p className="mt-1 text-sm text-stone-700 dark:text-stone-300">{entry.body}</p>
          </article>
        ))}
      </div>
      <p className="mt-4 text-sm">
        <Link href="/community" className="text-red-700 dark:text-red-400 hover:underline">
          Visit the community →
        </Link>
      </p>
    </section>
  )
}
