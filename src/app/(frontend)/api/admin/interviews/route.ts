import config from '@payload-config'
import { getPayload } from 'payload'
import type { Interview } from '@/payload-types'
import {
  hasInterviewPublicationConsent,
  exportInterview,
  publishInterview,
} from '@/modules/media/interviews'
import { publicSiteForHost, samePublicOrigin } from '@/modules/public/site-scope'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'
import { privateHeaders, submissionJSON } from '@/modules/creator-studio/submission-http'
import { MediaWorkflowError } from '@/modules/media/workflow'
import { z } from 'zod'

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : value?.id

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: privateHeaders })
}

function review(row: Interview) {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    updatedAt: row.updatedAt,
    guestCount: row.guests?.length ?? 0,
    hasTranscript: Boolean(row.transcript),
    hasConsent: hasInterviewPublicationConsent(row),
  }
}
const actionInput = z.strictObject({
  action: z.enum(['publish', 'export']),
  interviewId: z.uuid(),
  updatedAt: z.iso.datetime({ offset: true }),
  confirmed: z.literal(true),
})

async function scope(request: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator'].includes(String(user.role))) return null
  const site = await publicSiteForHost(payload, request.headers.get('host'))
  if (!site || !(await checkOperatorSiteAccess(payload, user, site))) return null
  return { payload, user, site }
}

export async function GET(request: Request) {
  const context = await scope(request)
  if (!context) return json({ error: 'Site owner or administrator access is required.' }, 403)
  const { payload, user, site } = context
  if (!payload.collections.interviews) return json({ error: 'Interviews are not enabled.' }, 404)
  const page = Number(new URL(request.url).searchParams.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000)
    return json({ error: 'Invalid review page.' }, 400)
  const [siteRecord, records] = await Promise.all([
    payload.findByID({ collection: 'sites', id: site, depth: 0, user, overrideAccess: false }),
    payload.find({
      collection: 'interviews',
      where: { and: [{ site: { equals: site } }, { space: { exists: false } }] },
      page,
      limit: 25,
      sort: '-updatedAt',
      depth: 0,
      user,
      overrideAccess: false,
    }),
  ])
  return json({
    site: siteRecord.name,
    interviews: records.docs.map(review),
    hasNextPage: records.hasNextPage && page < 1_000,
  })
}

export async function POST(request: Request) {
  const context = await scope(request)
  if (!context) return json({ error: 'Site owner or administrator access is required.' }, 403)
  const { payload, user, site } = context
  if (!(await samePublicOrigin(payload, request, true)))
    return json({ error: 'Open Interview Review on the site to confirm this action.' }, 403)
  if (!payload.collections.interviews) return json({ error: 'Interviews are not enabled.' }, 404)
  let data: Record<string, unknown>
  try {
    data = await submissionJSON(request)
  } catch (error) {
    return error instanceof MediaWorkflowError
      ? json({ error: error.message }, error.status)
      : json({ error: 'Invalid review action.' }, 400)
  }
  const parsed = actionInput.safeParse(data)
  if (!parsed.success) return json({ error: 'Select an interview and confirm the action.' }, 400)
  const { action, interviewId, updatedAt } = parsed.data
  const row = await payload.findByID({
    collection: 'interviews',
    id: interviewId,
    depth: 0,
    user,
    overrideAccess: false,
    disableErrors: true,
  })
  if (!row || idOf(row.site) !== site || row.space)
    return json({ error: 'Interview unavailable.' }, 404)
  if (row.updatedAt !== updatedAt)
    return json({ error: 'The interview changed. Refresh the review before trying again.' }, 409)
  if (!hasInterviewPublicationConsent(row))
    return json({ error: 'Record publication and export consent for every guest first.' }, 409)
  if (row.transcript) {
    const mediaId = idOf(row.media)
    const [media, transcript] = await Promise.all([
      mediaId
        ? payload.findByID({
            collection: 'media-assets',
            id: mediaId,
            depth: 0,
            user,
            overrideAccess: false,
            disableErrors: true,
          })
        : null,
      payload.findByID({
        collection: 'transcript-revisions',
        id: idOf(row.transcript) ?? '',
        depth: 0,
        user,
        overrideAccess: false,
        disableErrors: true,
      }),
    ])
    if (
      !media ||
      idOf(media.site) !== site ||
      media.space ||
      !transcript ||
      idOf(transcript.media) !== mediaId ||
      transcript.reviewState === 'draft'
    )
      return json(
        { error: 'Link a reviewed transcript from the interview’s own site recording.' },
        409,
      )
  }
  const options = {
    interviewId,
    actorId: String(user.id),
    operatorReview: { siteId: site, updatedAt },
  }
  if (action === 'publish') {
    if (row.status !== 'draft') return json({ error: 'Only a draft can be published here.' }, 409)
    try {
      await publishInterview(payload, options)
    } catch {
      return json(
        { error: 'Interview was not published. Recheck the draft and guest attribution.' },
        409,
      )
    }
    return json({ published: true })
  }
  if (row.status !== 'published')
    return json({ error: 'Publish the approved interview before exporting it.' }, 409)
  try {
    const { artifact } = await exportInterview(payload, options)
    return Response.json(artifact, {
      headers: {
        ...privateHeaders,
        'content-disposition': 'attachment; filename="interview-export.json"',
        'x-content-type-options': 'nosniff',
      },
    })
  } catch {
    return json(
      { error: 'Interview export could not be created. Refresh and review the interview.' },
      409,
    )
  }
}
