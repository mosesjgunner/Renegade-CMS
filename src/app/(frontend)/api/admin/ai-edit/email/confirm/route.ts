import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { confirmAiEditEmail, draftAiEdit } from '@/modules/ai-edit/service'
import { relationId } from '@/modules/ai/connections'

export const runtime = 'nodejs'
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

/**
 * Magic-link confirmation for email-in (default 3). Clicking the
 * link consumes the one-time token; only then may the request
 * draft — and drafting still lands as a draft the owner must
 * approve in the admin surface. Confirmation alone never applies
 * anything.
 */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  try {
    const body = (await request.json()) as { requestId?: string; token?: string }
    if (!body.requestId || !body.token) return fail('Request and token are required.')
    const confirmed = await confirmAiEditEmail(payload, {
      requestId: body.requestId,
      token: body.token,
    })
    const drafted = await draftAiEdit(payload, {
      siteId: relationId(confirmed.site),
      prompt: String(confirmed.prompt),
      targetId: (confirmed.targetId as string | null) ?? null,
      requestedById: relationId(confirmed.requestedBy) || null,
      source: 'email',
      requestId: confirmed.id,
      signal: request.signal,
    })
    return NextResponse.json({ request: drafted })
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Confirmation failed.', 403)
  }
}
