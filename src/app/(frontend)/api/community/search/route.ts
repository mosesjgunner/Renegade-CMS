import config from '@payload-config'
import { getPayload } from 'payload'

import { searchCommunityPosts } from '@/modules/community/discussion-operations'
import { CommunityError } from '@/modules/community/service'
import { publicSiteForHost } from '@/modules/public/site-scope'

/**
 * RC4-05: full-text community search — post bodies and thread
 * titles. Only public, published, moderation-clear content can
 * ever match (enforced in the query; see searchCommunityPosts).
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  try {
    const page = Number(url.searchParams.get('page') ?? 1)
    const result = await searchCommunityPosts(payload, {
      siteId,
      query: url.searchParams.get('q') ?? '',
      page: Number.isFinite(page) ? page : 1,
    })
    return Response.json(result)
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to search' }, { status: 500 })
  }
}
