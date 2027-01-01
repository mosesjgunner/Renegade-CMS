import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { approveAiEdit, declineAiEdit, undoAiEdit } from '@/modules/ai-edit/service'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'

export const runtime = 'nodejs'
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

/**
 * Approve / decline / undo. Approve must present the draftHash of
 * the exact draft shown (hash-bound, default 2); the service
 * refuses any mismatch or stale target.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
    return fail('Editor access required.', 403)
  const { id } = await params
  try {
    const body = (await request.json()) as {
      siteId?: string
      decision?: string
      draftHash?: string
    }
    if (!body.siteId || !['approve', 'decline', 'undo'].includes(String(body.decision)))
      return fail('Site and decision are required.')
    if (!(await checkOperatorSiteAccess(payload, auth.user, body.siteId)))
      return fail('Staff site access required.', 403)
    const actor = String(auth.user.id)
    const result =
      body.decision === 'approve'
        ? await approveAiEdit(payload, {
            requestId: id,
            siteId: body.siteId,
            draftHash: String(body.draftHash ?? ''),
            decidedById: actor,
            user: auth.user,
          })
        : body.decision === 'decline'
          ? await declineAiEdit(payload, { requestId: id, siteId: body.siteId, decidedById: actor })
          : await undoAiEdit(payload, {
              requestId: id,
              siteId: body.siteId,
              undoneById: actor,
              user: auth.user,
            })
    return NextResponse.json({ request: result })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'The decision could not be saved.', 409)
  }
}
