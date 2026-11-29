import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { getPayload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '../../src/payload.config'
import {
  GET as portfolioGet,
  POST as portfolioPost,
} from '../../src/app/(frontend)/api/creator-studio/portfolio/route'
import {
  GET as editsGet,
  POST as editsPost,
} from '../../src/app/(frontend)/api/creator-studio/media-edits/route'
import { POST as submissionCreate } from '../../src/app/(frontend)/api/creator-studio/submissions/route'
import {
  GET as submissionGet,
  PATCH as submissionPatch,
} from '../../src/app/(frontend)/api/creator-studio/submissions/[id]/route'
import { loadConfig } from '../../src/modules/core/config'
import { creatorAssetDirectory, uploadDirectory } from '../../src/modules/media/upload-staging'
import { portfolioFromTemplate } from '../../src/modules/creator-studio/studio-templates'
import {
  buildRc2World,
  loginAsMember,
  teardownRc2World,
  type Rc2Principal,
  type Rc2SiteWorld,
} from '../fixtures/rc2-world'

/**
 * RC4-01 Worker A — Creator Studio cross-tenant isolation, dynamically proven.
 *
 * The attacker is a fully credentialed creator on site B (real magic-link
 * session, real creator capabilities on B) aiming at site A's studio objects
 * over site A's own host and canonical origin — so every request passes the
 * CRE-15 origin gate exactly like a browser on A, and any denial observed is
 * the downstream tenant/ownership denial, not the gate's 403. A foreign-origin
 * control proves the gate is still there and distinguishable.
 */
let payload: Awaited<ReturnType<typeof getPayload>>
let world: Awaited<ReturnType<typeof buildRc2World>>
const services = loadConfig()
const capabilities = [
  'media.upload',
  'media.submit',
  'media.edit-own',
  'media.publish-own',
  'portfolio.manage-own',
  'space.manage-own',
  'content.draft-own',
]
const createdProjects: string[] = []
const createdEdits: string[] = []
const createdSubmissions: string[] = []
const GATE_MESSAGE = 'Request origin is not allowed.'
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

beforeAll(async () => {
  payload = await getPayload({ config })
  world = await buildRc2World(payload)
  for (const site of [world.siteA, world.siteB]) {
    await payload.update({
      collection: 'sites',
      id: site.siteId,
      overrideAccess: true,
      data: {
        creatorPolicy: {
          enabled: true,
          selfServiceSpaces: true,
          submissionTargets: ['content:' + site.publishedArticleId],
          quotas: { bytes: 20_000_000, uploadCount: 20 },
        },
      },
    })
  }
}, 240_000)

afterAll(async () => {
  for (const id of createdSubmissions) {
    await payload
      .delete({ collection: 'media-upload-sessions', id, overrideAccess: true })
      .catch(() => undefined)
    await rm(uploadDirectory(services, id), { recursive: true, force: true })
    await rm(creatorAssetDirectory(services, id), { recursive: true, force: true })
  }
  for (const id of createdEdits)
    await payload
      .delete({ collection: 'media-edit-projects', id, overrideAccess: true })
      .catch(() => undefined)
  for (const id of createdProjects)
    await payload
      .delete({ collection: 'creator-projects', id, overrideAccess: true })
      .catch(() => undefined)
  if (world) await teardownRc2World(payload, world)
  await payload?.db.destroy?.()
})

async function principal(site: Rc2SiteWorld, actor: Rc2Principal) {
  const role = (
    await payload.find({
      collection: 'member-site-roles',
      depth: 0,
      limit: 1,
      overrideAccess: true,
      where: { and: [{ site: { equals: site.siteId } }, { member: { equals: actor.memberId } }] },
    })
  ).docs[0]!
  await payload.update({
    collection: 'member-site-roles',
    id: role.id,
    overrideAccess: true,
    data: { creatorCapabilities: capabilities },
  })
  const session = await loginAsMember(payload, actor)
  const headers = new Headers(session.headers)
  headers.set('cookie', `${headers.get('cookie')}; renegade-member-csrf=rc401-token`)
  headers.set('x-member-csrf', 'rc401-token')
  return headers
}

function request(
  site: Rc2SiteWorld,
  path: string,
  method = 'GET',
  headers?: Headers,
  body?: BodyInit,
  originOverride?: string,
) {
  const scoped = new Headers(headers)
  scoped.set('host', site.host)
  if (!['GET', 'HEAD'].includes(method)) scoped.set('origin', originOverride ?? site.origin)
  return new Request(site.origin + path, { method, body, headers: scoped })
}

describe('RC4-01 Creator Studio tenant isolation', () => {
  it('denies a site-B creator site A portfolios and creator projects past the origin gate', async () => {
    const a = world.siteA
    const b = world.siteB
    const owner = await principal(a, a.member)
    const attacker = await principal(b, b.member)
    // A fellow creator on A itself: fully authorized on the site, but not
    // the owner — the ownership check, not site standing, must deny them.
    const coCreator = await principal(a, a.subscriber)

    const saved = await portfolioPost(
      request(
        a,
        '/api/creator-studio/portfolio',
        'POST',
        owner,
        JSON.stringify({
          action: 'save',
          collection: 'creator-projects',
          draft: { ...portfolioFromTemplate('photographer'), title: 'Site A secret project' },
        }),
      ),
    )
    expect(saved.status).toBe(200)
    const project = await saved.json()
    createdProjects.push(project.id)

    // Positive control: the owner reads it back on A.
    const ownRead = await portfolioGet(
      request(
        a,
        `/api/creator-studio/portfolio?id=${project.id}&collection=creator-projects`,
        'GET',
        owner,
      ),
    )
    expect(ownRead.status).toBe(200)

    // Attacker (legitimate creator on B) on A's host + A's canonical origin:
    // the gate passes, so these denials are downstream tenant denials.
    const read = await portfolioGet(
      request(
        a,
        `/api/creator-studio/portfolio?id=${project.id}&collection=creator-projects`,
        'GET',
        attacker,
      ),
    )
    expect(read.status).toBe(404)
    const exported = await portfolioGet(
      request(
        a,
        `/api/creator-studio/portfolio?id=${project.id}&collection=creator-projects&export`,
        'GET',
        attacker,
      ),
    )
    expect(exported.status).toBe(404)
    const overwrite = await portfolioPost(
      request(
        a,
        '/api/creator-studio/portfolio',
        'POST',
        attacker,
        JSON.stringify({
          action: 'save',
          collection: 'creator-projects',
          id: project.id,
          updatedAt: project.updatedAt,
          draft: { ...portfolioFromTemplate('photographer'), title: 'Pwned' },
        }),
      ),
    )
    expect(overwrite.status).toBe(404)
    expect((await overwrite.json()).error).not.toBe(GATE_MESSAGE)
    // The B-only creator has no standing on A at all: the portfolio list is
    // refused by downstream authorization (403, not the gate's message).
    const list = await portfolioGet(request(a, '/api/creator-studio/portfolio', 'GET', attacker))
    expect(list.status).toBe(403)
    expect((await list.json()).error).not.toBe(GATE_MESSAGE)
    // The fellow A creator lists fine — and the owner's project is absent.
    const coRead = await portfolioGet(
      request(
        a,
        `/api/creator-studio/portfolio?id=${project.id}&collection=creator-projects`,
        'GET',
        coCreator,
      ),
    )
    expect(coRead.status).toBe(404)
    const coList = await portfolioGet(request(a, '/api/creator-studio/portfolio', 'GET', coCreator))
    expect(coList.status).toBe(200)
    expect(JSON.stringify(await coList.json())).not.toContain(project.id)

    // The object is untouched.
    const doc = await payload.findByID({
      collection: 'creator-projects',
      id: project.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(doc.title).toBe('Site A secret project')

    // Gate control: the same attacker write with a foreign origin is stopped
    // at the door instead — a different, distinguishable denial.
    const gated = await portfolioPost(
      request(
        a,
        '/api/creator-studio/portfolio',
        'POST',
        attacker,
        JSON.stringify({
          action: 'save',
          collection: 'creator-projects',
          id: project.id,
          draft: { ...portfolioFromTemplate('photographer'), title: 'Pwned' },
        }),
        'https://evil.example.test',
      ),
    )
    expect(gated.status).toBe(403)
    expect((await gated.json()).error).toBe(GATE_MESSAGE)
  }, 120_000)

  it('denies a site-B creator site A media-edit projects past the origin gate', async () => {
    const a = world.siteA
    const b = world.siteB
    const owner = await principal(a, a.member)
    const attacker = await principal(b, b.member)
    const coCreator = await principal(a, a.subscriber)

    const created = await editsPost(
      request(
        a,
        '/api/creator-studio/media-edits',
        'POST',
        owner,
        JSON.stringify({ action: 'create' }),
      ),
    )
    expect(created.status).toBe(201)
    const project = await created.json()
    createdEdits.push(project.id)

    const ownRead = await editsGet(
      request(a, `/api/creator-studio/media-edits?id=${project.id}`, 'GET', owner),
    )
    expect(ownRead.status).toBe(200)

    // The B-only creator has no media-edit standing on A: requireEdit denies
    // downstream of the gate (403 with the authorization message, never the
    // gate's origin message).
    const read = await editsGet(
      request(a, `/api/creator-studio/media-edits?id=${project.id}`, 'GET', attacker),
    )
    expect(read.status).toBe(403)
    expect((await read.json()).error).not.toBe(GATE_MESSAGE)
    const save = await editsPost(
      request(
        a,
        `/api/creator-studio/media-edits?id=${project.id}`,
        'POST',
        attacker,
        JSON.stringify({ action: 'save', revision: project.revision, title: 'Pwned' }),
      ),
    )
    expect(save.status).toBe(403)
    expect((await save.json()).error).not.toBe(GATE_MESSAGE)
    // The fellow A creator passes requireEdit, so their denials are the
    // ownership check itself: 404 on read, bundle export, and save.
    const coRead = await editsGet(
      request(a, `/api/creator-studio/media-edits?id=${project.id}`, 'GET', coCreator),
    )
    expect(coRead.status).toBe(404)
    const bundle = await editsGet(
      request(a, `/api/creator-studio/media-edits?id=${project.id}&bundle`, 'GET', coCreator),
    )
    expect(bundle.status).toBe(404)
    const coSave = await editsPost(
      request(
        a,
        `/api/creator-studio/media-edits?id=${project.id}`,
        'POST',
        coCreator,
        JSON.stringify({ action: 'save', revision: project.revision, title: 'Pwned' }),
      ),
    )
    expect(coSave.status).toBe(404)
    const list = await editsGet(request(a, '/api/creator-studio/media-edits', 'GET', coCreator))
    expect(list.status).toBe(200)
    expect((await list.json()).projects.map((entry: { id: string }) => entry.id)).not.toContain(
      project.id,
    )
    const doc = await payload.findByID({
      collection: 'media-edit-projects',
      id: project.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(doc.title).not.toBe('Pwned')
  }, 120_000)

  it('denies a site-B creator site A submissions past the origin gate', async () => {
    const a = world.siteA
    const b = world.siteB
    const owner = await principal(a, a.member)
    const attacker = await principal(b, b.member)
    const target = 'content:' + a.publishedArticleId
    const startBody = (filename: string) =>
      JSON.stringify({
        key: randomUUID(),
        size: 100,
        filename,
        title: filename,
        altText: 'A test image',
        target,
        mimeType: 'image/png',
      })

    const started = await submissionCreate(
      request(a, '/api/creator-studio/submissions', 'POST', owner, startBody('owner.png')),
    )
    expect(started.status).toBe(200)
    const session = await started.json()
    createdSubmissions.push(session.id)

    // Attacker cannot create a submission on A at all: past the gate
    // (correct origin for A), denied downstream, and no session is created.
    const attackStart = await submissionCreate(
      request(a, '/api/creator-studio/submissions', 'POST', attacker, startBody('attack.png')),
    )
    expect(attackStart.status).not.toBe(200)
    expect((await attackStart.clone().json()).error).not.toBe(GATE_MESSAGE)
    const attackerSessions = await payload.find({
      collection: 'media-upload-sessions',
      depth: 0,
      overrideAccess: true,
      where: {
        and: [{ site: { equals: a.siteId } }, { filename: { equals: 'attack.png' } }],
      },
    })
    expect(attackerSessions.totalDocs).toBe(0)

    // Attacker cannot read or write the owner's submission on A.
    const status = await submissionGet(
      request(a, `/api/creator-studio/submissions/${session.id}?status`, 'GET', attacker),
      ctx(session.id),
    )
    expect(status.status).toBe(404)
    const chunkHeaders = new Headers(attacker)
    chunkHeaders.set('content-range', 'bytes 0-3/100')
    chunkHeaders.set('x-upload-chunk-index', '0')
    const chunk = await submissionPatch(
      request(
        a,
        `/api/creator-studio/submissions/${session.id}`,
        'PATCH',
        chunkHeaders,
        new Uint8Array([1, 2, 3, 4]),
      ),
      ctx(session.id),
    )
    expect(chunk.status).toBe(404)

    // Positive control: the owner still sees their own submission status.
    const ownStatus = await submissionGet(
      request(a, `/api/creator-studio/submissions/${session.id}?status`, 'GET', owner),
      ctx(session.id),
    )
    expect(ownStatus.status).toBe(200)
  }, 120_000)
})
