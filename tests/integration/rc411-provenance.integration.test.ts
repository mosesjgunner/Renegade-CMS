import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { secp256k1 } from '@noble/curves/secp256k1'
import { keccak_256 } from '@noble/hashes/sha3'
import sharp from 'sharp'
import { getPayload, type Payload } from 'payload'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import config from '../../src/payload.config'
import {
  completeWalletLink,
  issueWalletChallenge,
  walletCredential,
  walletCredentialActive,
  walletHash,
} from '../../src/modules/identity/wallet-link'
import {
  digest,
  opaqueToken,
  unlinkIdentity,
  type IdentityStore,
} from '../../src/modules/identity/member-identity'
import {
  createEditorialArticle,
  decideEditorialReview,
  loadPublishedArticleByPath,
  publishScheduledArticle,
  requestEditorialReview,
  scheduleEditorialPublication,
  unpublishEditorialArticle,
} from '../../src/modules/editorial/persistence'
import {
  historicalManifestKey,
  issueContentManifest,
  readContentManifest,
} from '../../src/modules/provenance/manifest'
import { publicKeyRecord, sha256, verifyEnvelope } from '../../src/modules/provenance/signing'
import {
  approveRaster,
  listRasterExports,
  withdrawRaster,
  previewRaster,
  sweepRasterExports,
} from '../../src/modules/provenance/ipfs/release'
import { rawCid } from '../../src/modules/provenance/ipfs/raw'
import { mediaStorage } from '../../src/modules/media/storage'
import { loadConfig } from '../../src/modules/core/config'
import {
  GET as walletSettings,
  POST as walletPost,
} from '../../src/app/(frontend)/api/member-auth/wallet/route'
import { POST as issueRoute } from '../../src/app/(frontend)/api/admin/workflow/manifests/route'

const origin = new URL(loadConfig().appUrl).origin
const run = randomUUID().slice(0, 8)
let payload: Payload
let site = ''
let publication = ''
let article = ''
let content = ''
let path = ''
let media = ''
let store: IdentityStore

beforeAll(async () => {
  payload = await getPayload({ config })
  store = payload as unknown as IdentityStore
  const created = await payload.create({
    collection: 'sites',
    overrideAccess: true,
    data: {
      name: 'RC411 ' + run,
      slug: 'rc411-' + run,
      lifecycle: 'active',
      visibility: 'public',
    } as never,
  })
  site = String(created.id)
  publication = String(
    (
      await payload.find({
        collection: 'publications',
        where: { site: { equals: site } },
        limit: 1,
        overrideAccess: true,
      })
    ).docs[0]?.id,
  )
  const slug = 'rc411-' + run
  path = '/articles/' + slug
  const createdArticle = await createEditorialArticle(payload, {
    siteId: site,
    publicationId: publication,
    title: 'RC411 public story',
    slug,
    canonicalPath: path,
    actor: { id: 'fixture', role: 'author' },
    sourceMarkdown: '# RC411 text\n\nKnown public fixture.',
  })
  article = String(createdArticle.article.id)
  content = String(createdArticle.content.id)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await payload?.db.destroy?.()
})

async function publish() {
  await requestEditorialReview(payload, {
    articleId: article,
    actor: { id: 'fixture', role: 'author' },
  })
  await decideEditorialReview(payload, {
    articleId: article,
    actor: { id: 'fixture', role: 'editor' },
    approved: true,
  })
  const idempotencyKey = 'rc411-publish-' + run
  await scheduleEditorialPublication(payload, {
    articleId: article,
    actor: { id: 'fixture', role: 'publisher' },
    scheduledFor: '2026-01-01T00:00:00.000Z',
    timeZone: 'UTC',
    idempotencyKey,
  })
  expect(
    await publishScheduledArticle(payload, {
      articleId: article,
      actor: { id: 'fixture', role: 'publisher' },
      now: '2026-01-01T00:01:00.000Z',
      idempotencyKey,
    }),
  ).toBe(true)
}

async function prepareMedia() {
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f60013' } })
    .png()
    .toBuffer()
  const checksum = 'sha256:' + sha256(bytes)
  const storageKey = 'rc411/' + run + '.png'
  await mediaStorage(loadConfig()).put(storageKey, bytes, 'image/png')
  const blob = await payload.create({
    collection: 'media-blobs',
    overrideAccess: true,
    data: {
      site,
      checksum,
      storageKey,
      storageProvider: 'local',
      state: 'ready',
      sizeBytes: bytes.length,
      mimeType: 'image/png',
    } as never,
  })
  const asset = await payload.create({
    collection: 'media-assets',
    overrideAccess: true,
    data: {
      site,
      title: 'Public fixture pixels',
      kind: 'image',
      mimeType: 'image/png',
      sizeBytes: bytes.length,
      storageProvider: 'local',
      originalBlob: blob.id,
      checksum,
      storageLocation: storageKey,
      publicPolicy: 'published-use',
      rightsStatus: 'approved',
      licenseType: 'owned',
      processingState: 'ready',
      originalExportAllowed: true,
    } as never,
  })
  media = String(asset.id)
  await payload.update({
    collection: 'content',
    id: content,
    data: { heroMedia: asset.id },
    overrideAccess: true,
  })
}

describe.sequential('RC4-11 local acceptance', () => {
  it('boots without optional providers and publishes through the unchanged public path', async () => {
    expect(
      await (await walletSettings(new Request(origin + '/api/member-auth/wallet'))).json(),
    ).toEqual({ enabled: false })
    expect(
      (await issueRoute(new Request(origin + '/api/admin/workflow/manifests', { method: 'POST' })))
        .status,
    ).toBe(503)
    expect(
      await issueContentManifest(
        payload,
        content,
        site,
        origin,
        generateKeyPairSync('ed25519').privateKey,
      ),
    ).toBeNull()
    expect(await previewRaster(payload, { site, contentId: content, actor: '' })).toBeNull()
    await publish()
    expect((await loadPublishedArticleByPath(payload, { siteId: site, path })).bodyText).toContain(
      'Known public fixture',
    )
  }, 30_000)

  it('links a locally signed EOA exactly once, checks context, and revokes generations', async () => {
    const member = await store.create({
      collection: 'members',
      overrideAccess: true,
      data: {
        displayName: 'Wallet fixture',
        email: 'wallet-' + run + '@example.test',
        status: 'active',
      },
    })
    const session = opaqueToken()
    await store.create({
      collection: 'member-sessions',
      overrideAccess: true,
      data: {
        member: member.id,
        tokenHash: digest(session),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        createdFrom: 'magic-link',
      },
    })
    const realRecovery = await store.create({
      collection: 'linked-identities',
      overrideAccess: true,
      data: {
        member: member.id,
        kind: 'email-magic-link',
        providerKey: 'test-recovery',
        externalSubject: run,
        verifiedAt: new Date().toISOString(),
      },
    })
    const eoa = secp256k1.utils.randomPrivateKey()
    const address =
      '0x' +
      Buffer.from(keccak_256(secp256k1.getPublicKey(eoa, false).subarray(1)).subarray(12)).toString(
        'hex',
      )
    const sign = (message: string) => {
      const s = secp256k1.sign(walletHash(message), eoa)
      return '0x' + s.toCompactHex() + (s.recovery + 27).toString(16)
    }
    const ctx = { member: member.id, session, origin, chain: 1 }
    const { token, message } = await issueWalletChallenge(payload, ctx, address)
    expect(
      await completeWalletLink(
        payload,
        { ...ctx, origin: 'https://other.example.test' },
        token,
        sign(message),
      ),
    ).toBeNull()
    expect(await completeWalletLink(payload, { ...ctx, chain: 2 }, token, sign(message))).toBeNull()
    expect(await completeWalletLink(payload, ctx, token, sign(message + '\nchanged'))).toBeNull()
    const results = await Promise.all([
      completeWalletLink(payload, ctx, token, sign(message)),
      completeWalletLink(payload, ctx, token, sign(message)),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    const id = results.find(Boolean)!.id
    const key = generateKeyPairSync('ed25519').privateKey
    const credential = (await walletCredential(store, member.id, id, key, origin))!
    expect(verifyEnvelope(credential, key, 'wallet-link', origin)).toBe(true)
    expect(await walletCredentialActive(store, credential)).toBe(true)
    expect(await unlinkIdentity(store, member.id, realRecovery.id)).toMatchObject({
      ok: false,
      reason: 'last_recovery_method',
    })
    expect(await unlinkIdentity(store, member.id, id)).toEqual({ ok: true })
    expect(await walletCredentialActive(store, credential)).toBe(false)
    const next = await issueWalletChallenge(payload, ctx, address)
    expect(await completeWalletLink(payload, ctx, next.token, sign(next.message))).toMatchObject({
      id,
    })
    expect(await walletCredentialActive(store, credential)).toBe(false)
    // Route checks a configured origin and member CSRF before issuing anything.
    vi.stubEnv('RENEGADE_WALLET_LINK_CHAIN', '1')
    vi.stubEnv(
      'RENEGADE_WALLET_SIGNING_KEY',
      key.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    )
    expect(
      (
        await walletPost(
          new Request(origin + '/api/member-auth/wallet?action=challenge', {
            method: 'POST',
            headers: { origin: 'https://other.invalid' },
          }),
        )
      ).status,
    ).toBe(403)
    const send = (action: string, data: unknown, memberHeaders = false) =>
      walletPost(
        new Request(origin + '/api/member-auth/wallet?action=' + action, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(memberHeaders
              ? {
                  origin,
                  cookie: 'renegade-member=' + session + '; renegade-member-csrf=proof',
                  'x-member-csrf': 'proof',
                }
              : {}),
          },
          body: JSON.stringify(data),
        }),
      )
    expect((await send('status', { credential })).status).toBe(200)
    expect(await (await send('status', { credential })).json()).toEqual({ status: 'inactive' })
    const live = await (await send('credential', { id }, true)).json()
    expect(await (await send('status', live)).json()).toEqual({ status: 'active' })
    vi.unstubAllEnvs()
  }, 30_000)

  it('issues one immutable text artifact per key and verifies offline, including tamper and key rotation', async () => {
    const first = generateKeyPairSync('ed25519').privateKey
    const second = generateKeyPairSync('ed25519').privateKey
    const artifact = (await issueContentManifest(payload, content, site, origin, first))!
    expect(artifact).toMatch(/^[a-f0-9-]{36}$/)
    expect(await issueContentManifest(payload, content, site, origin, first)).toBe(artifact)
    const data = await readContentManifest(payload, artifact, site, origin)
    expect(data).toBeTruthy()
    const next = await issueContentManifest(payload, content, site, origin, second)
    expect(next).not.toBe(artifact)
    const key1 = publicKeyRecord(first)
    expect(await historicalManifestKey(payload, origin, key1.kid)).toEqual(key1)
    expect(await readContentManifest(payload, artifact, randomUUID(), origin)).toBeNull()

    const dir = await mkdtemp(join(tmpdir(), 'rc411-manifest-'))
    try {
      const art = join(dir, 'artifact.json')
      const key = join(dir, 'key.json')
      const check = (kid: string) =>
        spawnSync(
          process.execPath,
          ['scripts/verify-content-manifest.mjs', art, key, origin, kid],
          { encoding: 'utf8' },
        )
      await writeFile(key, JSON.stringify(key1))
      await writeFile(art, JSON.stringify(data))
      expect(check(key1.kid).status).toBe(0)
      await writeFile(
        art,
        JSON.stringify({ ...data, payload: { kind: 'article-plain-text-v1', text: 'tampered' } }),
      )
      expect(check(key1.kid).status).toBe(1)
      await writeFile(art, JSON.stringify(await readContentManifest(payload, next!, site, origin)))
      expect(check(key1.kid).status).toBe(1)
      const key2 = publicKeyRecord(second)
      await writeFile(key, JSON.stringify(key2))
      expect(check(key2.kid).status).toBe(0)

      await prepareMedia()
      await payload.update({
        collection: 'content',
        id: content,
        data: { visibility: 'members' },
        overrideAccess: true,
      })
      expect(await readContentManifest(payload, artifact, site, origin)).toBeNull()
      expect(await issueContentManifest(payload, content, site, origin, second)).toBeNull()
      await payload.update({
        collection: 'content',
        id: content,
        data: { visibility: 'public' },
        overrideAccess: true,
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it.skipIf(!process.env.RC411_TEST_KUBO_PORT)(
    'pins and unpins on a real isolated Kubo node with independent CLI raw-block readback',
    async () => {
      const port = process.env.RC411_TEST_KUBO_PORT!
      const node = process.env.RC411_TEST_KUBO_NODE_ID!
      const binary = process.env.RC411_TEST_KUBO_BINARY!
      vi.stubEnv('RENEGADE_IPFS_LOOPBACK_PORT', port)
      vi.stubEnv('RENEGADE_IPFS_NODE_ID', node)
      const scope = { site, contentId: content, actor: randomUUID() }
      try {
        const preview = await previewRaster(payload, scope)
        const release = await approveRaster(payload, scope, preview!.fingerprint, node)
        expect(release?.receipt).toBe('pinned')
        const list = await listRasterExports(payload, scope)
        const cid = String(list.find((candidate) => candidate.id === release!.id)?.cid)
        const cli = (...args: string[]) =>
          spawnSync(binary, ['--api', '/ip4/127.0.0.1/tcp/' + port, ...args])
        const block = cli('block', 'get', cid)
        expect(block.status).toBe(0)
        expect(rawCid(block.stdout)).toBe(cid)
        expect(await withdrawRaster(payload, release!.id, scope)).toBe('unpinned')
        expect(cli('pin', 'ls', cid).status).not.toBe(0)
      } finally {
        vi.unstubAllEnvs()
      }
    },
    30_000,
  )

  it('pins/reconciles/withdraws a public image without sending private or stale bytes', async () => {
    expect(rawCid(new Uint8Array())).toBe(
      'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
    )
    const node = 'QmLocalAcceptanceFixtureNode123456789012345'
    vi.stubEnv('RENEGADE_IPFS_LOOPBACK_PORT', '5001')
    vi.stubEnv('RENEGADE_IPFS_NODE_ID', node)
    const scope = { site, contentId: content, actor: randomUUID() }
    const pins = new Map<string, Uint8Array>()
    let uploads = 0
    let unknown = true
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, opts) => {
      const url = new URL(String(input))
      const cmd = url.pathname.split('/api/v0/')[1]
      const cid = url.searchParams.get('arg') ?? ''
      if (cmd === 'id') return Response.json({ ID: node })
      if (cmd === 'pin/ls')
        return pins.has(cid)
          ? Response.json({ Keys: { [cid]: { Type: 'recursive' } } })
          : Response.json({ Message: 'not pinned' }, { status: 500 })
      if (cmd === 'block/put') {
        uploads++
        const raster = new Uint8Array(
          await ((opts?.body as FormData).get('file') as Blob).arrayBuffer(),
        )
        const cid = rawCid(raster)
        pins.set(cid, raster)
        if (unknown) {
          unknown = false
          throw new Error('simulated timeout after commit')
        }
        return Response.json({ Key: cid })
      }
      if (cmd === 'block/get') return new Response(Buffer.from(pins.get(cid) ?? []))
      if (cmd === 'pin/rm') {
        pins.delete(cid)
        return Response.json({ Pins: [cid] })
      }
      throw new Error('Unexpected provider call.')
    })
    try {
      const preview = await previewRaster(payload, scope)
      expect(preview).toBeTruthy()
      await payload.update({
        collection: 'content',
        id: content,
        data: { visibility: 'private' },
        overrideAccess: true,
      })
      expect(await approveRaster(payload, scope, preview!.fingerprint, node)).toBeNull()
      expect(transport).not.toHaveBeenCalled()
      await payload.update({
        collection: 'content',
        id: content,
        data: { visibility: 'public' },
        overrideAccess: true,
      })
      await payload.update({
        collection: 'media-assets',
        id: media,
        data: { publicPolicy: 'private' },
        overrideAccess: true,
      })
      expect(await approveRaster(payload, scope, preview!.fingerprint, node)).toBeNull()
      expect(transport).not.toHaveBeenCalled()
      await payload.update({
        collection: 'media-assets',
        id: media,
        data: { publicPolicy: 'published-use' },
        overrideAccess: true,
      })
      expect(
        await approveRaster(payload, { ...scope, site: randomUUID() }, preview!.fingerprint, node),
      ).toBeNull()
      expect(transport).not.toHaveBeenCalled()
      expect((await approveRaster(payload, scope, preview!.fingerprint, node))?.receipt).toBe(
        'unknown',
      )
      expect(uploads).toBe(1)
      expect((await approveRaster(payload, scope, preview!.fingerprint, node))?.receipt).toBe(
        'pinned',
      )
      expect(uploads).toBe(1)
      expect(pins.size).toBe(1)
      await unpublishEditorialArticle(payload, {
        articleId: article,
        actor: { id: 'fixture', role: 'publisher' },
      })
      expect(await sweepRasterExports(payload)).toBe(1)
      expect(pins.size).toBe(0)
      expect(uploads).toBe(1)
      await expect(loadPublishedArticleByPath(payload, { siteId: site, path })).rejects.toThrow()
    } finally {
      transport.mockRestore()
      vi.unstubAllEnvs()
    }
  }, 30_000)
})
