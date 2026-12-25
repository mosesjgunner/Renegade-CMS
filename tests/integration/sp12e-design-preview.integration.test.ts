import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import config from '@payload-config'
import { POST } from '../../src/app/(frontend)/api/layouts/[id]/design-preview/route'
import { PATCH } from '../../src/app/(frontend)/api/layouts/[id]/route'
import { POST as decide } from '../../src/app/(frontend)/api/layouts/[id]/conversion-review/route'
import { POST as rollback } from '../../src/app/(frontend)/api/layouts/[id]/rollback/route'
import { readConversionReview } from '@/modules/portability/legacy-migration/conversion-review'
import { readConversionBinding } from '@/modules/portability/legacy-migration/conversion-apply'
import { executeDatabaseStep } from '@/modules/releases/saga'
import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

const suffix = randomUUID().slice(0, 8)
const origin = `https://designer-${suffix}.example.test`
const source = readFileSync('tests/fixtures/designer-handoff/figma-synthetic.json', 'utf8')
let payload: Payload
let layoutId: string
let foreignLayoutId: string
let ownerCookie: string
let editorCookie: string
let memberId: string
let siteId: string
let origins: Record<string, string>

async function cookie(email: string, role: 'owner' | 'staff', member?: string) {
  const user = await payload.create({
    collection: 'users',
    data: { email, role, ...(member ? { member } : { isGlobalOwner: true }) },
    overrideAccess: true,
    context: { skipEnrollmentToken: true, seeding: true },
  } as never)
  const session = await createPasskeySession(
    { id: String(user.id), email },
    loadConfig().payloadSecret,
    async (id, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [id, user.id, expiresAt],
      )
    },
  )
  return `renegade-passkey=${session.token}`
}

async function request(
  id: string,
  body = source,
  auth = ownerCookie,
  from = origin,
  revision = '1',
  extra = '',
) {
  return POST(
    new Request(
      `${origin}/api/layouts/${id}/design-preview?frameId=1:0&revision=${revision}${extra}`,
      {
        method: 'POST',
        headers: {
          host: new URL(origin).host,
          origin: from,
          cookie: auth,
          'content-type': 'application/json',
        },
        body,
      },
    ),
    { params: Promise.resolve({ id }) },
  )
}

beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  payload = await getPayload({ config })
  const createSite = (label: string) =>
    payload.create({
      collection: 'sites',
      data: { name: label, slug: `${label}-${suffix}`, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
  siteId = String((await createSite('designer-a')).id)
  const foreignSite = String((await createSite('designer-b')).id)
  const settings = await payload.findGlobal({ slug: 'site-settings', overrideAccess: true })
  origins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...origins, [siteId]: origin } },
    overrideAccess: true,
  })
  const createLayout = (site: string) =>
    payload.create({
      collection: 'page-layouts',
      data: {
        site,
        path: `/designer-${suffix}`,
        themeId: 'neutral-starter',
        surface: 'page',
        slot: 'main',
        status: 'draft',
        layoutVersion: 1,
        blocks: [],
        unknownBlocks: [],
        revision: 1,
        revisionHistory: [],
      },
      overrideAccess: true,
    } as never)
  layoutId = String((await createLayout(siteId)).id)
  foreignLayoutId = String((await createLayout(foreignSite)).id)
  ownerCookie = await cookie(`designer-owner-${suffix}@example.test`, 'owner')
  const member = await payload.create({
    collection: 'members',
    data: {
      displayName: 'Designer editor',
      email: `designer-editor-${suffix}@example.test`,
      status: 'active',
    },
    overrideAccess: true,
  } as never)
  memberId = String(member.id)
  await payload.create({
    collection: 'member-site-roles',
    data: { member: memberId, site: siteId, role: 'contributor' },
    overrideAccess: true,
  } as never)
  editorCookie = await cookie(`designer-editor-${suffix}@example.test`, 'staff', memberId)
}, 120_000)

afterAll(async () => {
  if (payload && origins)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: origins },
      overrideAccess: true,
    })
})

describe('SP-12E actual local designer preview route', () => {
  it('returns a deterministic scoped native preview without touching the stored draft', async () => {
    const before = await payload.findByID({
      collection: 'page-layouts',
      id: layoutId,
      overrideAccess: true,
    })
    const response = await request(layoutId)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const result = await response.json()
    expect(result).toMatchObject({
      layoutId,
      baseRevision: 1,
      preview: {
        layout: {
          siteId,
          blocks: [{ component: 'publisher.stack' }, { component: 'publisher.flex' }],
        },
      },
    })
    expect(await (await request(layoutId)).json()).toEqual(result)
    expect(
      await payload.findByID({ collection: 'page-layouts', id: layoutId, overrideAccess: true }),
    ).toEqual(before)
  })

  it('rejects anonymous, foreign origin, wrong-site staff, missing content-edit and stale revision', async () => {
    expect((await request(layoutId, source, '')).status).toBe(403)
    expect((await request(layoutId, source, ownerCookie, 'https://attacker.test')).status).toBe(403)
    expect((await request(foreignLayoutId, source, editorCookie)).status).toBe(403)
    expect((await request(layoutId, source, editorCookie)).status).toBe(403)
    expect((await request(layoutId, source, ownerCookie, origin, '2')).status).toBe(409)
    await payload.create({
      collection: 'team-memberships',
      data: {
        scopeKind: 'site',
        site: siteId,
        member: memberId,
        role: 'editor',
        status: 'active',
        grants: [],
      },
      overrideAccess: true,
    } as never)
    expect((await request(layoutId, source, editorCookie)).status).toBe(200)
    expect((await request(foreignLayoutId, source, editorCookie)).status).toBe(403)
  })

  it('rejects malformed or oversized uploads using bounded body streaming', async () => {
    expect((await request(layoutId, '{')).status).toBe(422)
    expect((await request(layoutId, ' '.repeat(1_048_577))).status).toBe(413)
  })
})

describe('SP-12E reviewed apply and native revision rollback', () => {
  it('requires the exact preview receipt, preserves the published snapshot and authored blocks, then rolls back without stale review', async () => {
    const authored = {
      id: 'independent-local',
      component: 'publisher.rich-content',
      componentVersion: 1,
      props: {
        title: 'Existing local content',
        body: 'Keep my original work.',
        spacing: 'normal',
        variant: 'default',
        alignment: 'left',
      },
    }
    const original = await payload.update({
      collection: 'page-layouts',
      id: layoutId,
      overrideAccess: true,
      context: { publishPresentation: true },
      data: { blocks: [authored], status: 'published' },
    })
    const preview = await (await request(layoutId)).json()
    const applyQuery = `&mode=apply&reviewedHash=${preview.preview.source.sha256}&receipt=${preview.receipt}`
    expect(
      (await request(layoutId, source + ' ', ownerCookie, origin, '1', applyQuery)).status,
    ).toBe(409)
    expect((await request(layoutId, source, editorCookie, origin, '1', applyQuery)).status).toBe(
      409,
    )
    expect((await request(layoutId, source, ownerCookie, origin, '1', '&mode=apply')).status).toBe(
      400,
    )
    const result = await request(layoutId, source, ownerCookie, origin, '1', applyQuery)
    expect(result.status, await result.clone().text()).toBe(200)
    const applied = await result.json()
    expect(applied.applied).toBe(true)
    expect(applied.layout.revision).toBe(2)
    expect(applied.layout.publishedPresentation).toEqual(original.publishedPresentation)
    expect(applied.layout.blocks[0]).toMatchObject(authored)
    expect(applied.layout.blocks).toHaveLength(3)
    const binding = readConversionBinding(applied.layout)!
    expect(binding.regions).toHaveLength(2)
    expect(new Set(binding.regions.flatMap((r) => r.targetIds)).size).toBe(2)
    const review = readConversionReview(applied.layout)!
    expect(review.items).toHaveLength(13)
    expect(review.blockers.length).toBeGreaterThan(0)
    expect(JSON.stringify(applied.layout.revisionHistory)).not.toContain('fixture-image-reference')
    expect((await request(layoutId, source, ownerCookie, origin, '1', applyQuery)).status).toBe(409)
    const fresh = await (await request(layoutId, source, ownerCookie, origin, '2')).json()
    const retry = await request(
      layoutId,
      source,
      ownerCookie,
      origin,
      '2',
      `&mode=apply&reviewedHash=${fresh.preview.source.sha256}&receipt=${fresh.receipt}`,
    )
    expect((await retry.json()).applied).toBe(false)
    const routeReq = (name: string, method: string, body: unknown) =>
      new Request(`${origin}/api/layouts/${layoutId}${name}`, {
        method,
        headers: {
          host: new URL(origin).host,
          origin,
          cookie: ownerCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    const args = { params: Promise.resolve({ id: layoutId }) }
    const publish = await PATCH(
      routeReq('', 'PATCH', {
        layout: { ...applied.layout, siteId, version: 1 },
        publish: true,
        expectedRevision: 2,
      }),
      args,
    )
    expect(publish.status, await publish.clone().text()).toBe(422)
    expect(
      (
        await rollback(
          routeReq('/rollback', 'POST', { targetRevision: 2, expectedRevision: 2, publish: true }),
          args,
        )
      ).status,
    ).toBe(422)
    const restore = await rollback(
      routeReq('/rollback', 'POST', { targetRevision: 1, expectedRevision: 2, publish: false }),
      args,
    )
    expect(restore.status, await restore.clone().text()).toBe(200)
    const restored = (await restore.json()).layout
    expect(restored.revision).toBe(3)
    expect(restored.blocks).toEqual(original.blocks)
    expect(restored.publishedPresentation).toEqual(original.publishedPresentation)
    expect(readConversionBinding(restored)).toBeNull()
    expect(readConversionReview(restored)).toBeNull()
  }, 60_000)
  it('allows reviewed same-frame revisions and refuses a changed source over locally edited native blocks', async () => {
    const get = () =>
      payload.findByID({ collection: 'page-layouts', id: layoutId, overrideAccess: true })
    const apply = async (file: string, sameSource = false) => {
      const state = await get()
      const rev = String(state.revision)
      const pre = await (await request(layoutId, file, ownerCookie, origin, rev)).json()
      return request(
        layoutId,
        file,
        ownerCookie,
        origin,
        rev,
        `&mode=apply&reviewedHash=${pre.preview.source.sha256}&receipt=${pre.receipt}&sameSource=${sameSource}`,
      )
    }
    expect((await apply(source)).status).toBe(200)
    let row = await get()
    const item = readConversionReview(row)!.blockers.find((b) => b.outcome === 'approximated')!
    const decision = (hash: string) =>
      decide(
        new Request(`${origin}/api/layouts/${layoutId}/conversion-review`, {
          method: 'POST',
          headers: {
            host: new URL(origin).host,
            origin,
            cookie: ownerCookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            location: item.location,
            decision: 'accepted',
            expectedSourceHash: hash,
          }),
        }),
        { params: Promise.resolve({ id: layoutId }) },
      )
    expect((await decision('stale-hash')).status).toBe(422)
    expect((await decision(item.sourceHash)).status).toBe(200)
    const changed = source
      .replace('fixture-revision-1', 'fixture-revision-2')
      .replace('Make your site yours', 'New source heading')
    expect((await apply(changed)).status).toBe(409)
    const updated = await apply(changed, true)
    expect(updated.status, await updated.clone().text()).toBe(200)
    row = await get()
    expect(row.blocks).toHaveLength(3)
    expect(JSON.stringify(row.blocks)).toContain('New source heading')
    for (const blocker of readConversionReview(row)!.blockers) {
      const response = await decide(
        new Request(`${origin}/api/layouts/${layoutId}/conversion-review`, {
          method: 'POST',
          headers: {
            host: new URL(origin).host,
            origin,
            cookie: ownerCookie,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            location: blocker.location,
            decision: 'accepted',
            expectedSourceHash: blocker.sourceHash,
          }),
        }),
        { params: Promise.resolve({ id: layoutId }) },
      )
      expect(response.status, await response.clone().text()).toBe(200)
    }
    row = await get()
    expect(readConversionReview(row)?.publishable).toBe(true)
    const published = await PATCH(
      new Request(`${origin}/api/layouts/${layoutId}`, {
        method: 'PATCH',
        headers: {
          host: new URL(origin).host,
          origin,
          cookie: ownerCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          layout: { ...row, siteId, version: 1 },
          publish: true,
          expectedRevision: row.revision,
        }),
      }),
      { params: Promise.resolve({ id: layoutId }) },
    )
    expect(published.status, await published.clone().text()).toBe(200)
    row = await get()
    expect(JSON.stringify(row.publishedPresentation)).toContain('New source heading')
    const blocks = structuredClone(row.blocks) as Array<{
      id: string
      props: Record<string, unknown>
    }>
    const imported = blocks.find((b) => b.id.startsWith('figma-'))!
    imported.props.title = 'My local edit'
    blocks.filter((b) => b.id.startsWith('figma-'))[1].props.title = 'My other local edit'
    await payload.update({
      collection: 'page-layouts',
      id: layoutId,
      overrideAccess: true,
      context: { publishPresentation: false },
      data: { blocks, revision: Number(row.revision) + 1 },
    } as never)
    const before = await get()
    const third = changed
      .replace('fixture-revision-2', 'fixture-revision-3')
      .replace('New source heading', 'Another source heading')
    const conflict = await apply(third, true)
    expect(conflict.status).toBe(409)
    const offered = await conflict.json()
    expect(offered).toMatchObject({
      conflicts: expect.arrayContaining([
        expect.objectContaining({ kind: 'local-edit-source-changed' }),
      ]),
    })
    expect(await get()).toEqual(before)
    expect(offered.conflicts).toHaveLength(2)
    const rev = String(before.revision)
    const preview = await (await request(layoutId, third, ownerCookie, origin, rev)).json()
    const resolveQuery = `&mode=resolve&reviewedHash=${preview.preview.source.sha256}&receipt=${preview.receipt}&sameSource=true`
    const choices = [
      [offered.conflicts[0].location, 'keep-local'],
      [offered.conflicts[1].location, 'accept-source'],
    ]
    const resolve = (receipt: string, selected: unknown) =>
      request(
        layoutId,
        JSON.stringify({ source: third, receipt, choices: selected }),
        ownerCookie,
        origin,
        rev,
        resolveQuery,
      )
    expect((await resolve('0'.repeat(64), choices)).status).toBe(409)
    expect((await resolve(offered.conflictReceipt, [choices[0]])).status).toBe(409)
    expect((await resolve(offered.conflictReceipt, [choices[0], choices[0]])).status).toBe(409)
    expect(
      (await resolve(offered.conflictReceipt, [choices[0], ['figma:unknown', 'accept-source']]))
        .status,
    ).toBe(409)
    expect(await get()).toEqual(before)
    // An ordinary native edit does not necessarily increment revision.
    const staleBlocks = structuredClone(blocks)
    staleBlocks[0].props.title = 'Changed since review'
    await payload.update({
      collection: 'page-layouts',
      id: layoutId,
      overrideAccess: true,
      context: { publishPresentation: false },
      data: { blocks: staleBlocks },
    } as never)
    expect((await resolve(offered.conflictReceipt, choices)).status).toBe(409)
    const nextConflict = await apply(third, true)
    expect(nextConflict.status).toBe(409)
    const freshConflict = await nextConflict.json()
    const appliedResolution = await resolve(freshConflict.conflictReceipt, choices)
    expect(appliedResolution.status, await appliedResolution.clone().text()).toBe(200)
    const after = (await appliedResolution.json()).layout
    expect(after.revision).toBe(Number(rev) + 1)
    expect(after.blocks[0].props.title).toBe('Changed since review')
    expect(after.blocks.find((b: { id: string }) => b.id === imported.id).props.title).toBe(
      'My local edit',
    )
    expect(JSON.stringify(after.blocks)).not.toContain('My other local edit')
    expect(after.publishedPresentation).toEqual(before.publishedPresentation)
    expect(after.revisionHistory.at(-1).conflictResolutions).toEqual(choices)
    expect((await resolve(freshConflict.conflictReceipt, choices)).status).toBe(409)
  }, 60_000)
})

describe('SP-12E canonical publication authority', () => {
  it('refuses native collection and coordinated release publication until review is complete', async () => {
    const row = await payload.create({
      collection: 'page-layouts',
      overrideAccess: true,
      data: {
        site: siteId,
        path: `/design-authority-${suffix}`,
        themeId: 'neutral-starter',
        status: 'published',
        blocks: [],
        revision: 1,
        publishedRevision: 1,
      },
    } as never)
    const id = String(row.id)
    const pre = await (await request(id)).json()
    const applied = await request(
      id,
      source,
      ownerCookie,
      origin,
      '1',
      `&mode=apply&reviewedHash=${pre.preview.source.sha256}&receipt=${pre.receipt}`,
    )
    expect(applied.status, await applied.clone().text()).toBe(200)
    const get = () => payload.findByID({ collection: 'page-layouts', id, overrideAccess: true })
    const before = await get()
    expect(readConversionReview(before)?.blockers.length).toBeGreaterThan(0)
    const { user } = await payload.auth({ headers: new Headers({ cookie: ownerCookie }) })
    expect(user).toBeTruthy()
    // Untrusted field input must not erase the review history or forge decisions.
    await payload.update({
      collection: 'page-layouts',
      id,
      user: user!,
      overrideAccess: false,
      data: { revisionHistory: [] },
    })
    expect((await get()).revisionHistory).toEqual(before.revisionHistory)
    await expect(
      payload.update({
        collection: 'page-layouts',
        id,
        user: user!,
        overrideAccess: false,
        data: { status: 'published', publishedRevision: before.revision, revisionHistory: [] },
      }),
    ).rejects.toThrow(/review/i)
    await expect(
      executeDatabaseStep(
        payload,
        { id: 'designer-release' },
        {
          targetType: 'page',
          targetId: id,
          pinnedRevisionSequence: before.revision,
        } as never,
        String(user!.id),
      ),
    ).rejects.toThrow(/review/i)
    const after = await get()
    expect(after.publishedPresentation).toEqual(before.publishedPresentation)
    expect(after.publishedRevision).toEqual(before.publishedRevision)
    expect(readConversionReview(after)?.publishable).toBe(false)
  }, 60_000)
})
