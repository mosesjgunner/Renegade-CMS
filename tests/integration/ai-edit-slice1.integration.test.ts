/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * AI-EDIT slice 1 — real-Payload acceptance on a migrations-built
 * database. The provider is a fake Ollama server on loopback,
 * registered only in this process (the SOI-08/RC321 pattern).
 *
 * Proves: draft → hash-bound approve → apply (draft target only,
 * never published) → undo; no-provider honesty; spend ledger
 * reserve/settle per call; email-in allowlist + magic-link
 * confirmation before anything drafts.
 */
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { credentialCipher } from '../../src/modules/ai/connections'
import { importMarkdownToRichText } from '../../src/modules/editorial/markdown'
import {
  approveAiEdit,
  confirmAiEditEmail,
  draftAiEdit,
  intakeAiEditEmail,
  undoAiEdit,
} from '../../src/modules/ai-edit/service'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

let payload: Payload
let server: Server
let site: any
let owner: any
let article: any
let connectionId = ''
const previousKey = process.env.AI_CREDENTIAL_KEY_BASE64URL
const suffix = randomUUID().slice(0, 8)
const ownerEmail = `aiedit-owner-${suffix}@example.test`

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  process.env.AI_CREDENTIAL_KEY_BASE64URL = Buffer.alloc(32, 9).toString('base64url')
  server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url !== '/api/generate') {
      response.writeHead(404)
      return response.end('{}')
    }
    let raw = ''
    for await (const chunk of request) raw += chunk
    const input = JSON.parse(raw) as { prompt: string; format?: string }
    let output = 'Ready.'
    if (input.format === 'json') {
      output = JSON.stringify({
        kind: 'update-content',
        title: 'Updated by AI edit',
        summary: 'Open 9–7 every day.',
      })
    }
    response.end(JSON.stringify({ response: output, prompt_eval_count: 30, eval_count: 10 }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  payload = await getPayload({ config })
  site = await payload.create({
    collection: 'sites',
    data: {
      name: 'AI Edit site',
      slug: `aiedit-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  })
  const member = await payload.create({
    collection: 'members',
    data: { displayName: 'AI Edit Owner', email: ownerEmail, status: 'active' },
    overrideAccess: true,
  } as never)
  owner = await payload.create({
    collection: 'users',
    data: { email: ownerEmail, role: 'owner', member: (member as any).id },
    context: { skipEnrollmentToken: true, seeding: true },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'member-site-roles',
    data: { member: (member as any).id, site: site.id, role: 'contributor' },
    overrideAccess: true,
  } as never)
  const publication = (
    await payload.find({
      collection: 'publications',
      where: { site: { equals: site.id } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
  ).docs[0] as any
  article = await payload.create({
    collection: 'content',
    data: {
      site: site.id,
      publication: publication.id,
      contentType: 'article',
      title: 'Original title',
      slug: `aiedit-article-${suffix}`,
      status: 'draft',
      visibility: 'public',
      summary: 'Original summary.',
      body: importMarkdownToRichText('Original passage.').document.document,
    },
    overrideAccess: true,
  } as never)
  const connection = (await payload.create({
    collection: 'ai-connections' as never,
    data: {
      site: site.id,
      label: `AI Edit fixture ${suffix}`,
      providerKey: 'ai.ollama',
      endpoint: `http://127.0.0.1:${port}`,
      model: 'fixture',
      models: ['fixture'],
      capabilities: ['ai.text.rewrite', 'ai.text.structured'],
      allowedTasks: ['ai-edit.content'],
      status: 'active',
      perTaskUsd: 1,
      monthlyUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 500,
      inputUsdPer1k: 0,
      outputUsdPer1k: 0,
      createdBy: owner.id,
    } as never,
    overrideAccess: true,
  })) as any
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

describe('AI-EDIT slice 1 (service level)', () => {
  it('drafts, hash-bound approves, applies to the draft only, and undoes', async () => {
    const draft: any = await draftAiEdit(payload, {
      siteId: site.id,
      prompt: 'Change my hours to 9–7 and update the title',
      targetId: article.id,
      connectionId,
      requestedById: owner.id,
    })
    expect(draft.status).toBe('draft')
    expect(draft.draftHash).toMatch(/^[a-f0-9]{64}$/)
    expect(draft.proposal.title).toBe('Updated by AI edit')

    // Spend ledger: exactly one settled row for this call.
    const ledger: any = await payload.find({
      collection: 'ai-edit-spend' as never,
      where: { intentKey: { equals: `ai-edit:${draft.id}` } },
      depth: 0,
      overrideAccess: true,
    })
    expect(ledger.docs).toHaveLength(1)
    expect(ledger.docs[0].status).toBe('settled')

    // A wrong hash cannot approve the draft.
    await expect(
      approveAiEdit(payload, {
        requestId: draft.id,
        siteId: site.id,
        draftHash: 'f'.repeat(64),
        decidedById: owner.id,
        user: owner,
      }),
    ).rejects.toThrow(/does not match/)

    const applied: any = await approveAiEdit(payload, {
      requestId: draft.id,
      siteId: site.id,
      draftHash: draft.draftHash,
      decidedById: owner.id,
      user: owner,
    })
    expect(applied.status).toBe('applied')
    const after: any = await payload.findByID({
      collection: 'content',
      id: article.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(after.title).toBe('Updated by AI edit')
    expect(after.summary).toBe('Open 9–7 every day.')
    expect(after.status).toBe('draft') // never auto-published

    const undone: any = await undoAiEdit(payload, {
      requestId: draft.id,
      siteId: site.id,
      undoneById: owner.id,
      user: owner,
    })
    expect(undone.status).toBe('undone')
    const restored: any = await payload.findByID({
      collection: 'content',
      id: article.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(restored.title).toBe('Original title')
    expect(restored.summary).toBe('Original summary.')
  })

  it('records an honest no-provider state when no connection is usable', async () => {
    const otherSite = await payload.create({
      collection: 'sites',
      data: {
        name: 'AI Edit bare site',
        slug: `aiedit-bare-${suffix}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    })
    const draft: any = await draftAiEdit(payload, {
      siteId: (otherSite as any).id,
      prompt: 'Change my hours',
      requestedById: owner.id,
    })
    expect(draft.status).toBe('no-provider')
    expect(draft.proposal ?? null).toBeNull()
  })

  it('email-in: allowlist first, magic-link confirmation before drafting', async () => {
    await expect(
      intakeAiEditEmail(payload, {
        siteId: site.id,
        fromEmail: `stranger-${suffix}@example.test`,
        prompt: 'Change hours',
        targetId: article.id,
      }),
    ).rejects.toThrow(/not an owner/)
    const { request, confirmationToken } = await intakeAiEditEmail(payload, {
      siteId: site.id,
      fromEmail: ownerEmail,
      prompt: 'Change my hours to 9–7',
      targetId: article.id,
    })
    expect((request as any).status).toBe('awaiting-email-confirmation')
    expect((request as any).proposal ?? null).toBeNull()
    await expect(
      confirmAiEditEmail(payload, { requestId: (request as any).id, token: 'wrong' }),
    ).rejects.toThrow(/invalid or has expired/)
    const confirmed: any = await confirmAiEditEmail(payload, {
      requestId: (request as any).id,
      token: confirmationToken,
    })
    expect(confirmed.status).toBe('draft')
    expect(confirmed.confirmationTokenHash ?? null).toBeNull()
    // One use only.
    await expect(
      confirmAiEditEmail(payload, { requestId: (request as any).id, token: confirmationToken }),
    ).rejects.toThrow(/not waiting/)
  })
})
