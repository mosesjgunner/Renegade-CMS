import config from '@payload-config'
import { getPayload } from 'payload'
import {
  currentMember,
  readMemberSession,
  verifyCsrf,
  type IdentityStore,
} from '@/modules/identity/member-identity'
import {
  completeWalletLink,
  issueWalletChallenge,
  listWalletLinks,
  walletCredential,
  walletCredentialActive,
} from '@/modules/identity/wallet-link'
import { rc411Origin, walletChain } from '@/modules/provenance/config'
import {
  publicKeyRecord,
  signingKey,
  verifyEnvelope,
  type Envelope,
} from '@/modules/provenance/signing'
import { readSmallJson, walletRateLimit } from '@/modules/provenance/http'

export const runtime = 'nodejs'
const response = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request) {
  const chain = walletChain()
  const key = signingKey('wallet-link')
  if (!chain || !key) return response({ enabled: false })
  const payload = await getPayload({ config })
  const store = payload as unknown as IdentityStore
  const member = await currentMember(store, readMemberSession(request.headers), new Date(), {
    touchSession: false,
  })
  return response({
    enabled: true,
    chain,
    issuer: rc411Origin(),
    key: publicKeyRecord(key),
    links: member ? await listWalletLinks(store, member) : [],
  })
}

export async function POST(request: Request) {
  const chain = walletChain()
  const key = signingKey('wallet-link')
  if (!chain || !key) return response({ error: 'Wallet linking is disabled.' }, 503)
  const origin = rc411Origin()
  const action = new URL(request.url).searchParams.get('action')
  const status = action === 'status'
  const session = readMemberSession(request.headers)
  if (
    !status &&
    (!session || request.headers.get('origin') !== origin || !verifyCsrf(request.headers))
  )
    return response({ error: 'A same-origin member session is required.' }, 403)
  const payload = await getPayload({ config })
  const store = payload as unknown as IdentityStore
  try {
    const member = status
      ? null
      : await currentMember(store, session, new Date(), { touchSession: false })
    if (!status && !member) return response({ error: 'Sign in first.' }, 401)
    if (!walletRateLimit(status ? 'wallet-status' : 'wallet:' + member, !status))
      return response({ error: 'Try again in a minute.' }, 429)
    const input = await readSmallJson(request)
    if (status) {
      const envelope = input.credential as Envelope
      if (!verifyEnvelope(envelope, key, 'wallet-link', origin))
        return response({ status: 'not_verified' }, 400)
      return response({
        status: (await walletCredentialActive(store, envelope)) ? 'active' : 'inactive',
      })
    }
    const ctx = { member: member!, session: session!, origin, chain }
    if (action === 'challenge' && typeof input.address === 'string')
      return response(await issueWalletChallenge(payload, ctx, input.address))
    if (
      action === 'complete' &&
      typeof input.token === 'string' &&
      typeof input.signature === 'string'
    ) {
      const linked = await completeWalletLink(payload, ctx, input.token, input.signature)
      return linked ? response(linked) : response({ error: 'Wallet proof was not accepted.' }, 400)
    }
    if (action === 'credential' && typeof input.id === 'string') {
      const credential = await walletCredential(store, ctx.member, input.id, key, origin)
      return credential
        ? response({ credential })
        : response({ error: 'Active link not found.' }, 404)
    }
    return response({ error: 'Invalid wallet request.' }, 400)
  } catch {
    return response({ error: 'Wallet operation could not be completed.' }, 400)
  }
}
