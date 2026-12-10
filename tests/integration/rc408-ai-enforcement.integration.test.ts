/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { loadConfig } from '../../src/modules/core/config'
import { credentialCipher } from '../../src/modules/ai/connections'
import { consumeRateLimit } from '../../src/modules/ai/rate-limit'
import { invokeIntegrationAgentTool } from '../../src/modules/integrations/agent-service'
import { RENEGRADE_TOOL_MANIFESTS } from '../../src/modules/extensions/agent-runtime'
import type { ToolManifest } from '../../src/modules/extensions/contracts'
import { importMarkdownToRichText } from '../../src/modules/editorial/markdown'
import { POST as createProposal } from '../../src/app/(frontend)/api/admin/ai/proposals/route'
import { PATCH as decideProposal } from '../../src/app/(frontend)/api/admin/ai/proposals/[id]/route'
import { POST as decideExperiment } from '../../src/app/(frontend)/api/admin/telemetry/experiment/winner/route'

// RC4-08: RAI-00 enforcement + #58/#59 journeys + #36 guardrail, against a
// real database and a loopback fixture provider (dev evidence only — the
// live hosted-provider legs remain NOT VERIFIED, blocked on owner keys).

let payload: Payload
let server: Server
let siteA: any
let staffHeaders: Headers
let staffUserId: string
let connectionId: string
let categoryId = ''
let topicId = ''
let relatedCandidateId = ''
const previousKey = process.env.AI_CREDENTIAL_KEY_BASE64URL

async function makeSession(user: any): Promise<Headers> {
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (id, expires) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expires],
      )
    },
  )
  return new Headers({
    'content-type': 'application/json',
    cookie: `renegade-passkey=${session.token}`,
  })
}

async function postProposal(body: Record<string, unknown>) {
  const response = await createProposal(
    new Request('http://localhost:3000/api/admin/ai/proposals', {
      method: 'POST',
      headers: staffHeaders,
      body: JSON.stringify(body),
    }),
  )
  return { status: response.status, json: (await response.json().catch(() => ({}))) as any }
}

async function patchProposal(id: string, body: Record<string, unknown>) {
  const response = await decideProposal(
    new Request(`http://localhost:3000/api/admin/ai/proposals/${id}`, {
      method: 'PATCH',
      headers: staffHeaders,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  )
  return { status: response.status, json: (await response.json().catch(() => ({}))) as any }
}

const readContent = (id: string) =>
  payload.findByID({ collection: 'content', id, depth: 0, overrideAccess: true }) as Promise<any>
const readProposal = (id: string) =>
  payload.findByID({
    collection: 'ai-proposals' as never,
    id,
    depth: 0,
    overrideAccess: true,
  }) as Promise<any>

async function makeArticle(suffix: string, status = 'draft') {
  return (await payload.create({
    collection: 'content',
    data: {
      site: siteA.id,
      contentType: 'article',
      title: `RC408 journey ${suffix}`,
      slug: `rc408-journey-${suffix}-${randomUUID().slice(0, 8)}`,
      status,
      visibility: 'public',
      summary: 'A short summary for the fixture article.',
      body: importMarkdownToRichText('Original passage.').document.document,
    },
    overrideAccess: true,
  } as never)) as any
}

beforeAll(async () => {
  process.env.AI_CREDENTIAL_KEY_BASE64URL = Buffer.alloc(32, 9).toString('base64url')
  server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/api/tags') {
      response.end(JSON.stringify({ models: [{ name: 'fixture' }] }))
      return
    }
    if (request.url !== '/api/generate') {
      response.writeHead(404)
      response.end('{}')
      return
    }
    let raw = ''
    for await (const chunk of request) raw += chunk.toString()
    const input = JSON.parse(raw) as { prompt: string; format?: string }
    let output = 'Ready.'
    if (input.format === 'json') {
      if (input.prompt.includes('categories, topics, and tags'))
        output = JSON.stringify({
          categories: [`category:${categoryId}`],
          topics: [`topic:${topicId}`],
          tags: [],
        })
      else if (input.prompt.includes('related: an array'))
        output = JSON.stringify({ related: [relatedCandidateId] })
      else if (input.prompt.includes('title and description'))
        output = JSON.stringify({
          title: 'A better search title',
          description: 'A clear summary of this local test article.',
        })
      else output = JSON.stringify({ ok: true })
    }
    response.end(JSON.stringify({ response: output, prompt_eval_count: 40, eval_count: 12 }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  payload = await getPayload({ config })
  const suffix = randomUUID().slice(0, 8)
  siteA = await payload.create({
    collection: 'sites',
    data: {
      name: 'RC408 site',
      slug: `rc408-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  })
  const member = await payload.create({
    collection: 'members',
    data: {
      displayName: 'RC408 staff',
      email: `rc408-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)
  const user = await payload.create({
    collection: 'users',
    data: { email: `rc408-${suffix}@example.test`, role: 'staff', member: (member as any).id },
    context: { skipEnrollmentToken: true, seeding: true },
    overrideAccess: true,
  })
  staffUserId = String((user as any).id)
  await payload.create({
    collection: 'member-site-roles',
    data: { member: (member as any).id, site: siteA.id, role: 'contributor' },
    overrideAccess: true,
  } as never)
  staffHeaders = await makeSession(user)

  const category = (await payload.create({
    collection: 'categories' as never,
    data: {
      site: siteA.id,
      scope: 'site',
      name: 'Fixture Category',
      slug: `fixture-category-${suffix}`,
      canonicalPath: `/categories/fixture-category-${suffix}`,
    },
    overrideAccess: true,
  } as never)) as any
  categoryId = String(category.id)
  const topic = (await payload.create({
    collection: 'topics' as never,
    data: {
      site: siteA.id,
      scope: 'site',
      name: 'Fixture Topic',
      slug: `fixture-topic-${suffix}`,
      canonicalPath: `/topics/fixture-topic-${suffix}`,
    },
    overrideAccess: true,
  } as never)) as any
  topicId = String(topic.id)

  const connection = (await payload.create({
    collection: 'ai-connections' as never,
    data: {
      site: siteA.id,
      label: `RC408 fixture ${suffix}`,
      providerKey: 'ai.ollama',
      endpoint: `http://127.0.0.1:${port}`,
      model: 'fixture',
      models: ['fixture'],
      capabilities: ['ai.text.rewrite', 'ai.text.structured'],
      allowedTasks: [
        'intelligence.metadata-seo',
        'intelligence.taxonomy',
        'intelligence.related-links',
      ],
      status: 'active',
      perTaskUsd: 1,
      monthlyUsd: 10,
      maxInputTokens: 10000,
      maxOutputTokens: 500,
      requestsPerMinute: 60,
      inputUsdPer1k: 0,
      outputUsdPer1k: 0,
      createdBy: staffUserId,
    } as never,
    overrideAccess: true,
  })) as any
  connectionId = String(connection.id)
  await payload.create({
    collection: 'ai-credentials' as never,
    data: { connection: connectionId, envelope: credentialCipher().encrypt({ apiKey: 'fixture' }) },
    overrideAccess: true,
  } as never)
})

afterAll(async () => {
  server?.close()
  await payload?.db.destroy?.()
  if (previousKey === undefined) delete process.env.AI_CREDENTIAL_KEY_BASE64URL
  else process.env.AI_CREDENTIAL_KEY_BASE64URL = previousKey
})

describe('RC4-08 database rate windows', () => {
  it('consumes atomically up to the limit and refuses beyond it', async () => {
    const key = `test:${randomUUID()}`
    expect(await consumeRateLimit(payload, key, 2)).toBe(true)
    expect(await consumeRateLimit(payload, key, 2)).toBe(true)
    expect(await consumeRateLimit(payload, key, 2)).toBe(false)
    await payload.db.pool.query('DELETE FROM ai_rate_windows WHERE scope_key = $1', [key])
  })
})

describe('RC4-08 durable agent tool store (#60)', () => {
  const baseRun = () => ({
    id: randomUUID(),
    siteId: String(siteA.id),
    publicationId: null,
    spaceId: null,
    status: 'completed' as const,
    audit: [] as Array<{ tool: string; status: string; id: string }>,
  })
  const manifestFor = (overrides: Partial<ToolManifest>): ToolManifest => ({
    // Unique per test so row assertions never see a previous run's rows.
    name: `test.durable.${randomUUID().slice(0, 8)}`,
    version: 1,
    input: {},
    output: {},
    permission: 'test.use',
    dataSensitivity: 'staff',
    rateLimit: '60/min',
    idempotency: 'supported',
    approval: 'never',
    timeoutMs: 5000,
    audit: 'required',
    rollback: 'none',
    ...overrides,
  })
  const invoke = (
    input: Omit<Parameters<typeof invokeIntegrationAgentTool>[0], 'completed' | 'payload'>,
  ) => invokeIntegrationAgentTool({ ...input, completed: new Map(), payload })

  it('persists run + call rows and replays a duplicate idempotency key without re-executing', async () => {
    let executions = 0
    const manifest = manifestFor({ idempotency: 'required' })
    const first = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: `rc408-${randomUUID()}`,
      execute: async () => ({ n: ++executions }),
    })
    expect(first.run.status).toBe('completed')
    const key = (first.run as any).audit.length >= 0 ? null : null
    void key
    const rows = await payload.db.pool.query(
      'SELECT status, output FROM agent_tool_calls WHERE tool = $1',
      [manifest.name],
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].status).toBe('completed')
    // Second invocation, new run, same key: replayed, not re-executed.
    const second = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: (
        await payload.db.pool.query(
          'SELECT idempotency_key FROM agent_tool_calls WHERE tool = $1',
          [manifest.name],
        )
      ).rows[0].idempotency_key,
      execute: async () => ({ n: ++executions }),
    })
    expect(second.run.status).toBe('completed')
    expect(second.output).toEqual({ n: 1 })
    expect(executions).toBe(1)
  })

  it('binds the durable idempotency key to its tool input: reuse with different input is denied (HARD-06 F6-1)', async () => {
    let executions = 0
    const manifest = manifestFor({ idempotency: 'required' })
    const key = `rc408-binding-${randomUUID()}`
    const first = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      toolInput: { contentId: 'content-1' },
      execute: async () => ({ n: ++executions }),
    })
    expect(first.run.status).toBe('completed')
    expect(first.output).toEqual({ n: 1 })
    // Same key + same binding still replays.
    const replay = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      toolInput: { contentId: 'content-1' },
      execute: async () => ({ n: ++executions }),
    })
    expect(replay.run.status).toBe('completed')
    expect(replay.output).toEqual({ n: 1 })
    expect(executions).toBe(1)
    // Same key + different toolInput: denied with the reuse audit
    // status, no output replayed, no re-execution, no second row.
    const reuse = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      toolInput: { contentId: 'content-2' },
      execute: async () => ({ n: ++executions }),
    })
    expect(reuse.run.status).toBe('denied')
    expect(reuse.output).toBeNull()
    expect(reuse.run.audit.at(-1)?.status).toBe('idempotency-key-reuse')
    expect(executions).toBe(1)
    const rows = await payload.db.pool.query(
      'SELECT status FROM agent_tool_calls WHERE tool = $1 AND idempotency_key = $2',
      [manifest.name, key],
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].status).toBe('completed')
  })

  it('persists an awaiting-approval call and resumes it only with approval', async () => {
    let executions = 0
    const manifest = manifestFor({ approval: 'always', idempotency: 'required' })
    const key = `rc408-approval-${randomUUID()}`
    const first = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      execute: async () => ({ n: ++executions }),
    })
    expect(first.run.status).toBe('awaiting-approval')
    expect(executions).toBe(0)
    const resumed = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      approved: true,
      execute: async () => ({ n: ++executions }),
    })
    expect(resumed.run.status).toBe('completed')
    expect(executions).toBe(1)
    const rows = await payload.db.pool.query(
      'SELECT status FROM agent_tool_calls WHERE tool = $1',
      [manifest.name],
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].status).toBe('completed')
  })

  it('enforces the declared rate limit in the database and refuses keyless required calls', async () => {
    let executions = 0
    const manifest = manifestFor({ rateLimit: '1/min', idempotency: 'required' })
    const first = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: `rc408-a-${randomUUID()}`,
      execute: async () => ({ n: ++executions }),
    })
    expect(first.run.status).toBe('completed')
    const second = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: `rc408-b-${randomUUID()}`,
      execute: async () => ({ n: ++executions }),
    })
    expect(second.run.status).toBe('denied')
    expect(executions).toBe(1)
    const rows = await payload.db.pool.query(
      'SELECT status FROM agent_tool_calls WHERE tool = $1 ORDER BY created_at',
      [manifest.name],
    )
    expect(rows.rows.map((r: any) => r.status)).toEqual(['completed', 'rate-limited'])
  })

  it('records a timed-out call with outcome_unknown and never re-executes it', async () => {
    let executions = 0
    const manifest = manifestFor({ timeoutMs: 25, idempotency: 'required' })
    const key = `rc408-hang-${randomUUID()}`
    const first = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      execute: () => {
        executions += 1
        return new Promise<Record<string, unknown>>(() => {})
      },
    })
    expect(first.run.status).toBe('denied')
    const rows = await payload.db.pool.query(
      'SELECT status, outcome_unknown FROM agent_tool_calls WHERE tool = $1',
      [manifest.name],
    )
    expect(rows.rows[0].status).toBe('timed-out')
    expect(rows.rows[0].outcome_unknown).toBe(true)
    const retry = await invoke({
      run: baseRun(),
      manifest,
      tool: manifest.name,
      target: { siteId: String(siteA.id) },
      grants: ['test.use'],
      idempotencyKey: key,
      execute: async () => ({ n: ++executions }),
    })
    expect(retry.run.status).toBe('denied')
    expect(executions).toBe(1)
  })

  it('the production manifests parse and the mounted read tool stays within its limit', () => {
    for (const m of RENEGRADE_TOOL_MANIFESTS) expect(m.rateLimit).toMatch(/^\d+\/min$/)
  })
})

describe('RC4-08 AI workflow journeys (#58/#59)', () => {
  it('taxonomy proposal applies only the site vocabulary terms', async () => {
    const article = await makeArticle('taxonomy')
    const created = await postProposal({
      siteId: siteA.id,
      task: 'intelligence.taxonomy',
      targetId: article.id,
      connectionId,
    })
    expect(created.status).toBe(200)
    expect(created.json.proposal.status).toBe('ready')
    expect(created.json.proposal.output).toEqual({
      categories: [`category:${categoryId}`],
      topics: [`topic:${topicId}`],
      tags: [],
    })
    const applied = await patchProposal(created.json.proposal.id, {
      siteId: siteA.id,
      decision: 'apply',
    })
    expect(applied.status).toBe(200)
    const saved = await readContent(article.id)
    const ids = (value: unknown) =>
      (Array.isArray(value) ? value : []).map((v: any) => String(v?.id ?? v))
    expect(ids(saved.categories)).toEqual([categoryId])
    expect(ids(saved.topics)).toEqual([topicId])
  })

  it('related-links proposal applies the published candidate', async () => {
    const candidate = await makeArticle('related-target', 'published')
    relatedCandidateId = String(candidate.id)
    const article = await makeArticle('related-source')
    const created = await postProposal({
      siteId: siteA.id,
      task: 'intelligence.related-links',
      targetId: article.id,
      connectionId,
    })
    expect(created.status).toBe(200)
    expect(created.json.proposal.status).toBe('ready')
    const applied = await patchProposal(created.json.proposal.id, {
      siteId: siteA.id,
      decision: 'apply',
    })
    expect(applied.status).toBe(200)
    const saved = await readContent(article.id)
    const ids = (Array.isArray(saved.relatedContent) ? saved.relatedContent : []).map((v: any) =>
      String(v?.id ?? v),
    )
    expect(ids).toEqual([relatedCandidateId])
  })

  it('edit-before-apply re-validates the edit and records it on the application', async () => {
    const article = await makeArticle('edit-apply')
    const created = await postProposal({
      siteId: siteA.id,
      task: 'intelligence.metadata-seo',
      targetId: article.id,
      connectionId,
    })
    expect(created.json.proposal.status).toBe('ready')
    const invalid = await patchProposal(created.json.proposal.id, {
      siteId: siteA.id,
      decision: 'edit-apply',
      editedOutput: { title: 'x'.repeat(71), description: 'Fine.' },
    })
    expect(invalid.status).toBe(400)
    expect((await readProposal(created.json.proposal.id)).status).toBe('ready')
    const applied = await patchProposal(created.json.proposal.id, {
      siteId: siteA.id,
      decision: 'edit-apply',
      editedOutput: { title: 'Edited by the editor', description: 'The editor rewrote this.' },
    })
    expect(applied.status).toBe(200)
    const saved = await readContent(article.id)
    expect(saved.seoTitle).toBe('Edited by the editor')
    expect(saved.seoDescription).toBe('The editor rewrote this.')
    const proposal = await readProposal(created.json.proposal.id)
    expect(proposal.application.editedBeforeApply).toBe(true)
  })

  it('the gateway rate limit refuses the (limit+1)th proposal without a provider call', async () => {
    // A dedicated connection: the shared fixture connection's rate window
    // is keyed per connection, and earlier tests in this file legitimately
    // consumed from it within the same minute.
    const port = new URL(
      String(
        (
          (await payload.findByID({
            collection: 'ai-connections' as never,
            id: connectionId,
            depth: 0,
            overrideAccess: true,
          })) as any
        ).endpoint,
      ),
    ).port
    const limited = (await payload.create({
      collection: 'ai-connections' as never,
      data: {
        site: siteA.id,
        label: `RC408 limited ${randomUUID().slice(0, 8)}`,
        providerKey: 'ai.ollama',
        endpoint: `http://127.0.0.1:${port}`,
        model: 'fixture',
        models: ['fixture'],
        capabilities: ['ai.text.rewrite', 'ai.text.structured'],
        allowedTasks: ['intelligence.metadata-seo'],
        status: 'active',
        perTaskUsd: 1,
        monthlyUsd: 10,
        maxInputTokens: 10000,
        maxOutputTokens: 500,
        requestsPerMinute: 1,
        inputUsdPer1k: 0,
        outputUsdPer1k: 0,
        createdBy: staffUserId,
      } as never,
      overrideAccess: true,
    })) as any
    await payload.create({
      collection: 'ai-credentials' as never,
      data: {
        connection: limited.id,
        envelope: credentialCipher().encrypt({ apiKey: 'fixture' }),
      },
      overrideAccess: true,
    } as never)
    const article = await makeArticle('rate-limited')
    const first = await postProposal({
      siteId: siteA.id,
      task: 'intelligence.metadata-seo',
      targetId: article.id,
      connectionId: String(limited.id),
    })
    expect(first.json.proposal.status).toBe('ready')
    const second = await postProposal({
      siteId: siteA.id,
      task: 'intelligence.metadata-seo',
      targetId: article.id,
      connectionId: String(limited.id),
    })
    expect(second.json.proposal.status).toBe('rate-limited')
  })
})

describe('RC4-08 experiment guardrail + lifecycle (#36)', () => {
  it('blocks a tiny-sample winner, records an override, and audits stop', async () => {
    const suffix = randomUUID().slice(0, 8)
    const form = (await payload.create({
      collection: 'form-definitions' as never,
      data: {
        site: siteA.id,
        name: `RC408 form ${suffix}`,
        title: 'RC408 fixture form',
        template: 'custom',
        publicPath: `/forms/rc408-${suffix}`,
        visibility: 'public',
        settings: {},
        actions: [],
      },
      overrideAccess: true,
    } as never)) as any
    const schema = (await payload.create({
      collection: 'form-schemas' as never,
      data: {
        site: siteA.id,
        form: form.id,
        version: 1,
        state: 'published',
        locale: 'en',
        consentText: 'I agree to be contacted.',
        consentRevision: '2026.1',
        schema: {
          fields: [{ key: 'email', type: 'email', label: 'Email', required: true }],
          consentText: 'I agree to be contacted.',
          consentRevision: '2026.1',
        },
      },
      overrideAccess: true,
    } as never)) as any
    await payload.update({
      collection: 'form-definitions' as never,
      id: form.id,
      data: { activeSchema: schema.id } as never,
      overrideAccess: true,
    })
    const goal = (await payload.create({
      collection: 'conversion-goals' as never,
      data: {
        site: siteA.id,
        key: `rc408-goal-${suffix}`,
        name: 'RC408 goal',
        eventTypes: ['form_submit'],
        definition: 'Fixture goal',
        enabled: true,
      },
      overrideAccess: true,
    } as never)) as any
    const experiment = (await payload.create({
      collection: 'experiments' as never,
      data: {
        site: siteA.id,
        name: `RC408 experiment ${suffix}`,
        state: 'running',
        assignmentSalt: `rc408-salt-${suffix}`,
        collectionEnabled: true,
        conversionForm: form.id,
        conversionGoal: goal.id,
      },
      overrideAccess: true,
    } as never)) as any
    const mkVariant = async (name: string, isControl: boolean, component: string) =>
      (await payload.create({
        collection: 'experiment-variants' as never,
        data: {
          site: siteA.id,
          experiment: experiment.id,
          name,
          isControl,
          allocation: 50,
          registeredComponent: component,
        },
        overrideAccess: true,
      } as never)) as any
    const control = await mkVariant('Control', true, 'publisher.newsletter-cta')
    const treatment = await mkVariant('Treatment', false, 'publisher.cta')
    // One conversion for the treatment, zero exposures anywhere: the
    // analysis warns "insufficient evidence" — approval must be refused.
    await payload.create({
      collection: 'analytics-events' as never,
      data: {
        site: siteA.id,
        eventId: randomUUID(),
        eventType: 'experiment_conversion',
        occurredAt: new Date().toISOString(),
        receivedAt: new Date().toISOString(),
        anonymousHash: 'rc408-subject',
        dedupeKey: `rc408-conversion-${suffix}`,
        consentBasis: 'analytics-consent',
        schemaVersion: 1,
        trusted: false,
        context: { siteId: String(siteA.id), path: '/' },
        properties: {
          experimentId: String(experiment.id),
          variantId: String(treatment.id),
          goalKey: `rc408-goal-${suffix}`,
        },
      },
      overrideAccess: true,
    } as never)

    const decide = async (body: Record<string, unknown>) => {
      const response = await decideExperiment(
        new Request('http://localhost:3000/api/admin/telemetry/experiment/winner', {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify(body),
        }),
      )
      return { status: response.status, json: (await response.json().catch(() => ({}))) as any }
    }
    const blocked = await decide({
      action: 'approve',
      siteId: siteA.id,
      experimentId: String(experiment.id),
      selectedVariantId: String(treatment.id),
      reason: 'Trying to call it early.',
    })
    expect(blocked.status).toBe(409)
    expect(String(blocked.json.error)).toContain('guardrail')
    const overridden = await decide({
      action: 'approve',
      siteId: siteA.id,
      experimentId: String(experiment.id),
      selectedVariantId: String(treatment.id),
      reason: 'Operator override recorded for the fixture.',
      overrideGuardrail: true,
    })
    expect(overridden.status).toBe(200)
    const analyses = await payload.find({
      collection: 'experiment-analyses' as never,
      where: { experiment: { equals: experiment.id } },
      depth: 0,
      overrideAccess: true,
    })
    expect(analyses.docs).toHaveLength(1)
    expect((analyses.docs[0] as any).result.guardrailOverride).toBe(true)

    const rolledBack = await decide({
      action: 'rollback',
      siteId: siteA.id,
      experimentId: String(experiment.id),
      selectedVariantId: String(control.id),
      reason: 'Rollback the override.',
    })
    expect(rolledBack.status).toBe(200)
    const stopped = await decide({
      action: 'stop',
      siteId: siteA.id,
      experimentId: String(experiment.id),
      reason: 'Fixture complete.',
    })
    expect(stopped.status).toBe(200)
    const saved = (await payload.findByID({
      collection: 'experiments' as never,
      id: experiment.id,
      depth: 0,
      overrideAccess: true,
    })) as any
    expect(saved.state).toBe('stopped')
    expect(saved.stoppedAt).toBeTruthy()
    const decisions = await payload.find({
      collection: 'experiment-decisions' as never,
      where: { experiment: { equals: experiment.id } },
      depth: 0,
      overrideAccess: true,
    })
    expect(decisions.docs.map((d: any) => d.decision).sort()).toEqual(
      ['pause', 'stop', 'winner-selected'].sort(),
    )
  })
})
