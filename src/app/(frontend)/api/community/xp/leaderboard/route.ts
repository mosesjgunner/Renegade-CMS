import config from '@payload-config'
import { getPayload } from 'payload'

import { assertCommunityFeature } from '@/modules/community/features'
import { CommunityError } from '@/modules/community/service'
import { getLeaderboard, type LeaderboardWindow } from '@/modules/community/xp'
import { publicSiteForHost } from '@/modules/public/site-scope'

/** RC4-05: XP leaderboard — 7d / 30d / all-time windows. */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId') ?? request.headers.get('x-site-id') ?? 'default'
  if (siteId !== (await publicSiteForHost(payload, request.headers.get('host'))))
    return Response.json({ error: 'Site access denied.' }, { status: 404 })
  try {
    await assertCommunityFeature(payload, siteId, 'xp')
    const rawWindow = url.searchParams.get('window') ?? 'all'
    const window: LeaderboardWindow = rawWindow === '7d' || rawWindow === '30d' ? rawWindow : 'all'
    const limit = Number(url.searchParams.get('limit') ?? 25)
    const entries = await getLeaderboard(payload, {
      siteId,
      window,
      limit: Number.isFinite(limit) ? limit : 25,
    })
    return Response.json({ window, entries })
  } catch (err: unknown) {
    if (err instanceof CommunityError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return Response.json({ error: 'Failed to fetch leaderboard' }, { status: 500 })
  }
}
