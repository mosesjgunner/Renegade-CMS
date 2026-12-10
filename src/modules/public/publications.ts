import { cache } from 'react'
import type { Payload } from 'payload'

/**
 * The site's current public publication (newest active + public row),
 * or undefined when the site has none.
 */
async function loadPublicPublicationUncached(
  payload: Payload,
  siteId: string,
): Promise<Record<string, unknown> | undefined> {
  if (!siteId) return undefined
  const publications = await payload.find({
    collection: 'publications',
    where: {
      and: [
        { site: { equals: siteId } },
        { status: { equals: 'active' } },
        { visibility: { equals: 'public' } },
      ],
    },
    sort: '-createdAt',
    limit: 1,
    depth: 1,
    overrideAccess: true,
  } as never)
  return publications.docs[0] as unknown as Record<string, unknown> | undefined
}

/**
 * Per-request dedupe for the public publication lookup (PERF-06,
 * following the `site-scope.ts` / `site-settings.ts` pattern). This
 * one loader replaces three inline copies of the same find that the
 * root layout, the home page and the catch-all page each ran per
 * request. Keyed on the scalar (siteId); depth 1 is the union of what
 * the call sites read (the layout reads the populated navigation and
 * site relation, the pages read the site id / existence — both shapes
 * are handled by their existing string-or-object site extraction).
 * React `cache` scopes the memo to one request render, so separate
 * requests, route handlers and worker/CLI calls (no request store)
 * resolve fresh exactly as before.
 */
export const loadPublicPublication = cache(
  async (payload: Payload, siteId: string): Promise<Record<string, unknown> | undefined> =>
    loadPublicPublicationUncached(payload, siteId),
)
