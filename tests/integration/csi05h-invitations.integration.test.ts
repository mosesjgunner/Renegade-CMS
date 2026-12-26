/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * CSI-05H — migration invitation sending, acceptance core.
 *
 * Drives the real service against a real Payload/PostgreSQL instance
 * on a migrations-built database, with a harness email adapter (no
 * live sends — live deliverability is unproven in this repo and is
 * NOT claimed here):
 *
 *   1. Prepare records EVERY imported invitation candidate durably:
 *      subscribed-with-evidence candidates are eligible; unknown
 *      consent and suppressed addresses are recorded `blocked` with
 *      reasons and counted — never silently dropped.
 *   2. Invitation send approval is separate: prepare sends nothing,
 *      and only `candidate` rows can be approved.
 *   3. Suppression/opt-out is re-checked at send time: an opt-out
 *      recorded after approval still blocks the send, and the row is
 *      marked `suppressed` with the tally shown.
 *   4. A send enqueues the durable email-intent with the
 *      `migration-invitation` purpose (operational class) and stores
 *      only the SHA-256 hash of the single-use claim token.
 *   5. Revoking an approved invitation stops it from sending.
 */
import { createHash, randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { audienceDigest } from '../../src/modules/audience/contracts'
import type { EmailDeliveryAdapter, EmailDeliveryRequest } from '../../src/modules/email/delivery'
import * as ledger from '../../src/modules/portability/migration/store'
import {
  approveMigrationInvitations,
  prepareMigrationInvitations,
  recordMigrationInvitationOptOut,
  revokeMigrationInvitation,
  sendMigrationInvitations,
  summarizeMigrationInvitations,
} from '../../src/modules/portability/migration/invitations'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let siteId = ''
let userId = ''
let projectId = ''
let sourceInstance = ''

const email = (name: string) => `${name}-${nonce}@example.test`

function fixtureAdapter() {
  const sends: EmailDeliveryRequest[] = []
  const adapter: EmailDeliveryAdapter = {
    id: 'csi05h-harness',
    capabilities: ['transactional', 'operational'],
    contract: {
      version: 1,
      connectionVerification: true,
      senderReadiness: true,
      batchSend: false,
      singleSend: true,
      providerIdempotency: true,
      webhookEvents: false,
      reconciliation: true,
      rateLimits: { known: false },
    },
    async send(request) {
      sends.push(request)
      return {
        ok: true,
        provider: 'csi05h-harness',
        providerMessageId: `harness-${sends.length}`,
      } as never
    },
    async health() {
      return { provider: 'csi05h-harness', status: 'healthy' } as never
    },
    async verifyConnection() {
      return { provider: 'csi05h-harness', status: 'healthy' } as never
    },
    async senderReadiness() {
      return {
        provider: 'csi05h-harness',
        status: 'ready',
        domainAuthentication: 'not-observed',
      } as never
    },
    async reconcile() {
      return null
    },
  }
  return { adapter, sends }
}

async function addCandidate(name: string, consentState: string, consentEvidence: string) {
  const address = email(name)
  const created = await payload.create({
    collection: 'contacts',
    data: {
      site: siteId,
      email: address,
      emailHash: audienceDigest(address),
      displayName: name,
      status: 'lead',
      retentionMode: 'permanent',
      retentionHold: 'none',
      profile: {
        migration: {
          sourceSystem: 'generic-export',
          sourceInstance,
          externalId: `row-${name}`,
          invitationCandidate: true,
          consentState,
          consentEvidence,
        },
      },
    } as never,
    overrideAccess: true,
  })
  return { id: String(created.id), email: address }
}

async function invitationFor(address: string) {
  const found = await payload.find({
    collection: 'migration-invitations',
    where: {
      and: [
        { site: { equals: siteId } },
        { migrationProjectId: { equals: projectId } },
        { emailHash: { equals: audienceDigest(address) } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs[0] as any
}

beforeAll(async () => {
  payload = await getPayload({ config })
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: `CSI-05H ${nonce}`,
      slug: `csi05h-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)
  const member = await payload.create({
    collection: 'members',
    data: {
      email: email('operator'),
      displayName: 'Migration operator',
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  const user = await payload.create({
    collection: 'users',
    data: {
      email: email('operator'),
      role: 'administrator',
      member: member.id,
    } as never,
    overrideAccess: true,
  })
  userId = String(user.id)
  sourceInstance = `legacy-${nonce}`
  const project = await ledger.createProject(payload, {
    siteId,
    sourceSystem: 'generic-export',
    sourceInstance,
    purpose: 'CSI-05H acceptance',
    authorizationNote: 'Synthetic fixtures, no real member data.',
    createdById: userId,
  })
  projectId = project.id
})

afterAll(async () => {
  await payload.destroy?.()
})

describe('CSI-05H migration invitations', () => {
  it('prepare records every candidate with honest tallies; approval is a separate step', async () => {
    await addCandidate('alice', 'subscribed', 'source-export')
    await addCandidate('bob', 'unknown', 'none')
    await addCandidate('dave', 'subscribed', 'source-export')
    const carol = await addCandidate('carol', 'subscribed', 'source-export')
    // Carol is on the canonical suppression ledger before prepare.
    await payload.create({
      collection: 'suppressions',
      data: {
        site: siteId,
        emailHash: audienceDigest(carol.email),
        reason: 'unsubscribe',
        occurredAt: new Date().toISOString(),
        global: false,
        scope: 'site',
        source: 'fixture',
      } as never,
      overrideAccess: true,
    })

    const prepared = await prepareMigrationInvitations(payload, { siteId, projectId })
    expect(prepared.candidates).toBe(4)
    expect(prepared.eligible).toBe(2)
    expect(prepared.blocked).toBe(2)
    expect(prepared.blockedByReason).toEqual({ 'consent-unknown': 1, suppressed: 1 })

    const summary = await summarizeMigrationInvitations(payload, { siteId, projectId })
    expect(summary.total).toBe(4)
    expect(summary.byStatus).toEqual({ candidate: 2, blocked: 2 })

    // Prepare sent nothing: no email intents exist for this project.
    const intents = await payload.count({
      collection: 'email-intents',
      where: { idempotencyKey: { like: 'migration-invitation:' } },
      overrideAccess: true,
    })
    expect(intents.totalDocs).toBe(0)

    const approval = await approveMigrationInvitations(payload, {
      siteId,
      projectId,
      actorId: userId,
    })
    expect(approval.approved).toBe(2)
    expect(approval.skippedNotCandidate).toBe(2)
    expect((await invitationFor(email('alice'))).status).toBe('approved')
    expect((await invitationFor(email('bob'))).status).toBe('blocked')
  })

  it('an opt-out recorded after approval blocks the send at re-check time', async () => {
    const optOut = await recordMigrationInvitationOptOut(payload, {
      siteId,
      email: email('dave'),
    })
    expect(optOut.suppressedInvitations).toBe(1)
    expect((await invitationFor(email('dave'))).status).toBe('suppressed')

    const { adapter, sends } = fixtureAdapter()
    const sent = await sendMigrationInvitations(payload, {
      siteId,
      projectId,
      origin: 'https://example.test',
      adapterOverride: adapter,
    })
    expect(sent.considered).toBe(1)
    expect(sent.sent).toBe(1)
    expect(sent.suppressedAtSend).toBe(0)
    expect(sends).toHaveLength(1)
    expect(sends[0].to).toBe(email('alice'))
    expect(sends[0].headers?.['X-Renegade-Purpose']).toBe('migration-invitation')

    const alice = await invitationFor(email('alice'))
    expect(alice.status).toBe('sent')
    expect(alice.sentAt).toBeTruthy()
    // Only the token hash is stored; the token itself rode in the
    // (encrypted) intent payload and the harness request body.
    const token = /token=([A-Za-z0-9_-]+)/.exec(sends[0].text)?.[1]
    expect(token).toBeTruthy()
    expect(alice.tokenHash).toBe(createHash('sha256').update(token!).digest('hex'))
    expect(alice.tokenHash).not.toContain(token!)

    const intent = await payload.findByID({
      collection: 'email-intents',
      id: String(alice.emailIntent.id ?? alice.emailIntent),
      depth: 0,
      overrideAccess: true,
    })
    expect((intent as any).purpose).toBe('migration-invitation')
    expect((intent as any).trafficClass).toBe('operational')
    expect((intent as any).submission).toBe('accepted')
  })

  it('a suppression landing between approval and send is caught by the send-time re-check', async () => {
    const eve = await addCandidate('eve', 'subscribed', 'source-export')
    await prepareMigrationInvitations(payload, { siteId, projectId })
    expect((await invitationFor(eve.email)).status).toBe('candidate')
    await approveMigrationInvitations(payload, { siteId, projectId, actorId: userId })
    expect((await invitationFor(eve.email)).status).toBe('approved')
    // Suppression arrives AFTER approval, directly on the ledger.
    await payload.create({
      collection: 'suppressions',
      data: {
        site: siteId,
        emailHash: audienceDigest(eve.email),
        reason: 'complaint',
        occurredAt: new Date().toISOString(),
        global: false,
        scope: 'site',
        source: 'fixture',
      } as never,
      overrideAccess: true,
    })
    const { adapter, sends } = fixtureAdapter()
    const sent = await sendMigrationInvitations(payload, {
      siteId,
      projectId,
      origin: 'https://example.test',
      adapterOverride: adapter,
    })
    expect(sent.considered).toBe(1)
    expect(sent.sent).toBe(0)
    expect(sent.suppressedAtSend).toBe(1)
    expect(sent.suppressedByReason).toEqual({ suppressed: 1 })
    expect(sends).toHaveLength(0)
    const row = await invitationFor(eve.email)
    expect(row.status).toBe('suppressed')
    expect(row.blockReason).toBe('suppressed')
  })

  it('revoking an approved invitation stops it from sending', async () => {
    const frank = await addCandidate('frank', 'subscribed', 'source-export')
    await prepareMigrationInvitations(payload, { siteId, projectId })
    await approveMigrationInvitations(payload, { siteId, projectId, actorId: userId })
    const row = await invitationFor(frank.email)
    expect(row.status).toBe('approved')
    const revoked = await revokeMigrationInvitation(payload, {
      siteId,
      invitationId: String(row.id),
    })
    expect(revoked).toEqual({ revoked: true, status: 'revoked' })
    const { adapter, sends } = fixtureAdapter()
    const sent = await sendMigrationInvitations(payload, {
      siteId,
      projectId,
      origin: 'https://example.test',
      adapterOverride: adapter,
    })
    expect(sent.considered).toBe(0)
    expect(sends).toHaveLength(0)
  })
})
