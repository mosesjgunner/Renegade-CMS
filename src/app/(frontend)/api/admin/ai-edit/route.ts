import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { draftAiEdit, listAiEditHistory } from '@/modules/ai-edit/service'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'

export const runtime = 'nodejs'
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

async function authed(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!auth.user || !['owner', 'administrator', 'staff'].includes(String(auth.user.role)))
    return { error: fail('Editor access required.', 403) }
  return { payload, user: auth.user }
}

/** Phone-primary prompt surface (default 6): one prompt, one target, draft out. */
export async function POST(request: Request) {
  const { payload, user, error } = await authed(request)
  if (error) return error
  try {
    const body = (await request.json()) as {
      siteId?: string
      prompt?: string
      targetId?: string
      connectionId?: string
    }
    if (!body.siteId || !body.prompt) return fail('Choose a site and say the change.')
    if (!(await checkOperatorSiteAccess(payload, user, body.siteId)))
      return fail('Staff site access required.', 403)
    const draft = await draftAiEdit(payload, {
      siteId: body.siteId,
      prompt: body.prompt,
      targetId: body.targetId ?? null,
      connectionId: body.connectionId ?? null,
      requestedById: String(user.id),
      source: 'admin',
      signal: request.signal,
    })
    return NextResponse.json({ request: draft })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'The edit could not be drafted.')
  }
}

export async function GET(request: Request) {
  const { payload, user, error } = await authed(request)
  if (error) return error
  const siteId = new URL(request.url).searchParams.get('siteId')
  if (!siteId) return fail('Choose a site.')
  if (!(await checkOperatorSiteAccess(payload, user, siteId)))
    return fail('Staff site access required.', 403)
  return NextResponse.json({ history: await listAiEditHistory(payload, siteId) })
}
