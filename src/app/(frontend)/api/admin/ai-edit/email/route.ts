import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { intakeAiEditEmail } from '@/modules/ai-edit/service'

export const runtime = 'nodejs'
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

/**
 * Email-in intake (default 3) — a gated mirror, never a trust root.
 * The mail pipeline posts an inbound owner email here. Intake only
 * records `awaiting-email-confirmation` for an allowlisted owner
 * address; the confirmation token is returned to the pipeline so
 * it can deliver the magic link to that same address. Nothing
 * drafts until the link is clicked (see ./confirm). Non-allowlisted
 * senders are refused before any record exists.
 */
export async function POST(request: Request) {
  const payload = await getPayload({ config })
  try {
    const body = (await request.json()) as {
      siteId?: string
      fromEmail?: string
      prompt?: string
      targetId?: string
    }
    if (!body.siteId || !body.fromEmail || !body.prompt)
      return fail('Site, sender and message are required.')
    const { request: record, confirmationToken } = await intakeAiEditEmail(payload, {
      siteId: body.siteId,
      fromEmail: body.fromEmail,
      prompt: body.prompt,
      targetId: body.targetId ?? null,
    })
    return NextResponse.json(
      {
        request: { id: record.id, status: record.status },
        // Delivered by the mail pipeline as the magic link to the
        // allowlisted owner address; never shown on any surface.
        confirmationToken,
        confirmPath: `/api/admin/ai-edit/email/confirm`,
      },
      { status: 202 },
    )
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Email request refused.', 403)
  }
}
