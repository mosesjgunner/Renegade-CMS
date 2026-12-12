import { checkOperatorRecordAccess } from '@/modules/operations/operator-grants'
import { summarizeRevisionHistory } from '@/modules/guided/history'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

type Args = { params: Promise<{ id: string }> }
const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

/**
 * SITE-02 PX-14 — browsable revision history for a layout (CX-01
 * fold). Returns SUMMARIES only (revision, action, savedAt, block
 * count, current/published flags) — never the stored block payloads.
 * Restoring a revision still goes through the existing revision-
 * checked rollback route; this route only describes history.
 * Auth mirrors the rollback route: staff role + per-record operator
 * access, and the layout is read as the requesting user.
 */
export async function GET(request: Request, { params }: Args) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'History requires staff access.' }, { status: 403 })
  }
  const id = (await params).id
  if (!(await checkOperatorRecordAccess(payload, auth.user, 'page-layouts', id)))
    return NextResponse.json({ error: 'Layout access denied.' }, { status: 403 })
  const current = await payload
    .findByID({
      collection: 'page-layouts',
      id,
      depth: 0,
      overrideAccess: false,
      user: auth.user,
    })
    .catch(() => null)
  if (!current) {
    return NextResponse.json({ error: 'Layout not found.' }, { status: 404 })
  }
  const doc = current as unknown as {
    revision?: number
    publishedRevision?: number
    revisionHistory?: unknown
  }
  return NextResponse.json(
    {
      layoutId: id,
      currentRevision: typeof doc.revision === 'number' ? doc.revision : 1,
      publishedRevision: typeof doc.publishedRevision === 'number' ? doc.publishedRevision : null,
      entries: summarizeRevisionHistory({
        revisionHistory: doc.revisionHistory,
        currentRevision: typeof doc.revision === 'number' ? doc.revision : 1,
        publishedRevision: typeof doc.publishedRevision === 'number' ? doc.publishedRevision : null,
      }),
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
