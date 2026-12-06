/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { GET as ssoStartRoute } from '../../src/app/(frontend)/api/auth/sso/start/route'
import { GET as ssoCallbackRoute } from '../../src/app/(frontend)/api/auth/sso/callback/route'
import {
  beginSsoSignIn,
  completeSsoSignIn,
  revokeSsoLink,
  toIdpConnection,
} from '../../src/modules/identity/enterprise-idp'
import { startFixtureIdp, type FixtureIdp } from '../helpers/fixture-idp'

/**
 * RC4-12 #64 negative journeys against the shared fixture IdP:
 * audience, nonce, PKCE verifier, state, connection status,
 * email_verified, JWKS rotation, and revoke semantics.
 */

const RUN = randomUUID().slice(0, 8)
let payload: Payload
let idp: FixtureIdp

async function makeConnection(label: string) {
  return payload.create({
    collection: 'enterprise-idp-connections',
    data: {
      label: `RC412 ${label} ${RUN}`,
      issuer: idp.issuer,
      clientId: 'fixture-client',
      redirectUri: 'http://localhost:3000/api/auth/sso/callback',
      scopes: ['openid', 'profile', 'email'],
      status: 'active',
    } as never,
    overrideAccess: true,
  })
}

/** Runs start → authorize; returns the callback URL + transaction cookie. */
async function startAndAuthorize(connectionId: string) {
  const startRes = await ssoStartRoute(
    new Request(`http://localhost:3000/api/auth/sso/start?connection=${connectionId}`),
  )
  expect(startRes.status).toBe(302)
  const authorizeUrl = startRes.headers.get('location') ?? ''
  const txnCookie = (startRes.headers.get('set-cookie') ?? '').split(';')[0]
  const authorizeRes = await fetch(authorizeUrl, { redirect: 'manual' })
  expect(authorizeRes.status).toBe(302)
  return { callbackUrl: authorizeRes.headers.get('location') ?? '', txnCookie }
}

async function runFlow(connectionId: string) {
  const { callbackUrl, txnCookie } = await startAndAuthorize(connectionId)
  return ssoCallbackRoute(new Request(callbackUrl, { headers: { cookie: txnCookie } }))
}

async function linksFor(connectionId: string, sub: string) {
  return (
    await payload.find({
      collection: 'linked-identities',
      where: {
        and: [{ providerKey: { equals: connectionId } }, { externalSubject: { equals: sub } }],
      },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
  ).docs as any[]
}

async function oauthSessions(memberId: string) {
  return (
    await payload.find({
      collection: 'member-sessions',
      where: {
        and: [{ member: { equals: memberId } }, { createdFrom: { equals: 'oauth' } }],
      },
      limit: 10,
      depth: 0,
      overrideAccess: true,
    })
  ).docs as any[]
}

function useSubject(sub: string, email: string) {
  idp.setSubject(sub)
  idp.setEmail(email)
  idp.setEmailVerified(true)
  idp.setAudienceOverride(null)
  idp.setNonceOverride(null)
}

beforeAll(async () => {
  payload = await getPayload({ config })
  idp = await startFixtureIdp({ subject: 'unused', email: 'unused@example.test' })
}, 120_000)

afterAll(async () => {
  await idp.stop()
})

describe('RC4-12 #64 enterprise SSO negatives (loopback fixture IdP)', () => {
  it('refuses a token with the wrong audience', async () => {
    const sub = `aud-${RUN}`
    useSubject(sub, `aud-${RUN}@example.test`)
    const connection = await makeConnection('aud')
    idp.setAudienceOverride('not-the-client')
    const res = await runFlow(String(connection.id))
    expect(res.headers.get('location')).toContain('/member-auth?error=')
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
    idp.setAudienceOverride(null)
  })

  it('refuses a token with the wrong nonce', async () => {
    const sub = `nonce-${RUN}`
    useSubject(sub, `nonce-${RUN}@example.test`)
    const connection = await makeConnection('nonce')
    idp.setNonceOverride('bogus-nonce')
    const res = await runFlow(String(connection.id))
    expect(res.headers.get('location')).toContain('error=nonce_mismatch')
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
    idp.setNonceOverride(null)
  })

  it('refuses a wrong code_verifier at token exchange (no session, no link)', async () => {
    const sub = `pkce-${RUN}`
    useSubject(sub, `pkce-${RUN}@example.test`)
    const connection = await makeConnection('pkce')
    const record = toIdpConnection(
      (await payload.findByID({
        collection: 'enterprise-idp-connections' as never,
        id: connection.id,
        depth: 0,
        overrideAccess: true,
      })) as Record<string, unknown>,
    )
    const { authorizationUrl, transaction } = await beginSsoSignIn(record)
    const authorizeRes = await fetch(authorizationUrl, { redirect: 'manual' })
    const callbackUrl = new URL(authorizeRes.headers.get('location') ?? '')
    const result = await completeSsoSignIn(payload as never, record, {
      code: callbackUrl.searchParams.get('code') ?? '',
      state: callbackUrl.searchParams.get('state'),
      transaction: { ...transaction, verifier: 'wrong-verifier' },
    })
    expect(result).toEqual({ ok: false, reason: 'token_exchange_failed' })
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
  })

  it('refuses a tampered state', async () => {
    const sub = `state-${RUN}`
    useSubject(sub, `state-${RUN}@example.test`)
    const connection = await makeConnection('state')
    const { callbackUrl, txnCookie } = await startAndAuthorize(String(connection.id))
    const tampered = new URL(callbackUrl)
    tampered.searchParams.set('state', 'tampered-state')
    const res = await ssoCallbackRoute(
      new Request(tampered.toString(), { headers: { cookie: txnCookie } }),
    )
    expect(res.headers.get('location')).toContain('/member-auth?error=')
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
  })

  it('refuses when the connection is disabled between start and callback', async () => {
    const sub = `disabled-${RUN}`
    useSubject(sub, `disabled-${RUN}@example.test`)
    const connection = await makeConnection('disabled')
    const { callbackUrl, txnCookie } = await startAndAuthorize(String(connection.id))
    await payload.update({
      collection: 'enterprise-idp-connections' as never,
      id: connection.id,
      data: { status: 'disabled' } as never,
      overrideAccess: true,
    })
    const res = await ssoCallbackRoute(new Request(callbackUrl, { headers: { cookie: txnCookie } }))
    expect(res.headers.get('location')).toContain('error=connection_not_active')
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
  })

  it('does not link by email when email_verified is false', async () => {
    const email = `known-${RUN}@example.test`
    const member = await payload.create({
      collection: 'members',
      data: { displayName: 'Known Member', email, status: 'active' } as never,
      overrideAccess: true,
    })
    const sub = `unverified-${RUN}`
    useSubject(sub, email)
    idp.setEmailVerified(false)
    const connection = await makeConnection('unverified')
    const res = await runFlow(String(connection.id))
    expect(res.headers.get('location')).toContain('error=email_not_verified')
    expect(await linksFor(String(connection.id), sub)).toHaveLength(0)
    expect(await oauthSessions(String(member.id))).toHaveLength(0)
    idp.setEmailVerified(true)
  })

  it('follows JWKS rotation: key2 signs successfully, retired key1 tokens fail', async () => {
    const connection = await makeConnection('rotation')
    const sub2 = `rot2-${RUN}`
    useSubject(sub2, `rot2-${RUN}@example.test`)
    idp.setSigningKey('fixture-2')
    const okRes = await runFlow(String(connection.id))
    expect(okRes.headers.get('location')).toContain('/members/settings')
    expect(await linksFor(String(connection.id), sub2)).toHaveLength(1)

    const sub1 = `rot1-${RUN}`
    useSubject(sub1, `rot1-${RUN}@example.test`)
    idp.setSigningKey('fixture-1')
    idp.retireKey('fixture-1')
    const refusedRes = await runFlow(String(connection.id))
    expect(refusedRes.headers.get('location')).toContain('/member-auth?error=')
    expect(await linksFor(String(connection.id), sub1)).toHaveLength(0)
    idp.restoreKey('fixture-1')
    idp.setSigningKey('fixture-1')
  })

  it('refuses re-login after the SSO link is revoked (no silent re-link)', async () => {
    const sub = `revoke-${RUN}`
    useSubject(sub, `revoke-${RUN}@example.test`)
    const connection = await makeConnection('revoke')
    const first = await runFlow(String(connection.id))
    expect(first.headers.get('location')).toContain('/members/settings')
    const links = await linksFor(String(connection.id), sub)
    expect(links).toHaveLength(1)
    const memberId = String(links[0].member)
    expect(await oauthSessions(memberId)).toHaveLength(1)

    expect(await revokeSsoLink(payload as never, String(connection.id), sub)).toBe(true)

    const second = await runFlow(String(connection.id))
    expect(second.headers.get('location')).toContain('error=link_revoked')
    expect(await oauthSessions(memberId)).toHaveLength(1)
    const after = await linksFor(String(connection.id), sub)
    expect(after).toHaveLength(1)
    expect(after[0].revokedAt).toBeTruthy()
  })
})
