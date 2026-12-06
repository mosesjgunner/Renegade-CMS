/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import path from 'node:path'

import { postgresAdapter } from '@payloadcms/db-postgres'
import { Client } from 'pg'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import config from '../../src/payload.config'
import { migrations } from '../../src/migrations'
import {
  consumeMagicLink,
  currentMember,
  digest,
  issueMagicLink,
  MEMBER_SESSION_COOKIE,
  memberSessionCookie,
} from '../../src/modules/identity/member-identity'
import {
  enrollRenegadeId,
  getRenegadeIdEnrollmentStatus,
  issueAssertion,
  renegadeIdJwks,
  revokeRenegadeId,
  verifyRemoteAssertion,
  type RenegadeIdConfig,
  type RenegadeIdRemoteFetcher,
} from '../../src/modules/identity/renegade-id'
import {
  receiveSyndication,
  sendSyndication,
  SyndicationRejection,
} from '../../src/modules/network/renegade-link'
import { POST as inboxRoute } from '../../src/app/(frontend)/ap/actors/[handle]/inbox/route'

/**
 * RC4-15 identity composite (#63/#69/#70): ONE member identity chained
 * across three legs that otherwise live in three separate suites —
 * (1) magic-link sign-in on install A, (2) Renegade ID enrollment on A
 * verified cross-install on B, then revoked on A and refused on B, and
 * (3) network exchange for the same install/site: R2R syndication from
 * A to B, and a federation follow + post delivered to A's real
 * ActivityPub inbox.
 *
 * Install A is the shared *_release_acceptance database (default
 * config). Install B is a second Payload instance on its own database,
 * rc415_peer_acceptance, created and migrated by this fixture (the
 * rc412 second-instance pattern).
 *
 * Transport honesty: a public second install / public peer remain
 * owner-blocked (ledger rows 63/69/70). Every cross-install transport
 * here is the repo's established LOCAL mechanism, named as such:
 *  - Renegade ID: B's remote fetcher is served from A's real
 *    JWKS/status module logic in-process (the rc412 pattern).
 *  - Syndication: A's signed envelope is handed to B's receiver entry
 *    point, receiveSyndication — the exact function B's POST
 *    /api/network/renegade/syndicate route delegates to. The route
 *    handler itself hard-binds the default-config Payload
 *    (getPayload({ config }) with no key), which in this file IS
 *    install A, so handing it the Request would persist the receipt
 *    on A rather than B; the receiver function is therefore invoked
 *    bound to payloadB. Signing, signature verification, link state,
 *    recipient binding, and every B-side write are the real code.
 *  - Federation: the real inbox route handler on A, with the remote
 *    actor document served through the safe-fetch seam (the rc322
 *    federation-demo pattern); signatures are real RSA signatures.
 */

process.env.NETWORKING_ENABLED = 'true'

const RUN = randomUUID().slice(0, 8)
const ORIGIN_A = `https://install-a-${RUN}.rc415.test`
const ORIGIN_B = `https://install-b-${RUN}.rc415.test`
const APP_ORIGIN = (process.env.APP_URL ?? 'http://127.0.0.1:3114').replace(/\/$/, '')
const APP_HOST = new URL(APP_ORIGIN).host

const baseDbUrl = process.env.DATABASE_URL ?? ''
const dbUrlFor = (name: string) => {
  const url = new URL(baseDbUrl)
  url.pathname = `/${name}`
  return url.toString()
}

// The trusted-issuers table is created by the registered rc412
// migration on B; on the shared A database it is created here
// idempotently with the migration's exact schema, as rc412 did when
// the migration was not yet registered.
const TRUST_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS "renegade_id_trusted_issuers" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "issuer" varchar NOT NULL,
    "audience" varchar NOT NULL,
    "allowed_scopes" jsonb NOT NULL,
    "status" varchar NOT NULL DEFAULT 'active',
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    "created_at" timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS "renegade_id_trusted_issuers_issuer_idx" ON "renegade_id_trusted_issuers" ("issuer");
`

// ---------- Renegade ID keys ----------
const keyA = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keyB = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = (key: any, kind: 'private' | 'public') =>
  key.export({ type: kind === 'private' ? 'pkcs8' : 'spki', format: 'pem' }).toString()
const configA: RenegadeIdConfig = {
  privateKeyPem: pem(keyA.privateKey, 'private'),
  keyId: 'rc415-a-kid-1',
  appUrl: ORIGIN_A,
}
const configB: RenegadeIdConfig = {
  privateKeyPem: pem(keyB.privateKey, 'private'),
  keyId: 'rc415-b-kid-1',
  appUrl: ORIGIN_B,
}

// ---------- R2R syndication keys ----------
const linkKeyA = generateKeyPairSync('rsa', { modulusLength: 2048 })
const linkKeyB = generateKeyPairSync('rsa', { modulusLength: 2048 })

// ---------- Federation peer (rc322 federation-demo pattern) ----------
const fedSuffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
const makePeer = (origin: string, name: string) => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const actorUrl = `${origin}/users/${name}`
  return {
    origin,
    actorUrl,
    keyId: `${actorUrl}#main-key`,
    privatePem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
}
const fedPeer = makePeer(`https://peer-${fedSuffix}.example`, 'alice')
const fedActorDoc = {
  '@context': ['https://www.w3.org/ns/activitystreams', 'https://w3id.org/security/v1'],
  id: fedPeer.actorUrl,
  type: 'Person',
  preferredUsername: 'alice',
  inbox: `${fedPeer.actorUrl}/inbox`,
  outbox: `${fedPeer.actorUrl}/outbox`,
  publicKey: { id: fedPeer.keyId, owner: fedPeer.actorUrl, publicKeyPem: fedPeer.publicPem },
}

vi.mock('../../src/modules/network/safe-fetch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/network/safe-fetch')>()
  return {
    ...actual,
    fetchRemoteJson: async (url: string) => {
      if (url === fedPeer.actorUrl) return fedActorDoc
      throw new Error(`Unexpected remote fetch in RC4-15 identity chain: ${url}`)
    },
  }
})

const localKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
process.env.ACTIVITYPUB_PUBLIC_KEY_PEM = localKeys.publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString()
  .replace(/\n/g, '\\n')

let payloadA: Payload
let payloadB: Payload
let memberId = ''
let memberEmail = ''
let subjectA = ''
let assertionForB = ''
let siteAId = ''
let siteBId = ''
let linkOnAId = ''
let priorCanonicalOriginA: string | undefined
let priorOriginsBySite: Record<string, unknown> | null = null
let fedHandle = ''
let fedAccountId = ''
let fedSiteId = ''
let senderSeq = 0
const createdOnA: Array<{ collection: string; id: string }> = []
const trackA = (collection: string, id: unknown) => {
  if (id) createdOnA.push({ collection, id: String(id) })
}

/** B's view of A's HTTP surface, served by A's real module logic (rc412). */
const fetcherForA: RenegadeIdRemoteFetcher = async (url) => {
  const parsed = new URL(url)
  if (parsed.pathname === '/api/renegade-id/keys')
    return { ok: true, status: 200, json: async () => renegadeIdJwks(configA) }
  if (parsed.pathname === '/api/renegade-id/status')
    return {
      ok: true,
      status: 200,
      json: async () =>
        getRenegadeIdEnrollmentStatus(payloadA as never, parsed.searchParams.get('sub') ?? ''),
    }
  return { ok: false, status: 404, json: async () => ({}) }
}

const verifyOnB = (token: string) =>
  verifyRemoteAssertion(
    payloadB as never,
    configB,
    { issuer: ORIGIN_A, audience: ORIGIN_B },
    token,
    { fetcher: fetcherForA },
  )

/** A's signed syndication request, delivered to B's receiver (see header). */
const transportToB = async (url: string, init: RequestInit) => {
  const request = new Request(url, init)
  const rawBody = await request.text()
  try {
    const result = await receiveSyndication(payloadB as never, {
      headers: request.headers,
      rawBody,
    })
    return Response.json(result, { status: 202 })
  } catch (error) {
    if (error instanceof SyndicationRejection)
      return Response.json({ error: error.message }, { status: error.status })
    throw error
  }
}

beforeAll(async () => {
  payloadA = await getPayload({ config })

  // Install B: own database, created and migrated by this fixture.
  const admin = new Client({ connectionString: dbUrlFor('postgres') })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS rc415_peer_acceptance WITH (FORCE)')
  await admin.query('CREATE DATABASE rc415_peer_acceptance')
  await admin.end()

  const baseConfig = await config
  const configForB = {
    ...(baseConfig as any),
    db: postgresAdapter({
      idType: 'uuid',
      migrationDir: path.resolve(process.cwd(), 'src/migrations'),
      pool: { connectionString: dbUrlFor('rc415_peer_acceptance') },
      push: false,
    }),
  }
  payloadB = await getPayload({ config: configForB, key: 'rc415-install-b' })
  await (payloadB.db as any).migrate({ migrations })

  for (const dbName of ['rc415_peer_acceptance', new URL(baseDbUrl).pathname.slice(1)]) {
    const client = new Client({ connectionString: dbUrlFor(dbName) })
    await client.connect()
    await client.query(TRUST_TABLE_SQL)
    await client.end()
  }

  // The one member whose identity chains through every leg.
  memberEmail = `rc415-${RUN}@example.test`
  const member = await payloadA.create({
    collection: 'members',
    data: { displayName: 'RC415 Chain Member', email: memberEmail, status: 'active' } as never,
    overrideAccess: true,
  })
  memberId = String(member.id)
  trackA('members', member.id)
  const profile = await payloadA.create({
    collection: 'profiles',
    data: {
      member: member.id,
      displayName: 'RC415 Chain Member',
      handle: `rc415-${RUN}`,
      visibility: 'private',
    } as never,
    overrideAccess: true,
  })
  trackA('profiles', profile.id)

  // B trusts A as a Renegade ID issuer, addressed to B.
  const trust = await payloadB.create({
    collection: 'renegade-id-trusted-issuers' as never,
    data: {
      issuer: ORIGIN_A,
      audience: ORIGIN_B,
      allowedScopes: ['profile.read'],
      status: 'active',
    } as never,
    overrideAccess: true,
  })
  void trust

  // R2R pairing: sites + peer links on both installs (out-of-band, as
  // two operators would after exchanging keys by hand — rc322 pattern).
  const makeSite = async (payload: Payload, label: string) =>
    payload.create({
      collection: 'sites',
      data: {
        name: `RC415 ${label}`,
        slug: `rc415-${label}-${RUN}`,
        lifecycle: 'active',
        communityRegistrationPolicy: 'open',
        commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
      },
      overrideAccess: true,
    } as never)
  const siteA = await makeSite(payloadA, 'a')
  siteAId = String(siteA.id)
  trackA('sites', siteA.id)
  const siteB = await makeSite(payloadB, 'b')
  siteBId = String(siteB.id)

  const linkOnA = await payloadA.create({
    collection: 'renegade-peer-links',
    data: {
      name: 'Install B',
      peerOrigin: ORIGIN_B,
      site: siteA.id,
      peerPublicKey: pem(linkKeyB.publicKey, 'public'),
      state: 'active',
      establishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)
  linkOnAId = String(linkOnA.id)
  trackA('renegade-peer-links', linkOnA.id)
  await payloadB.create({
    collection: 'renegade-peer-links',
    data: {
      name: 'Install A',
      peerOrigin: ORIGIN_A,
      site: siteB.id,
      peerPublicKey: pem(linkKeyA.publicKey, 'public'),
      state: 'active',
      establishedAt: new Date().toISOString(),
    },
    overrideAccess: true,
  } as never)

  const priorSettingsA = (await payloadA.findGlobal({
    slug: 'network-settings',
    overrideAccess: true,
  })) as unknown as { canonicalOrigin?: string }
  priorCanonicalOriginA = priorSettingsA.canonicalOrigin
  await payloadA.updateGlobal({
    slug: 'network-settings',
    data: { canonicalOrigin: ORIGIN_A },
    overrideAccess: true,
  } as never)
  await payloadB.updateGlobal({
    slug: 'network-settings',
    data: { canonicalOrigin: ORIGIN_B },
    overrideAccess: true,
  } as never)
  process.env.RENEGADE_LINK_PRIVATE_KEY_PEM = pem(linkKeyA.privateKey, 'private')

  // Federation fixtures on A (rc322 federation-demo pattern).
  const fedSite = await payloadA.create({
    collection: 'sites',
    data: {
      name: `RC415 Fed Site ${fedSuffix}`,
      slug: `rc415-fed-${fedSuffix}`,
      lifecycle: 'active',
    } as never,
    overrideAccess: true,
  })
  fedSiteId = String(fedSite.id)
  trackA('sites', fedSite.id)
  const pubs = await payloadA.find({
    collection: 'publications',
    where: { site: { equals: fedSite.id } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const pub = pubs.docs[0] as unknown as { id: string; slug: string }
  trackA('publications', pub.id)
  fedHandle = pub.slug
  const account = await payloadA.create({
    collection: 'social-accounts',
    data: {
      site: fedSite.id,
      publication: pub.id,
      displayName: 'RC415 Fed',
      network: 'activitypub',
      actorType: 'publication',
      externalAccountId: pub.slug,
      capabilityState: 'available',
      capabilities: {},
    } as never,
    overrideAccess: true,
  })
  trackA('social-accounts', account.id)
  fedAccountId = String(account.id)

  const settings = (await payloadA.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })) as unknown as { canonicalOriginsBySite?: Record<string, unknown> }
  priorOriginsBySite =
    settings?.canonicalOriginsBySite && typeof settings.canonicalOriginsBySite === 'object'
      ? { ...settings.canonicalOriginsBySite }
      : {}
  await payloadA.updateGlobal({
    slug: 'site-settings',
    data: { canonicalOriginsBySite: { ...priorOriginsBySite, [fedSiteId]: APP_ORIGIN } } as never,
    overrideAccess: true,
  })
}, 370_000)

afterAll(async () => {
  delete process.env.RENEGADE_LINK_PRIVATE_KEY_PEM
  if (priorCanonicalOriginA !== undefined)
    await payloadA
      .updateGlobal({
        slug: 'network-settings',
        data: { canonicalOrigin: priorCanonicalOriginA },
        overrideAccess: true,
      } as never)
      .catch(() => undefined)
  if (priorOriginsBySite)
    await payloadA
      .updateGlobal({
        slug: 'site-settings',
        data: { canonicalOriginsBySite: priorOriginsBySite } as never,
        overrideAccess: true,
      })
      .catch(() => undefined)
  // Federation flow rows, swept by this run's exact subjects.
  const sweep = async (collection: string, where: Record<string, unknown>) => {
    const found = await payloadA
      .find({
        collection: collection as never,
        where: where as never,
        limit: 200,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => ({ docs: [] as Array<{ id: string }> }))
    for (const doc of found.docs as Array<{ id: string }>)
      await payloadA
        .delete({ collection: collection as never, id: doc.id, overrideAccess: true })
        .catch(() => undefined)
  }
  await sweep('remote-objects', {
    canonicalId: { equals: `${fedPeer.origin}/notes/chain-${fedSuffix}` },
  })
  await sweep('network-relationships', { localSubjectId: { equals: fedAccountId } })
  await sweep('remote-actors', { canonicalId: { equals: fedPeer.actorUrl } })
  const bItems = await payloadB
    .find({
      collection: 'syndicated-items',
      where: { dedupeKey: { equals: `${ORIGIN_A}|rc415-chain-post` } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
    .catch(() => ({ docs: [] as Array<{ id: string }> }))
  for (const doc of bItems.docs as Array<{ id: string }>)
    await payloadB
      .delete({ collection: 'syndicated-items', id: doc.id, overrideAccess: true })
      .catch(() => undefined)
  for (const collection of [
    'renegade-deliveries',
    'renegade-peer-links',
    'social-accounts',
    'publications',
    'profiles',
    'member-sessions',
    'linked-identities',
    'sites',
    'members',
  ]) {
    const ids =
      collection === 'renegade-deliveries' ||
      collection === 'member-sessions' ||
      collection === 'linked-identities'
        ? []
        : createdOnA.filter((entry) => entry.collection === collection).map((e) => e.id)
    for (const id of ids)
      await payloadA
        .delete({ collection: collection as never, id, overrideAccess: true })
        .catch(() => undefined)
  }
  // Member-bound rows on A (sessions, identities, syndication deliveries).
  const memberRows = async (collection: string, where: Record<string, unknown>) =>
    sweep(collection, where)
  await memberRows('member-sessions', { member: { equals: memberId } })
  await memberRows('linked-identities', { member: { equals: memberId } })
  await memberRows('renegade-deliveries', { link: { equals: linkOnAId } })
  await (payloadB?.db as any)?.destroy?.()
})

describe('RC4-15 identity composite: one identity across sign-in, Renegade ID, and network exchange', () => {
  it('leg 1: magic-link sign-in mints a member session on install A', async () => {
    const issued = await issueMagicLink(payloadA as never, memberEmail)
    expect(issued.accepted).toBe(true)
    expect(typeof issued.token).toBe('string')

    const consumed = await consumeMagicLink(payloadA as never, issued.token!)
    expect(consumed).not.toBeNull()
    expect(consumed!.memberId).toBe(memberId)
    expect(consumed!.sessionToken).toBeTruthy()

    // The session is persisted as a magic-link member session, and the
    // renegade-member cookie carries exactly this token.
    const sessions = await payloadA.find({
      collection: 'member-sessions',
      where: {
        and: [
          { member: { equals: memberId } },
          { createdFrom: { equals: 'magic-link' } },
          { tokenHash: { equals: digest(consumed!.sessionToken) } },
        ],
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(sessions.docs).toHaveLength(1)
    expect(memberSessionCookie(consumed!.sessionToken, false)).toContain(
      `${MEMBER_SESSION_COOKIE}=${consumed!.sessionToken}`,
    )
    await expect(currentMember(payloadA as never, consumed!.sessionToken)).resolves.toBe(memberId)

    // A magic link is single-use: the same token never signs in twice.
    await expect(consumeMagicLink(payloadA as never, issued.token!)).resolves.toBeNull()
  }, 60_000)

  it('leg 2: the same member enrolls a Renegade ID on A and B verifies its assertion', async () => {
    const enrolled = await enrollRenegadeId(payloadA as never, configA, memberId)
    expect(enrolled.ok).toBe(true)
    if (!enrolled.ok) throw new Error('enroll on A failed')
    subjectA = enrolled.subject
    expect(enrolled.generation).toBe(1)

    const issued = await issueAssertion(payloadA as never, configA, memberId, {
      audience: ORIGIN_B,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) throw new Error('issue on A failed')
    assertionForB = issued.assertion

    const verified = await verifyOnB(assertionForB)
    expect(verified).toMatchObject({
      ok: true,
      issuer: ORIGIN_A,
      subject: subjectA,
      scopes: ['profile.read'],
      generation: 1,
    })
  }, 60_000)

  it('leg 2 (revocation): after A revokes, B refuses the same member’s assertion', async () => {
    const fresh = await issueAssertion(payloadA as never, configA, memberId, {
      audience: ORIGIN_B,
    })
    expect(fresh.ok).toBe(true)
    if (!fresh.ok) throw new Error('issue on A failed')
    expect((await verifyOnB(fresh.assertion)).ok).toBe(true)

    await revokeRenegadeId(payloadA as never, memberId)

    expect(await verifyOnB(fresh.assertion)).toMatchObject({
      ok: false,
      reason: 'enrollment_revoked',
    })
    expect(await verifyOnB(assertionForB)).toMatchObject({
      ok: false,
      reason: 'enrollment_revoked',
    })
  }, 60_000)

  it('leg 3a: R2R syndication from A’s site persists a received item on B, bound to B’s site', async () => {
    const result = await sendSyndication(payloadA as never, {
      linkId: linkOnAId,
      kind: 'item',
      item: {
        id: 'rc415-chain-post',
        kind: 'post' as const,
        title: `Chain post ${RUN}`,
        body: 'Syndicated by the RC4-15 identity chain member’s install.',
      },
      transport: transportToB,
    })
    expect(result.accepted).toBe(true)
    expect(result.outcome).toBe('received')

    const docs = (
      await payloadB.find({
        collection: 'syndicated-items',
        where: { dedupeKey: { equals: `${ORIGIN_A}|rc415-chain-post` } },
        depth: 0,
        overrideAccess: true,
      })
    ).docs as any[]
    expect(docs).toHaveLength(1)
    expect(String(docs[0].site)).toBe(siteBId)
    expect(docs[0].title).toBe(`Chain post ${RUN}`)
    expect(docs[0].state).toBe('received')

    // A's durable delivery record carries B's receipt.
    const deliveries = await payloadA.find({
      collection: 'renegade-deliveries',
      where: { link: { equals: linkOnAId } },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    } as never)
    const record = (deliveries.docs as any[]).find((doc) => doc.sourceItemId === 'rc415-chain-post')
    expect(record?.status).toBe('delivered')
    expect(record?.receipt?.accepted).toBe(true)
    expect(record?.receipt?.outcome).toBe('received')
    void siteAId
  }, 60_000)

  it('leg 3b: a federation follow + post delivered to A’s inbox persist, attributed to the remote actor', async () => {
    const localActorUrl = `${APP_ORIGIN}/ap/actors/${fedHandle}`
    const deliver = async (activity: Record<string, unknown>) => {
      const body = JSON.stringify(activity)
      const digestHeader = `SHA-256=${createHash('sha256').update(body).digest('base64')}`
      const date = new Date().toUTCString()
      const target = `post /ap/actors/${fedHandle}/inbox`
      const signingString = `(request-target): ${target}\nhost: ${APP_HOST}\ndate: ${date}\ndigest: ${digestHeader}`
      const signature = sign('sha256', Buffer.from(signingString), fedPeer.privatePem).toString(
        'base64',
      )
      senderSeq += 1
      const request = new Request(`${APP_ORIGIN}/ap/actors/${fedHandle}/inbox`, {
        method: 'POST',
        headers: {
          host: APP_HOST,
          date,
          digest: digestHeader,
          signature: `keyId="${fedPeer.keyId}",algorithm="rsa-sha256",headers="(request-target) host date digest",signature="${signature}"`,
          'content-type': 'application/activity+json',
          'x-forwarded-for': `10.9.${senderSeq}.1`,
        },
        body,
      })
      const response = await inboxRoute(request, {
        params: Promise.resolve({ handle: fedHandle }),
      })
      return response.status
    }

    const followStatus = await deliver({
      id: `${fedPeer.origin}/activities/follow-${fedSuffix}`,
      type: 'Follow',
      actor: fedPeer.actorUrl,
      object: localActorUrl,
    })
    expect(followStatus).toBe(202)
    const inbound = await payloadA.find({
      collection: 'network-relationships',
      where: {
        and: [
          { kind: { equals: 'follow' } },
          { direction: { equals: 'inbound' } },
          { state: { equals: 'active' } },
          { localSubjectId: { equals: fedAccountId } },
        ],
      },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    })
    expect(inbound.docs.length).toBeGreaterThan(0)

    const noteId = `${fedPeer.origin}/notes/chain-${fedSuffix}`
    const postStatus = await deliver({
      id: `${fedPeer.origin}/activities/chain-post-${fedSuffix}`,
      type: 'Create',
      actor: fedPeer.actorUrl,
      object: {
        id: noteId,
        type: 'Note',
        attributedTo: fedPeer.actorUrl,
        content: '<p>rc415 chain federation post</p>',
        published: new Date().toISOString(),
      },
    })
    expect(postStatus).toBe(202)

    const cached = await payloadA.find({
      collection: 'remote-objects',
      where: { canonicalId: { equals: noteId } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(cached.docs).toHaveLength(1)
    expect((cached.docs[0] as any).visibility).toBe('visible')

    // Attribution: the remote actor is persisted as the peer's actor.
    const actors = await payloadA.find({
      collection: 'remote-actors',
      where: { canonicalId: { equals: fedPeer.actorUrl } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(actors.docs).toHaveLength(1)
    const actorRef = (cached.docs[0] as any).actor
    const actorId = String(
      typeof actorRef === 'object' && actorRef ? (actorRef as { id?: unknown }).id : actorRef,
    )
    expect(actorId).toBe(String((actors.docs[0] as any).id))
  }, 60_000)
})
