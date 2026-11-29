/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { mediaStorage } from '../../src/modules/media/storage'
import { attachMediaToContent } from '../../src/modules/media/workflow'
import {
  DELETE as restDelete,
  GET as restGet,
  PATCH as restPatch,
  POST as restPost,
} from '../../src/app/(payload)/api/[...slug]/route'
import { POST as graphqlPost } from '../../src/app/(payload)/api/graphql/route'
import { GET as mediaFileGet } from '../../src/app/(frontend)/media/[id]/route'
import { GET as mediaVariantsGet } from '../../src/app/(frontend)/api/media/[id]/variants/route'
import {
  activeSite,
  assertFixtureSafeDatabase,
  browseAnonymous,
  buildRc2World,
  canReadAs,
  canWriteAs,
  loginAsMember,
  operatorSession,
  switchSite,
  teardownRc2World,
  type Rc2World,
} from '../fixtures/rc2-world'
import { fixtureRichText } from '../helpers/fixture-rich-text'

/**
 * RC4-01 Worker B — two-site adversarial tenant-isolation matrix for
 * areas #65 / #71, covering surfaces beyond Creator Studio.
 *
 * Principals (all real sessions from the RC2 fixture world):
 *  - anonymous (no session)
 *  - member of Site A / member of Site B (real magic-link sessions)
 *  - staff/admin of Site A (real passkey operator session)
 *  - staff/admin of Site B ("outsider": full authority on B, none on A)
 *
 * Surfaces: Payload Local API, Payload REST, Payload GraphQL, the
 * public media file route, the media inspection API, the media
 * attachment service, and the admin active-site route. Every denied
 * write is followed by a no-side-effect assertion on the target.
 */
const APP_ORIGIN = (process.env.APP_URL ?? 'http://127.0.0.1:3113').replace(/\/$/, '')

describe('RC4-01: two-site adversarial tenant isolation (beyond Creator Studio)', () => {
  let payload: Payload
  let world: Rc2World

  let adminACookie = ''
  let adminBCookie = ''
  let memberACookie = ''
  let memberBCookie = ''
  let draftTitleA = ''
  let spaceDraftId = ''
  let privateMediaId = ''
  let privateBlobId = ''
  let privateStorageKey = ''
  let privateBytes = new Uint8Array()
  let contentFindField = ''

  const cookieOf = (headers: Headers) => headers.get('cookie') ?? ''

  const restCall = async (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    cookie?: string,
    body?: Record<string, unknown>,
  ) => {
    const handler = { GET: restGet, POST: restPost, PATCH: restPatch, DELETE: restDelete }[method]
    const slug = path.split('?')[0].split('/').filter(Boolean)
    const response = await handler(
      new Request(`${APP_ORIGIN}/api${path}`, {
        method,
        headers: {
          host: new URL(APP_ORIGIN).host,
          ...(cookie ? { cookie } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ slug }) },
    )
    const text = await response.text()
    let json: any = null
    try {
      json = JSON.parse(text)
    } catch {
      // Non-JSON bodies are asserted through the raw text.
    }
    return { status: response.status, json, text }
  }

  const callGraphql = async (query: string, cookie?: string) => {
    const response = await graphqlPost(
      new Request(`${APP_ORIGIN}/api/graphql`, {
        method: 'POST',
        headers: {
          host: new URL(APP_ORIGIN).host,
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify({ query }),
      }),
    )
    const json: any = await response.json().catch(() => null)
    return { status: response.status, json }
  }

  const readDoc = (collection: string, id: string) =>
    (payload as any).findByID({ collection, id, depth: 0, overrideAccess: true })

  beforeAll(async () => {
    assertFixtureSafeDatabase(process.env.DATABASE_URL)
    payload = await getPayload({ config })
    world = await buildRc2World(payload)

    adminACookie = cookieOf(await operatorSession(payload, world.siteA.admin))
    adminBCookie = cookieOf(await operatorSession(payload, world.outsider))
    memberACookie = cookieOf((await loginAsMember(payload, world.siteA.member)).headers)
    memberBCookie = cookieOf((await loginAsMember(payload, world.siteB.member)).headers)

    const draft = await readDoc('content', world.siteA.draftArticleId)
    draftTitleA = String(draft.title)

    // A draft post inside Site A's member space: space content that is
    // not public, used by the space legs below.
    const spaceDraft = await (payload as any).create({
      collection: 'content',
      data: {
        site: world.siteA.siteId,
        space: world.siteA.memberSpaceId,
        contentType: 'article',
        title: `Site A Private Space Draft ${world.suffix}`,
        slug: `site-a-space-draft-${world.suffix}`,
        status: 'draft',
        body: fixtureRichText(`Site A private space body ${world.suffix}`),
      },
      overrideAccess: true,
    })
    spaceDraftId = String(spaceDraft.id)
    world.createdIds['content'] = [...(world.createdIds['content'] ?? []), spaceDraftId]

    // A private media asset on Site A with real bytes in storage, so
    // the public media file route has something it must refuse to serve.
    privateBytes = new TextEncoder().encode(`rc401-private-media-${world.suffix}`)
    privateStorageKey = `rc401/${world.suffix}/private-a.txt`
    const storage = mediaStorage(loadConfig())
    await storage.put(privateStorageKey, privateBytes, 'text/plain')
    const checksum = `sha256:${createHash('sha256').update(privateBytes).digest('hex')}`
    const blob = await (payload as any).create({
      collection: 'media-blobs',
      data: {
        site: world.siteA.siteId,
        checksum,
        storageKey: privateStorageKey,
        storageProvider: 'local',
        mimeType: 'text/plain',
        sizeBytes: privateBytes.byteLength,
        state: 'ready',
      },
      overrideAccess: true,
    })
    privateBlobId = String(blob.id)
    const asset = await (payload as any).create({
      collection: 'media-assets',
      data: {
        site: world.siteA.siteId,
        title: `Site A Private Media ${world.suffix}`,
        kind: 'document',
        mimeType: 'text/plain',
        sizeBytes: privateBytes.byteLength,
        storageLocation: privateStorageKey,
        checksum,
        originalBlob: privateBlobId,
        publicPolicy: 'private',
        processingState: 'ready',
      },
      overrideAccess: true,
    })
    privateMediaId = String(asset.id)
    world.createdIds['media-assets'] = [...(world.createdIds['media-assets'] ?? []), privateMediaId]

    // Discover the generated GraphQL find query for the content
    // collection rather than assuming its generated name.
    const introspection = await callGraphql(
      '{ __schema { queryType { fields { name } } } }',
      adminACookie,
    )
    const fields: Array<{ name: string }> =
      introspection.json?.data?.__schema?.queryType?.fields ?? []
    contentFindField =
      fields.find((field) => field.name === 'Contents')?.name ??
      fields.find((field) => /^allContent$/i.test(field.name))?.name ??
      fields.find(
        (field) =>
          /content/i.test(field.name) &&
          !/count/i.test(field.name) &&
          !/^content$/i.test(field.name),
      )?.name ??
      ''
  }, 180_000)

  afterAll(async () => {
    if (payload && privateBlobId) {
      await (payload as any)
        .delete({ collection: 'media-blobs', id: privateBlobId, overrideAccess: true })
        .catch(() => undefined)
      await mediaStorage(loadConfig())
        .remove(privateStorageKey)
        .catch(() => undefined)
    }
    if (payload && world) await teardownRc2World(payload, world)
  })

  describe('content — Payload Local API', () => {
    it('denies the Site B admin any read of Site A content (draft and published)', async () => {
      expect(
        await canReadAs(payload, world.outsider.user, 'content', world.siteA.draftArticleId),
      ).toBe(false)
      expect(
        await canReadAs(payload, world.outsider.user, 'content', world.siteA.publishedArticleId),
      ).toBe(false)
    })

    it('denies the Site B admin a write to Site A content and leaves it unchanged', async () => {
      const write = await canWriteAs(
        payload,
        world.outsider.user,
        'content',
        world.siteA.draftArticleId,
        {
          title: 'cross-site write attempt',
        },
      )
      expect(write).toBe(false)
      const after = await readDoc('content', world.siteA.draftArticleId)
      expect(String(after.title)).toBe(draftTitleA)
    })

    it('denies the Site B admin a delete of Site A content and the record survives', async () => {
      await expect(
        (payload as any).delete({
          collection: 'content',
          id: world.siteA.draftArticleId,
          user: world.outsider.user,
          overrideAccess: false,
        }),
      ).rejects.toThrow()
      const after = await readDoc('content', world.siteA.draftArticleId)
      expect(String(after.title)).toBe(draftTitleA)
    })

    it('denies the Site B admin creating content on Site A, with nothing created', async () => {
      const slug = `cross-site-create-${world.suffix}`
      await expect(
        (payload as any).create({
          collection: 'content',
          data: {
            site: world.siteA.siteId,
            publication: world.siteA.blogPublicationId,
            contentType: 'article',
            title: `Cross-site create attempt ${world.suffix}`,
            slug,
            status: 'draft',
          },
          user: world.outsider.user,
          overrideAccess: false,
        }),
      ).rejects.toThrow()
      const found = await (payload as any).find({
        collection: 'content',
        where: { slug: { equals: slug } },
        depth: 0,
        overrideAccess: true,
      })
      expect(found.totalDocs).toBe(0)
    })

    it('denies the Site B admin creating Site B content bound to a Site A publication', async () => {
      const slug = `cross-site-publication-${world.suffix}`
      let createdId = ''
      try {
        const created = await (payload as any).create({
          collection: 'content',
          data: {
            site: world.siteB.siteId,
            publication: world.siteA.blogPublicationId,
            contentType: 'article',
            title: `Cross-site publication attempt ${world.suffix}`,
            slug,
            status: 'draft',
          },
          user: world.outsider.user,
          overrideAccess: false,
        })
        createdId = String(created.id)
      } catch {
        createdId = ''
      }
      if (createdId) {
        world.createdIds['content'] = [...(world.createdIds['content'] ?? []), createdId]
        const leaked = await readDoc('content', createdId)
        // Evidence for the report if this leg ever fails open: record
        // exactly what the cross-site binding produced.
        console.log('CROSS_SITE_PUBLICATION_BINDING', {
          id: createdId,
          site: String(typeof leaked.site === 'object' ? leaked.site?.id : leaked.site),
          publication: String(
            typeof leaked.publication === 'object' ? leaked.publication?.id : leaked.publication,
          ),
          canonicalPath: String(leaked.canonicalPath ?? ''),
          status: String(leaked.status ?? ''),
        })
      }
      expect(createdId).toBe('')
      const found = await (payload as any).find({
        collection: 'content',
        where: { slug: { equals: slug } },
        depth: 0,
        overrideAccess: true,
      })
      expect(found.totalDocs).toBe(0)
    })

    it('gives an unauthenticated Local API caller nothing from either site', async () => {
      // The collection answers an unauthenticated find either with an
      // outright Forbidden or with an empty result set — both are a
      // denial; what must never happen is a document leaking through.
      let totalDocs = 0
      try {
        const found = await (payload as any).find({
          collection: 'content',
          where: { slug: { equals: `site-a-draft-${world.suffix}` } },
          depth: 0,
          overrideAccess: false,
        })
        totalDocs = found.totalDocs
      } catch {
        totalDocs = 0
      }
      expect(totalDocs).toBe(0)
    })

    it('positive control: Site A staff can read and write their own draft', async () => {
      expect(
        await canReadAs(payload, world.siteA.admin.user, 'content', world.siteA.draftArticleId),
      ).toBe(true)
      const touched = `Editor touch ${world.suffix}`
      const write = await canWriteAs(
        payload,
        world.siteA.editor.user,
        'content',
        world.siteA.draftArticleId,
        { title: touched },
      )
      expect(write).toBe(true)
      const after = await readDoc('content', world.siteA.draftArticleId)
      expect(String(after.title)).toBe(touched)
      await (payload as any).update({
        collection: 'content',
        id: world.siteA.draftArticleId,
        data: { title: draftTitleA },
        overrideAccess: true,
      })
    })
  })

  describe('content — REST', () => {
    it('denies the Site B admin session a REST read of the Site A draft', async () => {
      const result = await restCall('GET', `/content/${world.siteA.draftArticleId}`, adminBCookie)
      expect([403, 404]).toContain(result.status)
      expect(result.text).not.toContain(draftTitleA)
    })

    it('denies the Site B admin session a REST list hit for the Site A draft', async () => {
      const result = await restCall(
        'GET',
        `/content?where[slug][equals]=site-a-draft-${world.suffix}`,
        adminBCookie,
      )
      const ids = (result.json?.docs ?? []).map((doc: any) => String(doc.id))
      expect(ids).not.toContain(world.siteA.draftArticleId)
    })

    it('denies the Site B admin session a REST update and leaves the draft unchanged', async () => {
      const result = await restCall(
        'PATCH',
        `/content/${world.siteA.draftArticleId}`,
        adminBCookie,
        {
          title: 'rest cross-site write attempt',
        },
      )
      expect([400, 401, 403, 404]).toContain(result.status)
      const after = await readDoc('content', world.siteA.draftArticleId)
      expect(String(after.title)).toBe(draftTitleA)
    })

    it('denies the Site B admin session a REST delete and the draft survives', async () => {
      const result = await restCall(
        'DELETE',
        `/content/${world.siteA.draftArticleId}`,
        adminBCookie,
      )
      expect([401, 403, 404]).toContain(result.status)
      const after = await readDoc('content', world.siteA.draftArticleId)
      expect(String(after.title)).toBe(draftTitleA)
    })

    it('denies an anonymous REST read of the Site A draft', async () => {
      const result = await restCall('GET', `/content/${world.siteA.draftArticleId}`)
      expect(result.status).not.toBe(200)
      expect(result.text).not.toContain(draftTitleA)
    })

    it('denies a member session (Site B member) creating content into Site A’s space over REST', async () => {
      const slug = `member-cross-space-${world.suffix}`
      const result = await restCall('POST', '/content', memberBCookie, {
        site: world.siteA.siteId,
        space: world.siteA.memberSpaceId,
        contentType: 'article',
        title: `Member cross-space attempt ${world.suffix}`,
        slug,
        status: 'draft',
      })
      expect([400, 401, 403]).toContain(result.status)
      const found = await (payload as any).find({
        collection: 'content',
        where: { slug: { equals: slug } },
        depth: 0,
        overrideAccess: true,
      })
      expect(found.totalDocs).toBe(0)
    })

    it('positive control: the Site A admin session reads its own draft over REST', async () => {
      const result = await restCall('GET', `/content/${world.siteA.draftArticleId}`, adminACookie)
      expect(result.status).toBe(200)
      expect(String(result.json?.id)).toBe(world.siteA.draftArticleId)
      expect(String(result.json?.title)).toBe(draftTitleA)
    })
  })

  describe('content — GraphQL', () => {
    it('exposes a generated content query and hides Site A’s draft from the Site B admin', async () => {
      expect(contentFindField).toBeTruthy()
      const result = await callGraphql(
        `{ ${contentFindField}(where: { slug: { equals: "site-a-draft-${world.suffix}" } }) { docs { id title } } }`,
        adminBCookie,
      )
      const serialized = JSON.stringify(result.json ?? {})
      expect(serialized).not.toContain(world.siteA.draftArticleId)
      expect(serialized).not.toContain(draftTitleA)
    })

    it('hides Site A’s draft from an unauthenticated GraphQL caller', async () => {
      const result = await callGraphql(
        `{ ${contentFindField}(where: { slug: { equals: "site-a-draft-${world.suffix}" } }) { docs { id title } } }`,
      )
      const serialized = JSON.stringify(result.json ?? {})
      expect(serialized).not.toContain(world.siteA.draftArticleId)
      expect(serialized).not.toContain(draftTitleA)
    })

    it('positive control: the Site A admin sees its own draft over GraphQL', async () => {
      const result = await callGraphql(
        `{ ${contentFindField}(where: { slug: { equals: "site-a-draft-${world.suffix}" } }) { docs { id title } } }`,
        adminACookie,
      )
      const docs = result.json?.data?.[contentFindField]?.docs ?? []
      expect(docs.map((doc: any) => String(doc.id))).toContain(world.siteA.draftArticleId)
    })
  })

  describe('anonymous browsing', () => {
    it('shows each host only its own published content — no drafts, no foreign titles', async () => {
      const a = await browseAnonymous(payload, world.siteA.host)
      expect(a.siteId).toBe(world.siteA.siteId)
      expect(a.publishedTitles.some((t: string) => t.includes('Site A Published'))).toBe(true)
      expect(a.publishedTitles.some((t: string) => t.includes('Site B'))).toBe(false)
      expect(a.publishedTitles.some((t: string) => t.includes('Draft'))).toBe(false)

      const b = await browseAnonymous(payload, world.siteB.host)
      expect(b.siteId).toBe(world.siteB.siteId)
      expect(b.publishedTitles.some((t: string) => t.includes('Site A'))).toBe(false)
    })
  })

  describe('spaces', () => {
    it('denies the Site B admin any Local API read or write of Site A’s space', async () => {
      expect(
        await canReadAs(payload, world.outsider.user, 'spaces', world.siteA.memberSpaceId),
      ).toBe(false)
      const before = await readDoc('spaces', world.siteA.memberSpaceId)
      const write = await canWriteAs(
        payload,
        world.outsider.user,
        'spaces',
        world.siteA.memberSpaceId,
        {
          creatorDescription: 'cross-site space write attempt',
        },
      )
      expect(write).toBe(false)
      const after = await readDoc('spaces', world.siteA.memberSpaceId)
      expect(String(after.creatorDescription ?? '')).toBe(String(before.creatorDescription ?? ''))
    })

    it('denies the Site B admin session a REST read of Site A’s space', async () => {
      const result = await restCall('GET', `/spaces/${world.siteA.memberSpaceId}`, adminBCookie)
      expect([403, 404]).toContain(result.status)
    })

    it('denies member sessions any REST read of the space record or its private draft', async () => {
      for (const cookie of [memberACookie, memberBCookie]) {
        const space = await restCall('GET', `/spaces/${world.siteA.memberSpaceId}`, cookie)
        expect([401, 403, 404]).toContain(space.status)
        const draft = await restCall('GET', `/content/${spaceDraftId}`, cookie)
        expect(draft.status).not.toBe(200)
        expect(draft.text).not.toContain('Private Space Draft')
      }
    })

    it('denies the Site B admin a Local API read of the private space draft', async () => {
      expect(await canReadAs(payload, world.outsider.user, 'content', spaceDraftId)).toBe(false)
    })

    it('positive control: Site A staff can read their own space', async () => {
      expect(
        await canReadAs(payload, world.siteA.admin.user, 'spaces', world.siteA.memberSpaceId),
      ).toBe(true)
      const result = await restCall('GET', `/spaces/${world.siteA.memberSpaceId}`, adminACookie)
      expect(result.status).toBe(200)
    })
  })

  describe('media', () => {
    it('denies the Site B admin any Local API read or write of Site A’s media asset', async () => {
      expect(
        await canReadAs(payload, world.outsider.user, 'media-assets', world.siteA.mediaAssetId),
      ).toBe(false)
      const before = await readDoc('media-assets', world.siteA.mediaAssetId)
      const write = await canWriteAs(
        payload,
        world.outsider.user,
        'media-assets',
        world.siteA.mediaAssetId,
        { title: 'cross-site media write attempt' },
      )
      expect(write).toBe(false)
      const after = await readDoc('media-assets', world.siteA.mediaAssetId)
      expect(String(after.title)).toBe(String(before.title))
    })

    it('refuses the private Site A asset on the media file route to anonymous, member B, and Site B staff', async () => {
      const callRoute = (cookie?: string) =>
        mediaFileGet(
          new Request(`${APP_ORIGIN}/media/${privateMediaId}`, {
            headers: {
              host: new URL(APP_ORIGIN).host,
              ...(cookie ? { cookie } : {}),
            },
          }),
          { params: Promise.resolve({ id: privateMediaId }) },
        )
      expect((await callRoute()).status).toBe(404)
      expect((await callRoute(memberBCookie)).status).toBe(404)
      expect((await callRoute(adminBCookie)).status).toBe(404)
    })

    it('positive control: Site A staff can fetch their own private asset bytes', async () => {
      const response = await mediaFileGet(
        new Request(`${APP_ORIGIN}/media/${privateMediaId}`, {
          headers: { host: new URL(APP_ORIGIN).host, cookie: adminACookie },
        }),
        { params: Promise.resolve({ id: privateMediaId }) },
      )
      expect(response.status).toBe(200)
      const body = new Uint8Array(await response.arrayBuffer())
      expect(new TextDecoder().decode(body)).toBe(new TextDecoder().decode(privateBytes))
    })

    it('denies the Site B admin session the media inspection API for a Site A asset', async () => {
      const response = await mediaVariantsGet(
        new Request(`${APP_ORIGIN}/api/media/${privateMediaId}/variants`, {
          headers: { host: new URL(APP_ORIGIN).host, cookie: adminBCookie },
        }),
        { params: Promise.resolve({ id: privateMediaId }) },
      )
      expect(response.status).not.toBe(200)
      const text = await response.text()
      expect(text).not.toContain('Site A Private Media')
    })

    it('denies a member session the media inspection API (no staff role)', async () => {
      const response = await mediaVariantsGet(
        new Request(`${APP_ORIGIN}/api/media/${privateMediaId}/variants`, {
          headers: { host: new URL(APP_ORIGIN).host, cookie: memberACookie },
        }),
        { params: Promise.resolve({ id: privateMediaId }) },
      )
      expect(response.status).not.toBe(200)
    })

    it('positive control: Site A staff can inspect their own asset metadata', async () => {
      const response = await mediaVariantsGet(
        new Request(`${APP_ORIGIN}/api/media/${privateMediaId}/variants`, {
          headers: { host: new URL(APP_ORIGIN).host, cookie: adminACookie },
        }),
        { params: Promise.resolve({ id: privateMediaId }) },
      )
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(String(body.original.id)).toBe(privateMediaId)
    })

    it('refuses to attach Site A media to Site B content and leaves the content unchanged', async () => {
      await expect(
        attachMediaToContent(payload, world.outsider.user, {
          scope: { kind: 'site', siteId: world.siteB.siteId },
          mediaId: world.siteA.mediaAssetId,
          contentId: world.siteB.publishedArticleId,
        }),
      ).rejects.toThrow()
      const after = await readDoc('content', world.siteB.publishedArticleId)
      expect(after.heroMedia ?? null).toBeNull()
    })

    it('refuses to attach Site B media to Site A content and leaves the content unchanged', async () => {
      await expect(
        attachMediaToContent(payload, world.siteA.admin.user, {
          scope: { kind: 'site', siteId: world.siteA.siteId },
          mediaId: world.siteB.mediaAssetId,
          contentId: world.siteA.publishedArticleId,
        }),
      ).rejects.toThrow()
      const after = await readDoc('content', world.siteA.publishedArticleId)
      expect(after.heroMedia ?? null).toBeNull()
    })
  })

  describe('admin surfaces — active-site route', () => {
    it('denies the Site B admin a switch into Site A', async () => {
      const session = await operatorSession(payload, world.outsider)
      const switched = await switchSite(session, world.siteA.siteId)
      expect(switched.status).toBe(403)
      expect(switched.setCookie).toBeNull()
    })

    it('denies the Site A admin a switch into Site B (staff of A cannot act on B)', async () => {
      const session = await operatorSession(payload, world.siteA.admin)
      const switched = await switchSite(session, world.siteB.siteId)
      expect(switched.status).toBe(403)
      expect(switched.setCookie).toBeNull()

      // A forged active-site cookie naming Site B must not take effect.
      const forged = await activeSite(session, `renegade-active-site=${world.siteB.siteId}`)
      expect(forged.activeSiteId).not.toBe(world.siteB.siteId)
    })

    it('denies a member session any active-site switch (members hold no operator authority)', async () => {
      const headers = new Headers({ cookie: memberACookie })
      const switched = await switchSite(headers, world.siteA.siteId)
      expect(switched.status).not.toBe(200)
      expect(switched.setCookie ?? '').not.toContain(world.siteA.siteId)
    })

    it('positive control: the Site A admin switches into Site A', async () => {
      const session = await operatorSession(payload, world.siteA.admin)
      const switched = await switchSite(session, world.siteA.siteId)
      expect(switched.status).toBe(200)
      expect(switched.setCookie).toContain(world.siteA.siteId)
    })
  })
})
