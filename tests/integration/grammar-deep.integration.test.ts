/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Grammar deep layer (owner call #2) — the deciding journeys:
 *
 * 1. With both sidecars answering (in-process stubs speaking the real
 *    LanguageTool /v2/check and rules /check wire shapes), a check
 *    persists deep findings under their own provider keys — the
 *    LanguageTool base and the layered custom-rules finding — and an
 *    accepted deep suggestion lands as a draft revision.
 * 2. With both sidecar URLs pointing at a dead port, the same check
 *    degrades to the bundled Harper floor: issues persist with
 *    provider key 'harper', no error. The core never requires a
 *    sidecar.
 *
 * The quality measurement of the real stack (LanguageTool 6.6 +
 * production rules service) is the corpus record: bake-off + blind
 * validation, reproduced by services/grammar-rules/test_rules.py and
 * pinned as fixtures in tests/fixtures/grammar/.
 */
import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import {
  acceptGrammarSuggestion,
  listGrammarIssues,
  runGrammarCheck,
} from '../../src/modules/editorial/grammar'
import {
  createEditorialArticle,
  loadBundleByArticleId,
} from '../../src/modules/editorial/persistence'
import { seed } from '../../src/scripts/seed'
import { buildRc2World, teardownRc2World, type Rc2World } from '../fixtures/rc2-world'

let payload: Payload
let world: Rc2World
const unique = randomUUID().slice(0, 8)

const author = { id: 'grammar-deep-author', role: 'author' } as const

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && 'id' in value) return String((value as any).id)
  return String(value)
}

const findOne = async (collection: string, where: Record<string, unknown>, depth = 0) => {
  const result = (await payload.find({
    collection,
    where,
    depth,
    limit: 1,
    overrideAccess: true,
  } as never)) as { docs: Record<string, any>[] }
  expect(result.docs[0]).toBeTruthy()
  return result.docs[0]
}

let site: Record<string, any>
let publication: Record<string, any>
let seededAuthor: Record<string, any>
let section: Record<string, any>
let category: Record<string, any>
let tag: Record<string, any>
let staffUser: Record<string, any>

async function makeArticle(input: { title: string; slug: string; markdown: string }) {
  const created = await createEditorialArticle(payload, {
    siteId: site.id,
    publicationId: publication.id,
    title: input.title,
    slug: input.slug,
    canonicalPath: `/articles/${input.slug}`,
    summary: `${input.title} summary.`,
    authorIds: [seededAuthor.id],
    sectionIds: [section.id],
    categoryIds: [category.id],
    tagIds: [tag.id],
    actor: author,
    sourceMarkdown: input.markdown,
    now: new Date().toISOString(),
  } as never)
  return { articleId: String(created.article.id) }
}

/** A stub speaking the LanguageTool /v2/check wire shape. */
function startLanguageToolStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const text = new URLSearchParams(body).get('text') ?? ''
      const at = text.indexOf('items are')
      const matches =
        at === -1
          ? []
          : [
              {
                message: 'Possible subject-verb agreement error.',
                offset: at + 'items '.length,
                length: 3,
                replacements: [{ value: 'is' }],
                rule: { id: 'STUB_AGREEMENT', category: { id: 'GRAMMAR' } },
              },
            ]
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ matches }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      resolve({ server, url: `http://127.0.0.1:${address.port}` })
    })
  })
}

/** A stub speaking the grammar-rules /check wire shape. */
function startRulesStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const text = (JSON.parse(body || '{}') as { text?: string }).text ?? ''
      const at = text.indexOf('stopped, we')
      const findings =
        at === -1
          ? []
          : [
              {
                rule: 'CUSTOM_SPLICE',
                category: 'CUSTOM',
                message: 'Possible comma splice: two independent clauses joined by a comma alone.',
                span: { start: at + 'stopped'.length, end: at + 'stopped'.length + 1 },
                spanText: ',',
                suggestions: [],
              },
            ]
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ findings }))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      resolve({ server, url: `http://127.0.0.1:${address.port}` })
    })
  })
}

let ltStub: { server: Server; url: string }
let rulesStub: { server: Server; url: string }
const ENV_KEYS = ['RENEGADE_GRAMMAR_LANGUAGETOOL_URL', 'RENEGADE_GRAMMAR_RULES_URL'] as const
const savedEnv: Record<string, string | undefined> = {}

beforeAll(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  payload = await getPayload({ config })
  await seed(payload)
  world = await buildRc2World(payload)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  publication = await findOne('publications', {
    slug: { equals: 'main' },
    site: { equals: site.id },
  })
  seededAuthor = await findOne('authors', { slug: { equals: 'river-morgan' } })
  section = await findOne('sections', { slug: { equals: 'notes' }, site: { equals: site.id } })
  category = await findOne('categories', {
    slug: { equals: 'field-reports' },
    site: { equals: site.id },
  })
  tag = await findOne('tags', { slug: { equals: 'demo' }, site: { equals: site.id } })
  staffUser = await findOne('users', { email: { equals: 'river@example.test' } })
  ltStub = await startLanguageToolStub()
  rulesStub = await startRulesStub()
})

afterAll(async () => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  ltStub?.server.close()
  rulesStub?.server.close()
  if (world) await teardownRc2World(payload, world)
  await payload?.db.destroy?.()
})

describe('grammar deep layer — sidecars answering', () => {
  it('persists LT + custom-rules findings and applies an accepted deep suggestion', async () => {
    process.env.RENEGADE_GRAMMAR_LANGUAGETOOL_URL = ltStub.url
    process.env.RENEGADE_GRAMMAR_RULES_URL = rulesStub.url
    const article = await makeArticle({
      title: `Grammar Deep ${unique}`,
      slug: `grammar-deep-${unique}`,
      markdown: [
        '# Grammar deep watch',
        '',
        'The list of items are on the desk.',
        '',
        'The rain stopped, we went outside to play.',
      ].join('\n'),
    })

    const check = await runGrammarCheck(payload, { articleId: article.articleId, actor: author })
    const providerKeys = check.issues.map((issue) => issue.suggestions[0]?.providerKey)
    expect(providerKeys).toContain('languagetool')
    expect(providerKeys).toContain('renegade-rules')
    expect(providerKeys).not.toContain('harper')

    // Persisted readback — not just the return value.
    const persisted = await listGrammarIssues(payload, { articleId: article.articleId })
    expect(persisted.length).toBe(check.issues.length)
    expect(persisted.every((issue) => issue.status === 'open')).toBe(true)

    // The custom splice finding is advisory (no replacement); the LT
    // agreement finding carries 'is' and accepts into a draft revision.
    const splice = persisted.find((issue) => issue.lintKind === 'CUSTOM_SPLICE')
    expect(splice).toBeTruthy()
    expect(splice!.suggestions[0]?.replacement ?? null).toBeNull()
    const agreement = persisted.find((issue) => issue.lintKind === 'STUB_AGREEMENT')
    expect(agreement).toBeTruthy()
    const accepted = await acceptGrammarSuggestion(payload, {
      suggestionId: agreement!.suggestions[0].id,
      actor: author,
      actorUserId: staffUser.id,
    })
    expect(accepted.suggestion.status).toBe('accepted')
    const after = await loadBundleByArticleId(payload, article.articleId)
    expect((after.article as any).document.plainTextProjection).toContain(
      'The list of items is on the desk.',
    )
    expect(idOf((after.article as any).currentRevision)).toBe(accepted.revisionId)
  })
})

describe('grammar deep layer — sidecars unreachable', () => {
  it('degrades to the bundled Harper floor with no error', async () => {
    process.env.RENEGADE_GRAMMAR_LANGUAGETOOL_URL = 'http://127.0.0.1:9'
    process.env.RENEGADE_GRAMMAR_RULES_URL = 'http://127.0.0.1:9'
    const article = await makeArticle({
      title: `Grammar Floor ${unique}`,
      slug: `grammar-floor-${unique}`,
      markdown: ['# Grammar floor watch', '', 'Teh editor reviewed the draft carefully.'].join(
        '\n',
      ),
    })
    const check = await runGrammarCheck(payload, { articleId: article.articleId, actor: author })
    expect(check.issues.length).toBeGreaterThanOrEqual(1)
    expect(check.issues.every((issue) => issue.suggestions[0]?.providerKey === 'harper')).toBe(true)
    const persisted = await listGrammarIssues(payload, { articleId: article.articleId })
    expect(persisted.length).toBe(check.issues.length)
  })
})
