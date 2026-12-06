/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { exportJWK, importPKCS8, importSPKI, SignJWT } from 'jose'

/**
 * Loopback fixture OIDC IdP for enterprise-SSO tests (extracted from
 * rc321-identity-journey in RC4-12). Enforces PKCE (S256), echoes the
 * authorize-request nonce, sets `aud` to the token request's client_id,
 * and carries test controls for the RC4-12 negative cases:
 * - two signing keys (kids `fixture-1` / `fixture-2`) with rotation:
 *   choose the signing key, retire a key from the published JWKS;
 * - `email_verified` claim control;
 * - audience / nonce overrides to mint deliberately wrong tokens.
 */
export type FixtureIdp = {
  issuer: string
  server: Server
  stop: () => Promise<void>
  setSigningKey: (kid: 'fixture-1' | 'fixture-2') => void
  retireKey: (kid: 'fixture-1' | 'fixture-2') => void
  restoreKey: (kid: 'fixture-1' | 'fixture-2') => void
  setEmailVerified: (value: boolean) => void
  setSubject: (subject: string) => void
  setEmail: (email: string) => void
  /** When set, tokens carry this audience instead of the client_id. */
  setAudienceOverride: (audience: string | null) => void
  /** When set, tokens carry this nonce instead of echoing the request nonce. */
  setNonceOverride: (nonce: string | null) => void
}

export async function startFixtureIdp(options: {
  subject: string
  email: string
  name?: string
}): Promise<FixtureIdp> {
  const keys = {
    'fixture-1': generateKeyPairSync('rsa', { modulusLength: 2048 }),
    'fixture-2': generateKeyPairSync('rsa', { modulusLength: 2048 }),
  } as const
  const privatePems: Record<string, string> = {}
  const jwks: Record<string, any> = {}
  for (const kid of ['fixture-1', 'fixture-2'] as const) {
    privatePems[kid] = keys[kid].privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const publicPem = keys[kid].publicKey.export({ type: 'spki', format: 'pem' }).toString()
    jwks[kid] = {
      ...(await exportJWK(await importSPKI(publicPem, 'RS256'))),
      kid,
      alg: 'RS256',
      use: 'sig',
    }
  }

  const state = {
    signingKid: 'fixture-1' as 'fixture-1' | 'fixture-2',
    retired: new Set<string>(),
    emailVerified: true,
    subject: options.subject,
    email: options.email,
    audienceOverride: null as string | null,
    nonceOverride: null as string | null,
  }
  const pendingCodes = new Map<string, { challenge: string; nonce?: string }>()
  let issuer = ''

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', issuer)
    if (url.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks.json`,
        }),
      )
      return
    }
    if (url.pathname === '/jwks.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          keys: Object.entries(jwks)
            .filter(([kid]) => !state.retired.has(kid))
            .map(([, jwk]) => jwk),
        }),
      )
      return
    }
    if (url.pathname === '/authorize') {
      const code = `code-${randomUUID()}`
      pendingCodes.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        nonce: url.searchParams.get('nonce') ?? undefined,
      })
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '')
      redirect.searchParams.set('code', code)
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '')
      redirect.searchParams.set('scope', url.searchParams.get('scope') ?? 'openid')
      res.writeHead(302, { location: redirect.toString() })
      res.end()
      return
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const raw = await new Promise<string>((resolve) => {
        let data = ''
        req.on('data', (chunk) => (data += chunk))
        req.on('end', () => resolve(data))
      })
      const form = new URLSearchParams(raw)
      const code = form.get('code') ?? ''
      const pending = pendingCodes.get(code)
      const verifier = form.get('code_verifier') ?? ''
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      if (!pending || pending.challenge !== challenge) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_grant' }))
        return
      }
      pendingCodes.delete(code)
      const nonce = state.nonceOverride ?? pending.nonce
      const idToken = await new SignJWT({
        email: state.email,
        name: options.name ?? 'SSO Fixture User',
        email_verified: state.emailVerified,
        ...(nonce ? { nonce } : {}),
      })
        .setProtectedHeader({ alg: 'RS256', kid: state.signingKid })
        .setIssuer(issuer)
        .setSubject(state.subject)
        .setAudience(state.audienceOverride ?? form.get('client_id') ?? '')
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + 600)
        .sign(await importPKCS8(privatePems[state.signingKid]!, 'RS256'))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({ id_token: idToken, access_token: 'fixture-access', token_type: 'Bearer' }),
      )
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  issuer = `http://127.0.0.1:${port}`

  return {
    issuer,
    server,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
    setSigningKey: (kid) => {
      state.signingKid = kid
    },
    retireKey: (kid) => {
      state.retired.add(kid)
    },
    restoreKey: (kid) => {
      state.retired.delete(kid)
    },
    setEmailVerified: (value) => {
      state.emailVerified = value
    },
    setSubject: (subject) => {
      state.subject = subject
    },
    setEmail: (email) => {
      state.email = email
    },
    setAudienceOverride: (audience) => {
      state.audienceOverride = audience
    },
    setNonceOverride: (nonce) => {
      state.nonceOverride = nonce
    },
  }
}
