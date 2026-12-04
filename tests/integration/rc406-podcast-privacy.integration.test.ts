/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-3 — podcast privacy pairing + host binding, against real
 * Payload + Postgres.
 *
 * R-1: a members-only episode (flagged on the episode, or private via
 * its show's feedVisibility) must not publish — nor have its audio
 * swapped, nor be restored — while its audio asset is publicly
 * deliverable on policy grounds. Every episode here gets a DISTINCT
 * audio asset (the older member-feed suite shares one asset across
 * episodes, which is exactly the pairing gap this file closes).
 *
 * R-2: the member-feed and token-enclosure routes bind the show to
 * the site the request host identifies (the public feed route's
 * rule). Two sites carry shows with the SAME slug; each host must
 * resolve only its own site's show, and an unknown host fails closed.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import { mediaStorage } from '../../src/modules/media/storage'
import { issueToken } from '../../src/modules/podcast-studio/member-feeds'
import {
  publishEpisode,
  recordEpisodeApproval,
  replaceEpisodeAudio,
} from '../../src/modules/podcast-studio/production'
import { GET as memberFeedGet } from '../../src/app/(frontend)/podcasts/[slug]/member-feed/[token]/route'
import { GET as enclosureGet } from '../../src/app/(frontend)/podcasts/[slug]/member-feed/[token]/episode/[episodeId]/audio/route'
import { GET as mediaGet } from '../../src/app/(frontend)/media/[id]/route'
import { seed } from '../../src/scripts/seed'

const wavBytes = (fill: number) => {
  const dataSize = 400
  const bytes = new Uint8Array(44 + dataSize).fill(fill)
  const view = new DataView(bytes.buffer)
  bytes.set([0x52, 0x49, 0x46, 0x46], 0)
  view.setUint32(4, 36 + dataSize, true)
  bytes.set([0x57, 0x41, 0x56, 0x45], 8)
  bytes.set([0x66, 0x6d, 0x74, 0x20], 12)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 16000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  bytes.set([0x64, 0x61, 0x74, 0x61], 36)
  view.setUint32(40, dataSize, true)
  return bytes
}

let payload: Payload
let testMediaDir: string
let site: any
const runId = randomUUID().slice(0, 8)

let membersShow: any
let publicShow: any
let publicPairAsset: any
let privatePairAsset: any
let privatePairAsset2: any
let publicEpisodeAsset: any
let epShowMembersPublicAsset: any
let epEpisodeMembersPublicAsset: any
let epMembersPrivateAsset: any
let epPublicPublicAsset: any
const privateBytes = wavBytes(21)
const privateBytes2 = wavBytes(22)

let entitledMember: any
let entitledToken: string

async function makeAudioAsset(
  siteId: string,
  label: string,
  bytes: Uint8Array,
  publicPolicy?: string,
) {
  const storage = mediaStorage(loadConfig())
  const key = `${siteId}/${randomUUID()}.wav`
  await storage.put(key, bytes, 'audio/wav')
  const checksum = `sha256:${createHash('sha256').update(bytes).digest('hex')}:${randomUUID().slice(0, 8)}`
  const blob = await payload.create({
    collection: 'media-blobs',
    data: {
      site: siteId,
      storageKey: key,
      storageProvider: 'local',
      mimeType: 'audio/wav',
      sizeBytes: bytes.byteLength,
      checksum,
      state: 'ready',
    },
    overrideAccess: true,
  })
  return payload.create({
    collection: 'media-assets',
    data: {
      site: siteId,
      title: `RC406 ${label} ${runId}`,
      kind: 'audio',
      storageProvider: 'local',
      originalBlob: blob.id,
      storageLocation: key,
      mimeType: 'audio/wav',
      sizeBytes: bytes.byteLength,
      checksum,
      durationSeconds: 1,
      ...(publicPolicy ? { publicPolicy } : {}),
    } as any,
    overrideAccess: true,
  })
}

async function makeShow(siteId: string, slug: string, feedVisibility: string, title: string) {
  return payload.create({
    collection: 'podcast-shows',
    data: {
      site: siteId,
      title,
      slug,
      description: 'RC4-06 WS-3 fixture show.',
      rssEnabled: true,
      feedVisibility,
      status: 'published',
      publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
    } as any,
    overrideAccess: true,
  })
}

async function makeEpisode(
  show: any,
  slug: string,
  title: string,
  audioId: string,
  extra: Record<string, unknown> = {},
) {
  return payload.create({
    collection: 'podcast-episodes',
    data: {
      site: show.site?.id ?? show.site,
      show: show.id,
      title,
      slug,
      audio: audioId,
      enclosureBytes: 444,
      enclosureMimeType: 'audio/wav',
      status: 'draft',
      productionState: 'review',
      ...extra,
    } as any,
    overrideAccess: true,
  })
}

async function approve(episodeId: string) {
  await recordEpisodeApproval(payload as never, {
    episodeId,
    approver: 'rc406-staff',
    decision: 'approved',
  })
}

const memberFeedRequest = (host: string, slug: string, token: string) =>
  memberFeedGet(new Request(`https://${host}/podcasts/${slug}/member-feed/${token}`), {
    params: Promise.resolve({ slug, token }),
  })
const enclosureRequest = (host: string, slug: string, token: string, episodeId: string) =>
  enclosureGet(
    new Request(`https://${host}/podcasts/${slug}/member-feed/${token}/episode/${episodeId}/audio`),
    { params: Promise.resolve({ slug, token, episodeId }) },
  )

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  testMediaDir = await mkdtemp(path.join(os.tmpdir(), 'rc406-int-media-'))
  process.env.MEDIA_DIR = testMediaDir

  const siteResult = await payload.find({
    collection: 'sites',
    where: { slug: { equals: 'demo-publication' } },
    limit: 1,
    overrideAccess: true,
  })
  site = siteResult.docs[0]
  expect(site).toBeTruthy()

  membersShow = await makeShow(
    site.id,
    `rc406-members-${runId}`,
    'members',
    `RC406 Members Show ${runId}`,
  )
  publicShow = await makeShow(
    site.id,
    `rc406-public-${runId}`,
    'public',
    `RC406 Public Show ${runId}`,
  )

  publicPairAsset = await makeAudioAsset(site.id, 'public-pair', wavBytes(11))
  privatePairAsset = await makeAudioAsset(site.id, 'private-pair', privateBytes, 'private')
  privatePairAsset2 = await makeAudioAsset(site.id, 'private-pair-2', privateBytes2, 'private')
  publicEpisodeAsset = await makeAudioAsset(site.id, 'public-episode', wavBytes(12))

  // Show-level members-only (episode flag off) with a public asset.
  epShowMembersPublicAsset = await makeEpisode(
    membersShow,
    `rc406-show-members-public-asset-${runId}`,
    `RC406 Show-Members Public-Asset Episode ${runId}`,
    publicPairAsset.id,
    { membersOnly: false },
  )
  // Episode-level members-only on a public show, with a public asset.
  epEpisodeMembersPublicAsset = await makeEpisode(
    publicShow,
    `rc406-ep-members-public-asset-${runId}`,
    `RC406 Episode-Members Public-Asset Episode ${runId}`,
    publicPairAsset.id,
    { membersOnly: true },
  )
  // Members show with a private asset — the pairing that must publish.
  epMembersPrivateAsset = await makeEpisode(
    membersShow,
    `rc406-members-private-asset-${runId}`,
    `RC406 Members Private-Asset Episode ${runId}`,
    privatePairAsset.id,
    { membersOnly: true },
  )
  // Public episode with a public asset — must publish (no regression).
  epPublicPublicAsset = await makeEpisode(
    publicShow,
    `rc406-public-public-asset-${runId}`,
    `RC406 Public Public-Asset Episode ${runId}`,
    publicEpisodeAsset.id,
    { membersOnly: false },
  )

  // Entitled member for the members show.
  entitledMember = await payload.create({
    collection: 'members',
    data: {
      email: `rc406-member-${runId}@example.test`,
      displayName: `RC406 Member ${runId}`,
      status: 'active',
    },
    overrideAccess: true,
  })
  const supporter = await payload.create({
    collection: 'supporters',
    data: {
      site: site.id,
      member: entitledMember.id,
      displayName: `RC406 Member ${runId}`,
      visibilityPreference: 'public',
    },
    overrideAccess: true,
  })
  await payload.create({
    collection: 'entitlements',
    data: {
      site: site.id,
      supporter: supporter.id,
      entitlement: `podcast-show:${membersShow.id}.listen`,
      source: `rc406-test:${runId}`,
      startsAt: new Date(Date.now() - 86_400_000).toISOString(),
      resource: `podcast-show:${membersShow.id}`,
      capability: 'listen',
      grantKey: `rc406-${runId}-members`,
    } as any,
    overrideAccess: true,
  })
  entitledToken = (
    await issueToken(payload as never, { memberId: entitledMember.id, showId: membersShow.id })
  ).token
}, 120_000)

afterAll(async () => {
  if (testMediaDir) await rm(testMediaDir, { recursive: true, force: true }).catch(() => undefined)
  await payload?.db.destroy?.()
})

describe('RC4-06 WS-3 R-1: members-only publish pairing', () => {
  it('refuses publish when a members show episode carries a publicly deliverable asset', async () => {
    await approve(String(epShowMembersPublicAsset.id))
    await expect(
      publishEpisode(payload as never, String(epShowMembersPublicAsset.id), {}),
    ).rejects.toMatchObject({ code: 'PODCAST_MEMBERS_ONLY_AUDIO_PUBLIC' })
    const after: any = await payload.findByID({
      collection: 'podcast-episodes',
      id: epShowMembersPublicAsset.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(after.productionState).toBe('review')
    expect(after.status).toBe('draft')
  })

  it('refuses publish when an episode-level members-only flag pairs with a public asset on a public show', async () => {
    await approve(String(epEpisodeMembersPublicAsset.id))
    await expect(
      publishEpisode(payload as never, String(epEpisodeMembersPublicAsset.id), {}),
    ).rejects.toMatchObject({ code: 'PODCAST_MEMBERS_ONLY_AUDIO_PUBLIC' })
  })

  it('publishes a members-only episode with a private asset; entitled token serves it, anonymous media access is denied', async () => {
    await approve(String(epMembersPrivateAsset.id))
    const published: any = await publishEpisode(
      payload as never,
      String(epMembersPrivateAsset.id),
      {},
    )
    expect(published.productionState).toBe('published')

    const feed = await memberFeedRequest('localhost', membersShow.slug, entitledToken)
    expect(feed.status).toBe(200)
    expect(await feed.text()).toContain(`Members Private-Asset Episode ${runId}`)

    const enclosure = await enclosureRequest(
      'localhost',
      membersShow.slug,
      entitledToken,
      String(epMembersPrivateAsset.id),
    )
    expect(enclosure.status).toBe(200)
    expect(new Uint8Array(await enclosure.arrayBuffer())).toEqual(privateBytes)

    // The same bytes are NOT anonymously fetchable by asset id.
    const anon = await mediaGet(new Request(`http://localhost:3000/media/${privatePairAsset.id}`), {
      params: Promise.resolve({ id: String(privatePairAsset.id) }),
    })
    expect(anon.status).toBe(404)
  })

  it('publishes a public episode with a public asset (no regression)', async () => {
    await approve(String(epPublicPublicAsset.id))
    const published: any = await publishEpisode(
      payload as never,
      String(epPublicPublicAsset.id),
      {},
    )
    expect(published.productionState).toBe('published')
  })

  it('refuses swapping a public asset onto a published members-only episode; a private swap succeeds', async () => {
    await expect(
      replaceEpisodeAudio(
        payload as never,
        String(epMembersPrivateAsset.id),
        String(publicPairAsset.id),
      ),
    ).rejects.toMatchObject({ code: 'PODCAST_MEMBERS_ONLY_AUDIO_PUBLIC' })
    const after: any = await payload.findByID({
      collection: 'podcast-episodes',
      id: epMembersPrivateAsset.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(String(after.audio?.id ?? after.audio)).toBe(String(privatePairAsset.id))

    const swapped: any = await replaceEpisodeAudio(
      payload as never,
      String(epMembersPrivateAsset.id),
      String(privatePairAsset2.id),
    )
    expect(String(swapped.audio?.id ?? swapped.audio)).toBe(String(privatePairAsset2.id))
    const enclosure = await enclosureRequest(
      'localhost',
      membersShow.slug,
      entitledToken,
      String(epMembersPrivateAsset.id),
    )
    expect(enclosure.status).toBe(200)
    expect(new Uint8Array(await enclosure.arrayBuffer())).toEqual(privateBytes2)
  })
})

describe('RC4-06 WS-3 R-2: member routes bind the show to the request host site', () => {
  const ORIGIN_A = 'https://alpha.example'
  const ORIGIN_B = 'https://beta.example'
  let siteAId: string
  let siteBId: string
  let sharedSlug: string
  let episodeA: any
  let episodeB: any
  let tokenA: string
  let settingsSnapshot: { canonicalOriginsBySite: unknown } | null = null

  beforeAll(async () => {
    const siteA = await payload.create({
      collection: 'sites',
      data: { name: `RC406 Site A ${runId}`, slug: `rc406-a-${runId}`, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
    const siteB = await payload.create({
      collection: 'sites',
      data: { name: `RC406 Site B ${runId}`, slug: `rc406-b-${runId}`, lifecycle: 'active' },
      overrideAccess: true,
    } as never)
    siteAId = String(siteA.id)
    siteBId = String(siteB.id)

    const current = (await payload.findGlobal({
      slug: 'site-settings',
      overrideAccess: true,
    } as never)) as any
    settingsSnapshot = { canonicalOriginsBySite: current?.canonicalOriginsBySite ?? null }
    const kept = Object.fromEntries(
      Object.entries(
        (current?.canonicalOriginsBySite as Record<string, unknown> | null) ?? {},
      ).filter(([key]) => key !== siteAId && key !== siteBId),
    )
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: { ...kept, [siteAId]: ORIGIN_A, [siteBId]: ORIGIN_B } },
      overrideAccess: true,
    } as never)

    sharedSlug = `rc406-shared-${runId}`
    const showA = await makeShow(siteAId, sharedSlug, 'members', `RC406 Shared Show A ${runId}`)
    const showB = await makeShow(siteBId, sharedSlug, 'members', `RC406 Shared Show B ${runId}`)
    const assetA = await makeAudioAsset(siteAId, 'site-a', wavBytes(31), 'private')
    const assetB = await makeAudioAsset(siteBId, 'site-b', wavBytes(32), 'private')
    episodeA = await payload.create({
      collection: 'podcast-episodes',
      data: {
        site: siteAId,
        show: showA.id,
        title: `RC406 Site A Episode ${runId}`,
        slug: `rc406-ep-a-${runId}`,
        audio: assetA.id,
        enclosureBytes: 444,
        enclosureMimeType: 'audio/wav',
        status: 'published',
        productionState: 'published',
        publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
      } as any,
      overrideAccess: true,
    })
    episodeB = await payload.create({
      collection: 'podcast-episodes',
      data: {
        site: siteBId,
        show: showB.id,
        title: `RC406 Site B Episode ${runId}`,
        slug: `rc406-ep-b-${runId}`,
        audio: assetB.id,
        enclosureBytes: 444,
        enclosureMimeType: 'audio/wav',
        status: 'published',
        productionState: 'published',
        publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
      } as any,
      overrideAccess: true,
    })

    const supporterA = await payload.create({
      collection: 'supporters',
      data: {
        site: siteAId,
        member: entitledMember.id,
        displayName: `RC406 Member ${runId}`,
        visibilityPreference: 'public',
      },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'entitlements',
      data: {
        site: siteAId,
        supporter: supporterA.id,
        entitlement: `podcast-show:${showA.id}.listen`,
        source: `rc406-test:${runId}`,
        startsAt: new Date(Date.now() - 86_400_000).toISOString(),
        resource: `podcast-show:${showA.id}`,
        capability: 'listen',
        grantKey: `rc406-${runId}-site-a`,
      } as any,
      overrideAccess: true,
    })
    tokenA = (
      await issueToken(payload as never, { memberId: entitledMember.id, showId: String(showA.id) })
    ).token
  }, 120_000)

  afterAll(async () => {
    if (settingsSnapshot) {
      await payload
        .updateGlobal({
          slug: 'site-settings',
          data: { canonicalOriginsBySite: settingsSnapshot.canonicalOriginsBySite ?? {} },
          overrideAccess: true,
        } as never)
        .catch(() => undefined)
    }
  })

  it('serves the host site show only: right host 200 with its own episode, wrong/unknown host 404', async () => {
    const own = await memberFeedRequest('alpha.example', sharedSlug, tokenA)
    expect(own.status).toBe(200)
    const ownBody = await own.text()
    expect(ownBody).toContain(`Site A Episode ${runId}`)
    expect(ownBody).not.toContain(`Site B Episode ${runId}`)

    // Same slug + same token, but site B's host: the bound show is B's,
    // and A's token does not resolve against it.
    expect((await memberFeedRequest('beta.example', sharedSlug, tokenA)).status).toBe(404)
    // Unknown host fails closed.
    expect((await memberFeedRequest('unknown.example', sharedSlug, tokenA)).status).toBe(404)

    const ownAudio = await enclosureRequest(
      'alpha.example',
      sharedSlug,
      tokenA,
      String(episodeA.id),
    )
    expect(ownAudio.status).toBe(200)
    expect(new Uint8Array(await ownAudio.arrayBuffer())).toEqual(wavBytes(31))
    // Site B's episode is not reachable through site A's host binding,
    // and site A's episode/token pair is not reachable from B's host.
    expect(
      (await enclosureRequest('alpha.example', sharedSlug, tokenA, String(episodeB.id))).status,
    ).toBe(404)
    expect(
      (await enclosureRequest('beta.example', sharedSlug, tokenA, String(episodeA.id))).status,
    ).toBe(404)
  })
})
