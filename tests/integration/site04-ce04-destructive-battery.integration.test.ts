/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-04 CE-04 — destructive editor/layout/persistence battery.
 *
 * Fault injection at the real save/publish boundary: the layouts PATCH
 * route handler invoked in-process with a real passkey session (the
 * cookie strategy the production server resolves), against durable
 * state. After every attack the battery asserts on the stored document
 * (revision / publishedRevision / revisionHistory) and on the public
 * resolution at the published revision — never on HTTP status alone.
 *
 * The invariant under every fault: saved work is never silently
 * discarded, and the public site changes only by an intentional,
 * complete publish — never torn, never leaked from draft.
 *
 * Rows (CE-00 destructive matrix map): D01 double-fire publish/save,
 * D02 concurrent-tab conflict (assembled API re-run), D03 mid-save
 * failure + write-lock release, D04 expired/forged session, D05
 * publish interruption consistency, D06 oversized + boundary layouts,
 * D08 deleted pattern/media under a live published page.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { PATCH } from '../../src/app/(frontend)/api/layouts/[id]/route'
import { loadConfig } from '../../src/modules/core/config'
import { createPasskeySession } from '../../src/modules/operations/passkey-auth'
import { hydratePublicLayoutRecord } from '../../src/modules/presentation/public-queries'
import { renderPresentation } from '../../src/modules/presentation/document'
import { resolveTheme } from '../../src/modules/presentation/registry'
import {
  renderLayout,
  type LayoutBlock,
  type PageLayout,
} from '../../src/modules/public/page-builder'
import { renderToStaticMarkup } from 'react-dom/server'

let payload: Payload
let siteId: string
let userId: string
let memberId: string | undefined
let sessionId: string
let cookie: string

const suffix = randomUUID().slice(0, 8)

const block = (id: string, title: string, extra: Partial<LayoutBlock> = {}): LayoutBlock =>
  ({
    id,
    component: 'publisher.hero',
    componentVersion: 1,
    props: {
      title,
      alignment: 'left',
      spacing: 'normal',
      variant: 'default',
      width: 'standard',
      background: 'canvas',
      emphasis: 'normal',
    },
    ...extra,
  }) as LayoutBlock

const layoutBody = (
  id: string,
  revision: number,
  blocks: LayoutBlock[],
  title: string,
): PageLayout =>
  ({
    version: 1,
    id,
    siteId,
    path: `/ce04-${suffix}`,
    status: 'draft',
    themeId: 'neutral-starter',
    surface: 'page',
    slot: 'main',
    blocks: blocks.map((b, i) => (i === 0 ? { ...b, props: { ...b.props, title } } : b)),
    unknownBlocks: [],
    revision,
  }) as PageLayout

async function createDraft(blocks: LayoutBlock[]) {
  const created: any = await payload.create({
    collection: 'page-layouts',
    data: {
      site: siteId,
      path: `/ce04-${suffix}-${randomUUID().slice(0, 6)}`,
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      blocks,
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [],
    },
    overrideAccess: true,
  } as never)
  return created as { id: string }
}

async function stored(id: string) {
  return (await payload.findByID({
    collection: 'page-layouts',
    id,
    depth: 0,
    overrideAccess: true,
  })) as any
}

/** Invoke the real PATCH handler in-process with a raw body. */
async function patch(
  id: string,
  body: unknown,
  options: { cookie?: string; contentLength?: number; malformed?: boolean } = {},
) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  const headers = new Headers({
    'content-type': 'application/json',
    'content-length': String(options.contentLength ?? raw.length),
  })
  const useCookie = options.cookie ?? cookie
  if (useCookie) headers.set('cookie', useCookie)
  const request = {
    headers,
    json: options.malformed
      ? async () => {
          throw new SyntaxError('Unexpected end of JSON input')
        }
      : async () => JSON.parse(raw),
  } as unknown as Request
  return PATCH(request, { params: Promise.resolve({ id: String(id) }) })
}

const save = (
  id: string,
  revision: number,
  blocks: LayoutBlock[],
  title: string,
  publish = false,
) =>
  patch(id, {
    layout: layoutBody(id, revision, blocks, title),
    publish,
    expectedRevision: revision,
  })

beforeAll(async () => {
  payload = await getPayload({ config })
  const site: any = await payload.create({
    collection: 'sites',
    data: { name: `CE-04 ${suffix}`, slug: `ce04-${suffix}`, lifecycle: 'active' },
    overrideAccess: true,
  } as never)
  siteId = String(site.id)
  await payload.create({
    collection: 'publications',
    data: {
      site: site.id,
      name: `CE-04 ${suffix}`,
      slug: `ce04-pub-${suffix}`,
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)
  const user: any = await payload.create({
    collection: 'users',
    data: { email: `ce04-owner-${suffix}@renegade.test`, role: 'owner', isGlobalOwner: true },
    depth: 0,
    overrideAccess: true,
  })
  userId = String(user.id)
  memberId = typeof user.member === 'object' ? user.member?.id : user.member
  const session = await createPasskeySession(
    { id: userId, email: String(user.email) },
    loadConfig().payloadSecret,
    async (sid, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sid, user.id, expiresAt],
      )
    },
  )
  sessionId = session.sessionId
  cookie = `renegade-passkey=${session.token}`
}, 120_000)

afterAll(async () => {
  const layouts = await payload.find({
    collection: 'page-layouts',
    where: { site: { equals: siteId } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  } as never)
  for (const doc of layouts.docs) {
    await payload.delete({ collection: 'page-layouts', id: doc.id, overrideAccess: true })
  }
  const mediaDocs = await payload.find({
    collection: 'media-assets',
    where: { site: { equals: siteId } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  } as never)
  for (const doc of mediaDocs.docs) {
    await payload.delete({ collection: 'media-assets', id: doc.id, overrideAccess: true })
  }
  const publications = await payload.find({
    collection: 'publications',
    where: { site: { equals: siteId } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  } as never)
  for (const doc of publications.docs) {
    await payload.delete({ collection: 'publications', id: doc.id, overrideAccess: true })
  }
  await payload.db.pool.query('DELETE FROM admin_sessions WHERE id=$1', [sessionId])
  await payload.delete({ collection: 'users', id: userId, overrideAccess: true })
  if (memberId) {
    await payload.delete({ collection: 'members', id: memberId, overrideAccess: true })
  }
  await payload.delete({ collection: 'sites', id: siteId, overrideAccess: true })
  await payload?.db.destroy?.()
})

describe('CE-04 destructive battery — save/publish boundary', () => {
  it('D01: replayed publish and concurrent double-save each advance state exactly once', async () => {
    const blocks = [block('d01-hero', 'D01 ORIGINAL')]
    const { id } = await createDraft(blocks)

    const first = await save(id, 1, blocks, 'D01 PUBLISHED', true)
    expect(first.status).toBe(200)
    let doc = await stored(id)
    expect(doc.revision).toBe(2)
    expect(doc.publishedRevision).toBe(2)
    expect(doc.status).toBe('published')
    expect(doc.revisionHistory).toHaveLength(1)

    // Replay the identical publish request (same expectedRevision):
    // refused as stale, and the published state does not advance again.
    const replay = await save(id, 1, blocks, 'D01 PUBLISHED', true)
    expect(replay.status).toBe(409)
    doc = await stored(id)
    expect(doc.revision).toBe(2)
    expect(doc.publishedRevision).toBe(2)
    expect(doc.revisionHistory).toHaveLength(1)

    // Concurrent double-save on the same base revision: the write lock
    // serializes them; exactly one wins, exactly one revision is added.
    const [a, b] = await Promise.all([
      save(id, 2, blocks, 'D01 EDIT A'),
      save(id, 2, blocks, 'D01 EDIT B'),
    ])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    doc = await stored(id)
    expect(doc.revision).toBe(3)
    expect(doc.publishedRevision).toBe(2)
    expect(doc.revisionHistory).toHaveLength(2)
    const winner = a.status === 200 ? 'D01 EDIT A' : 'D01 EDIT B'
    const loser = a.status === 200 ? 'D01 EDIT B' : 'D01 EDIT A'
    expect(JSON.stringify(doc.blocks)).toContain(winner)
    expect(JSON.stringify(doc.blocks)).not.toContain(loser)
    // The losing edit is nowhere in history either — not silently kept,
    // not silently merged; its author holds it (409 + current returned).
    expect(JSON.stringify(doc.revisionHistory)).not.toContain(loser)
  })

  it('D02: a stale tab is refused with the current state, and its content lands nowhere', async () => {
    const blocks = [block('d02-hero', 'D02 ORIGINAL')]
    const { id } = await createDraft(blocks)
    const tabA = await save(id, 1, blocks, 'D02 TAB A SAVED')
    expect(tabA.status).toBe(200)

    const stale = await save(id, 1, blocks, 'D02 TAB B STALE')
    expect(stale.status).toBe(409)
    const body: any = await stale.json()
    expect(body.current.revision).toBe(2)
    expect(JSON.stringify(body.current.blocks)).toContain('D02 TAB A SAVED')

    const doc = await stored(id)
    expect(doc.revision).toBe(2)
    expect(JSON.stringify(doc.blocks)).toContain('D02 TAB A SAVED')
    expect(JSON.stringify(doc.blocks)).not.toContain('D02 TAB B STALE')
    expect(JSON.stringify(doc.revisionHistory)).not.toContain('D02 TAB B STALE')
  })

  it('D03: a save that fails validation changes nothing and releases the write lock', async () => {
    const blocks = [block('d03-hero', 'D03 ORIGINAL')]
    const { id } = await createDraft(blocks)

    const invalid = {
      ...layoutBody(id, 1, blocks, 'D03 INVALID'),
      blocks: [
        {
          id: 'd03-bogus',
          component: 'publisher.does-not-exist',
          componentVersion: 1,
          props: {},
        },
      ],
    }
    const failed = await patch(id, { layout: invalid, publish: false, expectedRevision: 1 })
    expect(failed.status).toBe(422)
    let doc = await stored(id)
    expect(doc.revision).toBe(1)
    expect(JSON.stringify(doc.blocks)).toContain('D03 ORIGINAL')

    // The lock was released and no partial state was kept: a valid
    // retry on the same base revision succeeds immediately.
    const retry = await save(id, 1, blocks, 'D03 RETRIED')
    expect(retry.status).toBe(200)
    doc = await stored(id)
    expect(doc.revision).toBe(2)
    expect(JSON.stringify(doc.blocks)).toContain('D03 RETRIED')
  })

  it('D04: forged, missing, and revoked sessions cannot write', async () => {
    const blocks = [block('d04-hero', 'D04 ORIGINAL')]
    const { id } = await createDraft(blocks)
    const attempt = {
      layout: layoutBody(id, 1, blocks, 'D04 FORGED'),
      publish: false,
      expectedRevision: 1,
    }

    const forged = await patch(id, attempt, { cookie: 'renegade-passkey=forged-token-value' })
    expect(forged.status).toBe(401)
    const anon = await patch(id, attempt, { cookie: '' })
    expect(anon.status).toBe(401)

    // A real session whose server-side row is revoked mid-edit.
    const second = await createPasskeySession(
      { id: userId, email: `ce04-owner-${suffix}@renegade.test` },
      loadConfig().payloadSecret,
      async (sid, expiresAt) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
          [sid, userId, expiresAt],
        )
      },
    )
    await payload.db.pool.query('UPDATE admin_sessions SET revoked_at = now() WHERE id=$1', [
      second.sessionId,
    ])
    const revoked = await patch(id, attempt, { cookie: `renegade-passkey=${second.token}` })
    expect(revoked.status).toBe(401)
    await payload.db.pool.query('DELETE FROM admin_sessions WHERE id=$1', [second.sessionId])

    const doc = await stored(id)
    expect(doc.revision).toBe(1)
    expect(JSON.stringify(doc.blocks)).toContain('D04 ORIGINAL')
    expect(JSON.stringify(doc.blocks)).not.toContain('D04 FORGED')
  })

  it('D05: interrupted publishes leave the old published state whole; a later publish is complete', async () => {
    const blocks = [block('d05-hero', 'D05 V1 LIVE')]
    const { id } = await createDraft(blocks)
    const published = await save(id, 1, blocks, 'D05 V1 LIVE', true)
    expect(published.status).toBe(200)

    // Newer draft saved but not published: public resolution still
    // serves the published revision's snapshot.
    const drafted = await save(id, 2, blocks, 'D05 V2 DRAFT')
    expect(drafted.status).toBe(200)
    let doc = await stored(id)
    expect(doc.publishedRevision).toBe(2)
    const history = doc.revisionHistory as { revision: number; blocks: LayoutBlock[] }[]
    const liveEntry = history.find((entry) => entry.revision === doc.publishedRevision)
    expect(liveEntry).toBeDefined()
    expect(JSON.stringify(liveEntry?.blocks)).toContain('D05 V1 LIVE')
    expect(JSON.stringify(liveEntry?.blocks)).not.toContain('D05 V2 DRAFT')

    // A publish request whose body never parses (severed upload):
    // the handler dies before the lock; state is untouched.
    await expect(
      patch(
        id,
        { layout: layoutBody(id, 3, blocks, 'D05 V2 LIVE'), publish: true, expectedRevision: 3 },
        { malformed: true },
      ),
    ).rejects.toThrow()
    doc = await stored(id)
    expect(doc.revision).toBe(3)
    expect(doc.publishedRevision).toBe(2)

    // A publish refused at validation (unknown component smuggled in):
    // published state still whole at the old revision.
    const badPublish = await patch(id, {
      layout: {
        ...layoutBody(id, 3, blocks, 'D05 V2 LIVE'),
        blocks: [{ id: 'x', component: 'publisher.nope', componentVersion: 1, props: {} }],
      },
      publish: true,
      expectedRevision: 3,
    })
    expect(badPublish.status).toBe(422)
    doc = await stored(id)
    expect(doc.publishedRevision).toBe(2)

    // The real publish then lands completely: one new revision, the
    // published pointer on it, and the snapshot resolvable.
    const real = await save(id, 3, blocks, 'D05 V2 LIVE', true)
    expect(real.status).toBe(200)
    doc = await stored(id)
    expect(doc.revision).toBe(4)
    expect(doc.publishedRevision).toBe(4)
    const newLive = (doc.revisionHistory as { revision: number; blocks: LayoutBlock[] }[]).find(
      (entry) => entry.revision === 4,
    )
    expect(JSON.stringify(newLive?.blocks)).toContain('D05 V2 LIVE')
  })

  it('D06: oversized bodies are refused before parsing; boundary layouts cannot corrupt state', async () => {
    const blocks = [block('d06-hero', 'D06 ORIGINAL')]
    const { id } = await createDraft(blocks)

    const oversized = await patch(
      id,
      { layout: layoutBody(id, 1, blocks, 'D06 HUGE'), publish: false, expectedRevision: 1 },
      { contentLength: 300_000 },
    )
    expect(oversized.status).toBe(413)
    let doc = await stored(id)
    expect(doc.revision).toBe(1)

    // A genuinely huge payload (long-string attack) that parses but
    // exceeds the stored-layout sanity of the editor: validation must
    // refuse or store it whole — never truncate silently. A 200 KB
    // title inside the 256 KB transport cap is stored whole or 422'd;
    // either outcome must leave revision accounting exact.
    const longTitle = 'L'.repeat(200_000)
    const huge = await save(id, 1, blocks, longTitle)
    doc = await stored(id)
    if (huge.status === 200) {
      expect(doc.revision).toBe(2)
      expect(JSON.stringify(doc.blocks)).toContain(longTitle)
    } else {
      expect(huge.status).toBe(422)
      expect(doc.revision).toBe(1)
      expect(JSON.stringify(doc.blocks)).toContain('D06 ORIGINAL')
    }

    // Cyclic interaction targets (PX-06 negative class) at the API
    // boundary: the save is accepted only if rendering stays safe.
    const cyclic: LayoutBlock[] = [
      block('cyc-a', 'CYCLE A', {
        interactions: [
          { trigger: 'click', action: 'toggle', target: 'cyc-b', recipe: 'fade-in' },
        ] as never,
      }),
      block('cyc-b', 'CYCLE B', {
        interactions: [
          { trigger: 'click', action: 'toggle', target: 'cyc-a', recipe: 'fade-in' },
        ] as never,
      }),
    ]
    const base = doc.revision as number
    const cycRes = await save(id, base, cyclic, 'CYCLE A')
    const after = await stored(id)
    if (cycRes.status === 200) {
      const html = renderToStaticMarkup(
        renderLayout({ ...layoutBody(id, after.revision, after.blocks, 'CYCLE A') }, 'all'),
      )
      expect(html).toContain('CYCLE A')
      expect(html).toContain('CYCLE B')
    } else {
      expect(cycRes.status).toBe(422)
      expect(after.revision).toBe(base)
    }
  })

  it('D08: deleting a pattern source and a media asset under a live page degrades, never crashes', async () => {
    const media: any = await payload.create({
      collection: 'media-assets',
      data: {
        site: siteId,
        title: `CE-04 media ${suffix}`,
        kind: 'image',
        description: 'battery fixture',
        storageProvider: 'local',
        altText: 'battery',
      },
      overrideAccess: true,
    } as never)

    const patternBlocks = [block('pat-child', 'PATTERN CHILD CONTENT')]
    const pattern: any = await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        path: `/ce04-pattern-${suffix}`,
        name: 'CE-04 pattern',
        themeId: 'neutral-starter',
        surface: 'pattern',
        slot: 'main',
        layoutVersion: 1,
        status: 'published',
        visibility: 'public',
        blocks: patternBlocks,
        unknownBlocks: [],
        revision: 1,
        publishedRevision: 1,
        revisionHistory: [
          { revision: 1, blocks: patternBlocks, savedAt: new Date().toISOString() },
        ],
      },
      overrideAccess: true,
    } as never)

    const pageBlocks: LayoutBlock[] = [
      block('d08-hero', 'D08 OWN HERO'),
      {
        id: 'd08-pattern',
        component: 'publisher.pattern',
        componentVersion: 1,
        props: {
          patternId: String(pattern.id),
          patternName: 'CE-04 pattern',
          patternVersion: 1,
          mode: 'linked',
        },
      } as LayoutBlock,
      {
        id: 'd08-image',
        component: 'publisher.image',
        componentVersion: 1,
        props: {
          title: 'D08 image',
          alignment: 'left',
          spacing: 'normal',
          variant: 'default',
          media: { id: String(media.id), siteId, label: 'CE-04 media', href: `/media/${media.id}` },
        },
      } as LayoutBlock,
    ]
    const page: any = await payload.create({
      collection: 'page-layouts',
      data: {
        site: siteId,
        path: `/ce04-d08-${suffix}`,
        themeId: 'neutral-starter',
        surface: 'page',
        slot: 'main',
        layoutVersion: 1,
        status: 'published',
        visibility: 'public',
        blocks: pageBlocks,
        unknownBlocks: [],
        revision: 1,
        publishedRevision: 1,
        revisionHistory: [{ revision: 1, blocks: pageBlocks, savedAt: new Date().toISOString() }],
      },
      overrideAccess: true,
    } as never)

    const before: any = await payload.findByID({
      collection: 'page-layouts',
      id: page.id,
      depth: 0,
      overrideAccess: true,
    })
    const hydratedBefore = await hydratePublicLayoutRecord(payload, before)
    expect(JSON.stringify(hydratedBefore)).toContain('PATTERN CHILD CONTENT')
    expect(JSON.stringify(hydratedBefore)).toContain('D08 OWN HERO')

    // The destructive acts: pattern source retired, media deleted —
    // while the page stays published.
    await payload.delete({ collection: 'page-layouts', id: pattern.id, overrideAccess: true })
    await payload.delete({ collection: 'media-assets', id: media.id, overrideAccess: true })

    const after: any = await payload.findByID({
      collection: 'page-layouts',
      id: page.id,
      depth: 0,
      overrideAccess: true,
    })
    // The published record itself is untouched by the deletions.
    expect(after.publishedRevision).toBe(1)
    expect(after.revisionHistory).toHaveLength(1)

    // Public hydration must degrade: no throw, own content survives,
    // the dead pattern's content is gone rather than fabricated, and
    // the pattern block carries its explicit unavailable reason.
    const hydratedAfter = await hydratePublicLayoutRecord(payload, after)
    const afterJson = JSON.stringify(hydratedAfter)
    expect(afterJson).toContain('D08 OWN HERO')
    expect(afterJson).not.toContain('PATTERN CHILD CONTENT')
    expect(afterJson).toContain('The linked pattern is not available on this site.')

    // Rendering the hydrated public document (the real public path:
    // stored record -> hydration -> renderPresentation) must not
    // throw, and the page's own content survives the deletions.
    const document = (hydratedAfter as any).publishedPresentation
      ? ((hydratedAfter as any).publishedPresentation.document as never)
      : null
    expect(document).not.toBeNull()
    const html = renderToStaticMarkup(
      renderPresentation(document as never, resolveTheme('neutral-starter')),
    )
    expect(html).toContain('D08 OWN HERO')
    expect(html).not.toContain('PATTERN CHILD CONTENT')

    // CE04-01 FIXED (fix/ce04-battery-defects): publisher.image now
    // has a render-time composition resolver (resolveImageBlock), so
    // the deleted asset degrades to the explicit unavailable reason —
    // the same contract the pattern side above already honoured —
    // and the dead URL is never emitted.
    expect(html).not.toContain(`/media/${media.id}`)
    expect(html).toContain('The selected image is not available on this site.')
  })
})
