import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import {
  approveMigrationInvitations,
  migrationLedger as ledger,
  MigrationInputError,
  prepareMigrationInvitations,
  recordMigrationInvitationOptOut,
  revokeMigrationInvitation,
  sendMigrationInvitations,
  summarizeMigrationInvitations,
} from '@/modules/portability/migration'
import { canUseMigrationCenter, isMigrationStaff } from '@/modules/portability/migration/access'

/**
 * CSI-05H — invitation sending surface for a migration project.
 * GET returns the counts-only summary (every recorded recipient is
 * accounted for, blocked included). POST performs one explicit
 * operator action per call: `prepare` (build the durable records),
 * `approve` (the separate invitation send approval), `send`
 * (re-check suppression/consent at send time, then dispatch through
 * the email outbox), `revoke` one invitation, or `opt-out` (record a
 * canonical suppression). There is no implicit send: prepare and
 * approve never enqueue mail.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const { projectId } = await params
  const project = await ledger.getProject(payload, projectId)
  if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 })
  if (!(await canUseMigrationCenter(payload, auth.user, project.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  const summary = await summarizeMigrationInvitations(payload, {
    siteId: project.siteId,
    projectId,
  })
  return NextResponse.json({ summary })
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!isMigrationStaff(auth.user))
    return NextResponse.json({ error: 'Migration Center requires staff access.' }, { status: 403 })
  const { projectId } = await params
  const project = await ledger.getProject(payload, projectId)
  if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 })
  if (!(await canUseMigrationCenter(payload, auth.user, project.siteId)))
    return NextResponse.json(
      { error: 'You do not hold migration authority for this site.' },
      { status: 403 },
    )
  const body = (await request.json().catch(() => null)) as {
    action?: string
    invitationId?: string
    email?: string
  } | null
  if (!body?.action) return NextResponse.json({ error: 'action is required.' }, { status: 400 })
  try {
    if (body.action === 'prepare') {
      const result = await prepareMigrationInvitations(payload, {
        siteId: project.siteId,
        projectId,
      })
      return NextResponse.json({ result })
    }
    if (body.action === 'approve') {
      const result = await approveMigrationInvitations(payload, {
        siteId: project.siteId,
        projectId,
        actorId: String(auth.user?.id ?? ''),
      })
      return NextResponse.json({ result })
    }
    if (body.action === 'send') {
      const result = await sendMigrationInvitations(payload, {
        siteId: project.siteId,
        projectId,
        origin: process.env.APP_URL ?? 'http://localhost:3000',
      })
      return NextResponse.json({ result })
    }
    if (body.action === 'revoke') {
      if (!body.invitationId)
        return NextResponse.json({ error: 'invitationId is required.' }, { status: 400 })
      const result = await revokeMigrationInvitation(payload, {
        siteId: project.siteId,
        invitationId: body.invitationId,
      })
      return NextResponse.json({ result })
    }
    if (body.action === 'opt-out') {
      if (!body.email) return NextResponse.json({ error: 'email is required.' }, { status: 400 })
      const result = await recordMigrationInvitationOptOut(payload, {
        siteId: project.siteId,
        email: body.email,
      })
      return NextResponse.json({ result })
    }
    return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 })
  } catch (error) {
    if (error instanceof MigrationInputError)
      return NextResponse.json({ error: error.message }, { status: 400 })
    throw error
  }
}
