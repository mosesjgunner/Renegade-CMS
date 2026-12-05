import { randomUUID } from 'node:crypto'
import { secp256k1 } from '@noble/curves/secp256k1'
import { keccak_256 } from '@noble/hashes/sha3'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { inProvenanceTransaction } from '../provenance/database'
import { signEnvelope, type Envelope } from '../provenance/signing'
import { type KeyObject } from 'node:crypto'
import {
  currentMember,
  digest,
  memberMayAuthenticate,
  opaqueToken,
  type IdentityStore,
} from './member-identity'

const providerKey = 'renegade-wallet-eip155'
const validAddress = /^0x[0-9a-fA-F]{40}$/
const validToken = /^[A-Za-z0-9_-]{43}$/
type WalletContext = { member: string; session: string; origin: string; chain: number }
type Claim = Pick<WalletContext, 'origin' | 'chain'> & {
  address: string
  token: string
  expiresAt: string
}
type Row = {
  id: string
  member?: unknown
  externalSubject?: string
  verifiedAt?: string
  revokedAt?: string | null
  metadata?: Record<string, unknown>
}
const relationId = (value: unknown) =>
  typeof value === 'string' ? value : (value as { id?: string } | null)?.id
const asIdentity = (payload: Payload) => payload as unknown as IdentityStore

export function walletMessage(claim: Claim): string {
  return [
    'Renegade CMS wallet link (v1)',
    'This signature links a wallet only. It does not sign in or authorize payment.',
    'Origin: ' + claim.origin,
    'URI: ' + claim.origin + '/members/settings',
    'Account: eip155:' + claim.chain + ':' + claim.address,
    'Action: link',
    'Nonce: ' + claim.token,
    'Expires: ' + claim.expiresAt,
  ].join('\n')
}

export function walletHash(message: string): Uint8Array {
  const bytes = Buffer.from(message, 'utf8')
  return keccak_256(
    Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n' + bytes.length), bytes]),
  )
}

export function matchesWallet(message: string, signature: string, address: string): boolean {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature) || !validAddress.test(address)) return false
  try {
    const bytes = Buffer.from(signature.slice(2), 'hex')
    const v = bytes[64]!
    if (v !== 0 && v !== 1 && v !== 27 && v !== 28) return false
    const proof = secp256k1.Signature.fromCompact(bytes.subarray(0, 64)).addRecoveryBit(
      v >= 27 ? v - 27 : v,
    )
    if (proof.hasHighS()) return false
    const publicKey = proof.recoverPublicKey(walletHash(message)).toRawBytes(false)
    const recovered =
      '0x' + Buffer.from(keccak_256(publicKey.subarray(1)).subarray(12)).toString('hex')
    return recovered === address.toLowerCase()
  } catch {
    return false
  }
}

export async function issueWalletChallenge(payload: Payload, ctx: WalletContext, address: string) {
  if (!validAddress.test(address)) throw new Error('Invalid wallet address.')
  const token = opaqueToken()
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString()
  const metadata = { address: address.toLowerCase(), origin: ctx.origin, chain: ctx.chain }
  await asIdentity(payload).create({
    collection: 'identity-tokens',
    overrideAccess: true,
    data: {
      purpose: 'wallet-nonce',
      member: ctx.member,
      tokenHash: digest(token),
      browserBindingHash: digest(ctx.session),
      expiresAt,
      metadata,
    },
  })
  return { token, message: walletMessage({ ...metadata, token, expiresAt }) }
}

async function activeLink(store: IdentityStore, member: string, id: string): Promise<Row | null> {
  const found = await store.find({
    collection: 'linked-identities',
    overrideAccess: true,
    limit: 1,
    depth: 0,
    where: {
      and: [
        { id: { equals: id } },
        { member: { equals: member } },
        { providerKey: { equals: providerKey } },
        { kind: { equals: 'wallet' } },
      ],
    },
  })
  const row = found.docs[0] as Row | undefined
  return row?.verifiedAt && !row.revokedAt ? row : null
}

export async function completeWalletLink(
  payload: Payload,
  ctx: WalletContext,
  token: string,
  signature: string,
) {
  if (!validToken.test(token)) return null
  return inProvenanceTransaction(payload, async (store, db) => {
    const identity = asIdentity(store)
    // Lock the member and live session so completion and account/session withdrawal have a single ordering.
    const members = await db.execute(
      sql`SELECT id FROM members WHERE id=${ctx.member}::uuid FOR UPDATE`,
    )
    const sessions = await db.execute(
      sql`SELECT id FROM member_sessions WHERE token_hash=${digest(ctx.session)} FOR UPDATE`,
    )
    if (
      !members.rows.length ||
      !sessions.rows.length ||
      (await currentMember(identity, ctx.session, new Date(), { touchSession: false })) !==
        ctx.member
    )
      return null
    const hit = await identity.find({
      collection: 'identity-tokens',
      overrideAccess: true,
      limit: 1,
      depth: 0,
      where: { tokenHash: { equals: digest(token) } },
    })
    const row = hit.docs[0]
    const metadata = row?.metadata as Omit<Claim, 'token' | 'expiresAt'> | undefined
    const now = new Date()
    if (
      !row ||
      row.purpose !== 'wallet-nonce' ||
      row.consumedAt ||
      relationId(row.member) !== ctx.member ||
      row.browserBindingHash !== digest(ctx.session) ||
      metadata?.origin !== ctx.origin ||
      metadata.chain !== ctx.chain ||
      !validAddress.test(metadata.address) ||
      !Number.isFinite(Date.parse(String(row.expiresAt))) ||
      Date.parse(String(row.expiresAt)) <= now.getTime() ||
      !matchesWallet(
        walletMessage({ ...metadata, token, expiresAt: String(row.expiresAt) }),
        signature,
        metadata.address,
      )
    )
      return null
    const subject = 'eip155:' + ctx.chain + ':' + metadata.address
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'rc411-wallet:' + subject}, 0))`,
    )
    const existing = await identity.find({
      collection: 'linked-identities',
      overrideAccess: true,
      limit: 1,
      depth: 0,
      where: {
        and: [{ providerKey: { equals: providerKey } }, { externalSubject: { equals: subject } }],
      },
    })
    const linked = existing.docs[0] as Row | undefined
    if (linked && relationId(linked.member) !== ctx.member) return null
    const claimed = await db.execute(sql`UPDATE identity_tokens SET consumed_at=clock_timestamp()
      WHERE id=${String(row.id)}::uuid AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING id`)
    if (!claimed.rows.length) return null
    if (linked && !linked.revokedAt) return { id: linked.id, account: subject }
    const data = {
      verifiedAt: new Date().toISOString(),
      revokedAt: null,
      metadata: { generation: randomUUID() },
    }
    const id =
      linked?.id ??
      (
        await identity.create({
          collection: 'linked-identities',
          overrideAccess: true,
          data: {
            member: ctx.member,
            kind: 'wallet',
            providerKey,
            externalSubject: subject,
            ...data,
          },
        })
      ).id
    if (linked)
      await identity.update({ collection: 'linked-identities', id, data, overrideAccess: true })
    await identity.create({
      collection: 'identity-audit-events',
      overrideAccess: true,
      data: { member: ctx.member, event: 'member.wallet.linked', details: { namespace: 'eip155' } },
    })
    return { id, account: subject }
  })
}

export async function walletCredential(
  store: IdentityStore,
  member: string,
  id: string,
  key: KeyObject,
  issuer: string,
) {
  const link = await activeLink(store, member, id)
  if (!link?.metadata?.generation) return null
  const now = Date.now()
  return signEnvelope(key, 'wallet-link', issuer, {
    id: link.id,
    account: link.externalSubject,
    generation: link.metadata.generation,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 86_400_000).toISOString(),
  })
}

/** The caller must authenticate the envelope against the configured issuer key first. */
export async function walletCredentialActive(
  store: IdentityStore,
  envelope: Envelope,
): Promise<boolean> {
  const { id, account, generation, expiresAt } = envelope.claims
  if (
    typeof id !== 'string' ||
    typeof expiresAt !== 'string' ||
    !(Date.parse(expiresAt) > Date.now())
  )
    return false
  const link = await store
    .findByID({ collection: 'linked-identities', id, overrideAccess: true })
    .catch(() => null)
  const row = link as Row | null
  if (
    !row ||
    link?.kind !== 'wallet' ||
    link.providerKey !== providerKey ||
    row.revokedAt ||
    !row.verifiedAt ||
    row.externalSubject !== account ||
    !generation ||
    row.metadata?.generation !== generation
  )
    return false
  const member = relationId(row.member)
  if (!member) return false
  const current = await store
    .findByID({ collection: 'members', id: member, overrideAccess: true })
    .catch(() => null)
  return Boolean(
    current &&
      memberMayAuthenticate(current) &&
      ['deactivatedAt', 'suspendedAt', 'deletedAt'].every(
        (field) =>
          !current[field] || Date.parse(String(current[field])) < Date.parse(row.verifiedAt!),
      ),
  )
}

export async function listWalletLinks(store: IdentityStore, member: string) {
  const found = await store.find({
    collection: 'linked-identities',
    where: { and: [{ member: { equals: member } }, { providerKey: { equals: providerKey } }] },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs
    .filter((row) => !row.revokedAt)
    .map((row) => ({ id: row.id, account: row.externalSubject }))
}
