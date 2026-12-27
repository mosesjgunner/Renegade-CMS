/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { credentialCipher } from '../../src/modules/ai/connections'
import { POST as preview } from '../../src/app/(frontend)/api/admin/ai/preview/route'
import { POST as generate } from '../../src/app/(frontend)/api/admin/ai/proposals/route'
import { PATCH as decide } from '../../src/app/(frontend)/api/admin/ai/proposals/[id]/route'

let payload: Payload
let server: Server
let owner: any
let site: any
let other: any
let headers: Headers
let connectionId: string
let endpoint: string
let calls = 0
let responseOutput: unknown
let lastPrompt = ''
const previousKey = process.env.AI_CREDENTIAL_KEY_BASE64URL
const suffix = randomUUID().slice(0, 8)
const plan = {
  version: 1,
  styleSuggestion: 'professional',
  pages: ['/', '/ai-about-' + suffix].map((path) => ({
    path,
    title: 'Fixture shop',
    sections: [
      {
        kind: 'hero',
        heading: 'Welcome to the shop',
        body: 'Owner reviews facts.',
        assetSearch: 'bicycle',
      },
    ],
  })),
}
const makeLayout = (siteId: string, path: string, blocks: unknown[] = []) =>
  payload.create({
    collection: 'page-layouts',
    data: {
      site: siteId,
      path,
      themeId: 'neutral-starter',
      layoutVersion: 1,
      surface: 'page',
      slot: 'main',
      status: 'draft',
      visibility: 'public',
      revision: 1,
      blocks,
      unknownBlocks: [],
    },
    overrideAccess: true,
  } as never) as Promise<any>
const readLayout = (id: string) =>
  payload.findByID({
    collection: 'page-layouts',
    id,
    overrideAccess: true,
    depth: 0,
  }) as Promise<any>
const json = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as any,
})
const req = (body: unknown, method = 'POST') =>
  new Request('http://localhost:3000/api/admin/ai/proposals', {
    method,
    headers,
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  process.env.AI_CREDENTIAL_KEY_BASE64URL = Buffer.alloc(32, 9).toString('base64url')
  server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url !== '/api/generate') {
      response.writeHead(404)
      response.end('{}')
      return
    }
    calls++
    let raw = ''
    for await (const chunk of request) raw += chunk
    lastPrompt = String(JSON.parse(raw).prompt)
    response.end(
      JSON.stringify({
        response: JSON.stringify(responseOutput),
        prompt_eval_count: 40,
        eval_count: 12,
      }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  payload = await getPayload({ config })
  const makeSite = (label: string) =>
    payload.create({
      collection: 'sites',
      data: {
        name: label,
        slug: label + '-' + suffix,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
  site = await makeSite('ai-design')
  other = await makeSite('ai-design-other')
  owner = await payload.create({
    collection: 'users',
    data: { email: 'design-owner-' + suffix + '@example.test', role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const session = await createPasskeySession(
    { id: String(owner.id), email: owner.email },
    loadConfig().payloadSecret,
    async (id, expires) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, owner.id, expires],
      )
    },
  )
  headers = new Headers({
    'content-type': 'application/json',
    cookie: 'renegade-passkey=' + session.token,
  })
  const connection = await payload.create({
    collection: 'ai-connections' as never,
    data: {
      site: site.id,
      label: 'Design fixture',
      providerKey: 'ai.ollama',
      endpoint,
      model: 'fixture',
      models: ['fixture'],
      capabilities: ['ai.text.structured'],
      allowedTasks: ['site.design-draft', 'site.improve-section'],
      status: 'active',
      perTaskUsd: 1,
      monthlyUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 1500,
      requestsPerMinute: 60,
      inputUsdPer1k: 0,
      outputUsdPer1k: 0,
      createdBy: owner.id,
    } as never,
    overrideAccess: true,
  })
  connectionId = String((connection as any).id)
  await payload.create({
    collection: 'ai-credentials' as never,
    data: {
      connection: connectionId,
      envelope: credentialCipher().encrypt({ apiKey: 'fixture' }),
    } as never,
    overrideAccess: true,
  })
})
afterAll(async () => {
  server?.close()
  await payload?.destroy()
  if (previousKey === undefined) delete process.env.AI_CREDENTIAL_KEY_BASE64URL
  else process.env.AI_CREDENTIAL_KEY_BASE64URL = previousKey
})

describe('SP12K real database and loopback provider fixture', () => {
  it('requires exact reviewed context and provider, compiles original pages atomically, never publishes, rejects replay and stale/colliding paths', async () => {
    const home = await makeLayout(String(site.id), '/')
    const foreign = await makeLayout(String(other.id), '/')
    const request = {
      task: 'site.design-draft',
      siteId: String(site.id),
      targetId: String(home.id),
      design: { brief: 'Build an original small bicycle shop.' },
      connectionId,
      reviewedProvider: { endpoint, model: 'fixture' },
    }
    responseOutput = plan
    const firstCalls = calls
    expect((await json(await generate(req(request)))).status).toBe(409)
    expect((await json(await preview(req({ ...request, targetId: foreign.id })))).status).toBe(400)
    const inspected = await json(await preview(req(request)))
    expect(inspected.status).toBe(200)
    expect(calls).toBe(firstCalls)
    expect(inspected.body.contextText).toContain(request.design.brief)
    const approved = { ...request, contextReviewKey: inspected.body.reviewKey }
    expect(
      (await json(await generate(req({ ...approved, design: { brief: 'changed' } })))).status,
    ).toBe(409)
    expect(
      (
        await json(
          await generate(req({ ...approved, reviewedProvider: { endpoint, model: 'changed' } })),
        )
      ).status,
    ).toBe(409)
    expect(calls).toBe(firstCalls)
    const generated = await json(await generate(req(approved)))
    expect(generated.status).toBe(200)
    expect(generated.body.proposal.status).toBe('ready')
    expect(lastPrompt).toContain(request.design.brief)
    expect(calls).toBe(firstCalls + 1)
    const replay = await json(await generate(req(approved)))
    expect(replay.body.proposal.id).toBe(generated.body.proposal.id)
    expect(replay.body.replayed).toBe(true)
    expect(calls).toBe(firstCalls + 1)
    expect((await readLayout(home.id)).blocks).toEqual([])
    const proposalId = generated.body.proposal.id
    const patch = (body: unknown) =>
      decide(req(body, 'PATCH'), { params: Promise.resolve({ id: proposalId }) })
    const collision = await makeLayout(String(site.id), plan.pages[1].path)
    expect((await json(await patch({ siteId: site.id, decision: 'apply' }))).status).toBe(409)
    expect((await readLayout(home.id)).blocks).toEqual([])
    await payload.delete({ collection: 'page-layouts', id: collision.id, overrideAccess: true })
    const applied = await json(await patch({ siteId: site.id, decision: 'apply' }))
    expect(applied.status, JSON.stringify(applied.body)).toBe(200)
    expect(applied.body.proposal.application.drafts).toHaveLength(2)
    expect(applied.body.proposal.application.styleSuggestion).toBe('professional')
    const saved = await readLayout(home.id)
    expect(saved.status).toBe('draft')
    expect(saved.publishedPresentation).toBeFalsy()
    expect(saved.blocks[0].props.title).toBe('Welcome to the shop')
    expect((await json(await patch({ siteId: site.id, decision: 'apply' }))).status).toBe(409)
    const later = {
      task: 'site.improve-section',
      siteId: String(site.id),
      targetId: String(home.id),
      design: { brief: 'Improve the welcome', blockId: saved.blocks[0].id },
      connectionId,
      reviewedProvider: { endpoint, model: 'fixture' },
    }
    responseOutput = { kind: 'hero', heading: 'A better welcome', body: 'Fresh copy' }
    const sectionReview = await json(await preview(req(later)))
    expect(sectionReview.status).toBe(200)
    const section = await json(
      await generate(req({ ...later, contextReviewKey: sectionReview.body.reviewKey })),
    )
    expect(section.body.proposal.status).toBe('ready')
    const result = await json(
      await decide(req({ siteId: site.id, decision: 'apply' }, 'PATCH'), {
        params: Promise.resolve({ id: section.body.proposal.id }),
      }),
    )
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect((await readLayout(home.id)).blocks[0].props.title).toBe('A better welcome')
    expect((await readLayout(home.id)).blocks[0].id).toBe(saved.blocks[0].id)
  })
})
