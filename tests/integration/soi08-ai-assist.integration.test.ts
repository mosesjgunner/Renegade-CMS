/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SOI-08 — AI assistance for the operations inbox: real-Payload
 * acceptance on a migrations-built PostgreSQL database (gate
 * A27; scope adopted 2026-12-23).
 *
 * Proves, entirely in harness (the provider is a fake Ollama
 * server on loopback, registered only in this process):
 *   - with no provider configured, drafts and triage come from
 *     the deterministic local path (saved-reply overlap / rules)
 *     and are marked source `local`;
 *   - with an owner-configured connection, drafts and triage
 *     come through the gateway (source `ai`), and spend reserves
 *     and settles on the ai-connections budget lease — the
 *     social-api-spend ledger is never touched;
 *   - a private (direct) conversation NEVER reaches the provider
 *     by default: the fake server sees no request and the
 *     suggestion is local (Q6). Only after the owner explicitly
 *     opts in (inbox settings aiAssist.privateContentExternal)
 *     does the DM body reach the provider;
 *   - decisions are human-only and side-effect-free: accepting a
 *     draft creates no action intent and mutates no conversation
 *     state (there is no send path), dismissing flips the status,
 *     and a decided suggestion cannot be decided again;
 *   - every request and decision lands in the inbox audit.
 */
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { credentialCipher } from '../../src/modules/ai/connections'
import { projectNormalizedItem } from '../../src/modules/social/inbound'
import {
  createSavedReply,
  updateInboxSettings,
  type InboxScope,
} from '../../src/modules/social/inbox'
import {
  decideInboxAiSuggestion,
  listConversationAiSuggestions,
  requestInboxAiSuggestion,
} from '../../src/modules/social/inbox-ai'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const nonce = randomUUID().slice(0, 8)
let payload: Payload
let server: Server
let siteId = ''
let actorId = ''
let account: any
let connectionId = ''
let publicConversationId = ''
let directConversationId = ''
const generatePrompts: string[] = []
const previousKey = process.env.AI_CREDENTIAL_KEY_BASE64URL

const scope = (): InboxScope => ({
  actorId,
  isGlobalOwner: false,
  authorizedSiteIds: [siteId],
})

const DM_SECRET = 'SECRET-DM-BODY-SOI08'
const AI_DRAFT = 'AI DRAFT: thanks for flagging this — we are checking the charge today.'
const AI_TRIAGE = {
  priority: 'high',
  tags: ['billing'],
  sentiment: 'negative',
  reason: 'The sender reports a failed payment and asks for a refund.',
}

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  process.env.AI_CREDENTIAL_KEY_BASE64URL = Buffer.alloc(32, 7).toString('base64url')
  server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url !== '/api/generate') {
      response.writeHead(404)
      response.end('{}')
      return
    }
    let raw = ''
    for await (const chunk of request) raw += chunk.toString()
    const input = JSON.parse(raw) as { prompt: string; format?: string }
    generatePrompts.push(input.prompt)
    const output = input.format === 'json' ? JSON.stringify(AI_TRIAGE) : AI_DRAFT
    response.end(JSON.stringify({ response: output, prompt_eval_count: 40, eval_count: 12 }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  payload = await getPayload({ config })

  const site: any = await payload.create({
    collection: 'sites',
    data: {
      name: `SOI-08 ${nonce}`,
      slug: `soi08-${nonce}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: [],
    } as never,
    overrideAccess: true,
  })
  siteId = String(site.id)

  const user: any = await payload.create({
    collection: 'users',
    data: {
      email: `soi08-operator-${nonce}@example.test`,
      password: ['soi08', 'fixture', 'only'].join('-'),
      name: 'SOI-08 Operator',
    } as never,
    overrideAccess: true,
  })
  actorId = String(user.id)

  account = await payload.create({
    collection: 'social-accounts',
    data: {
      site: siteId,
      displayName: `SOI-08 ${nonce}`,
      network: 'mastodon',
      actorType: 'site',
      externalAccountId: `acct-${nonce}`,
      capabilityState: 'available',
      credentialHealth: 'healthy',
      capabilities: { inboundGrants: { read: true, replyPublic: true, replyPrivate: true } },
    } as never,
    overrideAccess: true,
  })

  const pub = await projectNormalizedItem(payload, {
    account,
    item: {
      remoteObjectId: `pub-${nonce}`,
      eventKind: 'create',
      channelType: 'public-comment',
      threadRemoteId: `thread-pub-${nonce}`,
      participant: { providerActorId: 'actor-jo', displayName: 'Jo Public', handle: '@jo' },
      body: 'This is urgent — my invoice payment failed and I need a refund',
      visibility: 'public',
      remoteAt: '2026-12-23T09:00:00.000Z',
    },
  })
  publicConversationId = pub.conversationId

  const dm = await projectNormalizedItem(payload, {
    account,
    item: {
      remoteObjectId: `dm-${nonce}`,
      eventKind: 'create',
      channelType: 'direct',
      threadRemoteId: `thread-dm-${nonce}`,
      participant: { providerActorId: 'actor-jo', displayName: 'Jo Public', handle: '@jo' },
      body: `${DM_SECRET} please help with my invoice`,
      visibility: 'private',
      remoteAt: '2026-12-23T09:05:00.000Z',
    },
  })
  directConversationId = dm.conversationId

  await createSavedReply(payload, scope(), {
    siteId,
    kind: 'reply',
    title: 'Billing help',
    body: 'Sorry about the billing trouble — we can check the invoice and the payment charge for you.',
  })

  const connection: any = await payload.create({
    collection: 'ai-connections' as never,
    data: {
      site: siteId,
      label: `SOI-08 fixture ${nonce}`,
      providerKey: 'ai.ollama',
      endpoint: `http://127.0.0.1:${port}`,
      model: 'fixture',
      models: ['fixture'],
      capabilities: ['ai.text.rewrite', 'ai.text.structured'],
      allowedTasks: ['inbox.reply-draft', 'inbox.triage'],
      status: 'active',
      perTaskUsd: 1,
      monthlyUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 500,
      inputUsdPer1k: 0.01,
      outputUsdPer1k: 0.02,
      createdBy: actorId,
    } as never,
    overrideAccess: true,
  })
  connectionId = String(connection.id)
  await payload.create({
    collection: 'ai-credentials' as never,
    data: {
      connection: connectionId,
      envelope: credentialCipher().encrypt({ apiKey: 'fixture-key' }),
    } as never,
    overrideAccess: true,
  })
})

afterAll(async () => {
  server?.close()
  await payload?.db.destroy?.()
  if (previousKey === undefined) delete process.env.AI_CREDENTIAL_KEY_BASE64URL
  else process.env.AI_CREDENTIAL_KEY_BASE64URL = previousKey
})

describe('SOI-08 — gateway path with an owner-configured provider', () => {
  it('drafts through the gateway and settles spend on the AI budget lease', async () => {
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: publicConversationId,
      kind: 'reply-draft',
    })
    expect(suggestion.source).toBe('ai')
    expect(suggestion.status).toBe('pending')
    expect(suggestion.body).toBe(AI_DRAFT)
    expect(suggestion.providerKey).toBe('ai.ollama')
    expect(suggestion.auditId).toMatch(/^ai:/)
    expect(generatePrompts.some((prompt) => prompt.includes('invoice payment failed'))).toBe(true)

    const connection: any = await payload.findByID({
      collection: 'ai-connections' as never,
      id: connectionId,
      depth: 0,
      overrideAccess: true,
    })
    // Settled at actuals: (40 input + 12 output tokens) at the
    // fixture prices, lease released.
    expect(Number(connection.spentMonthUsd)).toBeCloseTo(0.00064, 8)
    expect(connection.leaseId).toBeFalsy()

    // The network spend ledger is a different ledger and stays empty.
    const spend = await payload.find({
      collection: 'social-api-spend',
      where: { site: { equals: siteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(spend.totalDocs).toBe(0)
  })

  it('triages through the gateway with bounded, validated output', async () => {
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: publicConversationId,
      kind: 'triage',
    })
    expect(suggestion.source).toBe('ai')
    expect(suggestion.suggestion).toEqual(AI_TRIAGE)
  })
})

describe('SOI-08 — private conversations stay local by default (Q6)', () => {
  it('never sends a DM to the provider without the owner opt-in', async () => {
    const before = generatePrompts.length
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: directConversationId,
      kind: 'reply-draft',
    })
    expect(suggestion.source).toBe('local')
    expect(generatePrompts.length).toBe(before)
    expect(generatePrompts.some((prompt) => prompt.includes(DM_SECRET))).toBe(false)
  })

  it('uses the gateway for a DM only after the owner explicitly opts in', async () => {
    await updateInboxSettings(payload, scope(), {
      siteId,
      aiAssist: { privateContentExternal: true },
    })
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: directConversationId,
      kind: 'reply-draft',
    })
    expect(suggestion.source).toBe('ai')
    expect(suggestion.body).toBe(AI_DRAFT)
    expect(generatePrompts.some((prompt) => prompt.includes(DM_SECRET))).toBe(true)
    // Restore the default posture for any later test in the file.
    await updateInboxSettings(payload, scope(), {
      siteId,
      aiAssist: { privateContentExternal: false },
    })
  })
})

describe('SOI-08 — deterministic local path (provider unconfigured)', () => {
  it('composes a draft from the best-overlap saved reply', async () => {
    // A second site with no AI connection at all.
    const localSite: any = await payload.create({
      collection: 'sites',
      data: {
        name: `SOI-08 local ${nonce}`,
        slug: `soi08-local-${nonce}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: [],
      } as never,
      overrideAccess: true,
    })
    const localScope: InboxScope = {
      actorId,
      isGlobalOwner: false,
      authorizedSiteIds: [String(localSite.id)],
    }
    const localAccount: any = await payload.create({
      collection: 'social-accounts',
      data: {
        site: String(localSite.id),
        displayName: `SOI-08 local ${nonce}`,
        network: 'mastodon',
        actorType: 'site',
        externalAccountId: `acct-local-${nonce}`,
        capabilityState: 'available',
        credentialHealth: 'healthy',
        capabilities: { inboundGrants: { read: true, replyPublic: true } },
      } as never,
      overrideAccess: true,
    })
    const projected = await projectNormalizedItem(payload, {
      account: localAccount,
      item: {
        remoteObjectId: `local-${nonce}`,
        eventKind: 'create',
        channelType: 'public-comment',
        threadRemoteId: `thread-local-${nonce}`,
        participant: { providerActorId: 'actor-sam', displayName: 'Sam Local' },
        body: 'My invoice payment failed and the charge looks wrong',
        visibility: 'public',
        remoteAt: '2026-12-23T10:00:00.000Z',
      },
    })
    await createSavedReply(payload, localScope, {
      siteId: String(localSite.id),
      kind: 'reply',
      title: 'Billing help',
      body: 'Sorry about the billing trouble — we can check the invoice and the payment charge for you.',
    })
    const draft = await requestInboxAiSuggestion(payload, localScope, {
      conversationId: projected.conversationId,
      kind: 'reply-draft',
    })
    expect(draft.source).toBe('local')
    expect(draft.body).toContain('billing trouble')
    expect(draft.auditId).toMatch(/^local:/)

    const triage = await requestInboxAiSuggestion(payload, localScope, {
      conversationId: projected.conversationId,
      kind: 'triage',
    })
    expect(triage.source).toBe('local')
    expect(triage.suggestion.tags).toContain('billing')
  })
})

describe('SOI-08 — human decisions are side-effect-free', () => {
  it('accepting a draft sends nothing and mutates no conversation state', async () => {
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: publicConversationId,
      kind: 'reply-draft',
    })
    const before: any = await payload.findByID({
      collection: 'social-conversations',
      id: publicConversationId,
      depth: 0,
      overrideAccess: true,
    })
    const decided = await decideInboxAiSuggestion(payload, scope(), {
      suggestionId: String(suggestion.id),
      decision: 'accepted',
    })
    expect(decided.status).toBe('accepted')
    expect(String(decided.decidedBy?.id ?? decided.decidedBy)).toBe(actorId)
    expect(decided.decidedAt).toBeTruthy()

    const after: any = await payload.findByID({
      collection: 'social-conversations',
      id: publicConversationId,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.status).toBe(before.status)
    expect(Number(after.version)).toBe(Number(before.version))

    const intents = await payload.find({
      collection: 'social-action-intents',
      where: { conversation: { equals: publicConversationId } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    expect(intents.totalDocs).toBe(0)

    await expect(
      decideInboxAiSuggestion(payload, scope(), {
        suggestionId: String(suggestion.id),
        decision: 'dismissed',
      }),
    ).rejects.toThrow(/already decided/)
  })

  it('dismissing flips the status and the thread list shows the decision', async () => {
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: publicConversationId,
      kind: 'triage',
    })
    const decided = await decideInboxAiSuggestion(payload, scope(), {
      suggestionId: String(suggestion.id),
      decision: 'dismissed',
    })
    expect(decided.status).toBe('dismissed')
    const listed = await listConversationAiSuggestions(payload, scope(), publicConversationId)
    expect(listed.map((row) => String(row.id))).toContain(String(suggestion.id))
    expect(listed.find((row) => String(row.id) === String(suggestion.id))?.status).toBe('dismissed')
  })

  it('an operator without the site in scope cannot decide', async () => {
    const suggestion = await requestInboxAiSuggestion(payload, scope(), {
      conversationId: publicConversationId,
      kind: 'triage',
    })
    await expect(
      decideInboxAiSuggestion(
        payload,
        { actorId, isGlobalOwner: false, authorizedSiteIds: [] },
        { suggestionId: String(suggestion.id), decision: 'accepted' },
      ),
    ).rejects.toThrow(/Forbidden/)
  })

  it('writes the inbox audit for requests and decisions', async () => {
    const audit = await payload.find({
      collection: 'social-inbox-audit',
      where: {
        and: [
          { site: { equals: siteId } },
          {
            action: {
              in: ['ai-draft', 'ai-triage', 'ai-suggestion-accept', 'ai-suggestion-dismiss'],
            },
          },
        ],
      },
      limit: 50,
      depth: 0,
      overrideAccess: true,
    })
    const actions = (audit.docs as any[]).map((row) => row.action)
    expect(actions).toContain('ai-draft')
    expect(actions).toContain('ai-triage')
    expect(actions).toContain('ai-suggestion-accept')
    expect(actions).toContain('ai-suggestion-dismiss')
  })
})
