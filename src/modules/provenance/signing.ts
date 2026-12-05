import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'

export type SigningPurpose = 'content-manifest' | 'wallet-link'
export type Envelope = {
  version: 1
  purpose: SigningPurpose
  issuer: string
  kid: string
  claims: Record<string, unknown>
  signature: string
}

export function canonical(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value)
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return (
      '{' +
      entries.map(([key, child]) => JSON.stringify(key) + ':' + canonical(child)).join(',') +
      '}'
    )
  }
  throw new Error('Unsupported canonical JSON value.')
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function readEd25519(encoded: string | undefined): KeyObject | null {
  if (!encoded || encoded.length > 1024) return null
  try {
    const key = createPrivateKey({
      key: Buffer.from(encoded, 'base64'),
      type: 'pkcs8',
      format: 'der',
    })
    return key.asymmetricKeyType === 'ed25519' ? key : null
  } catch {
    return null
  }
}

export function signingKey(purpose: SigningPurpose): KeyObject | null {
  const wallet = readEd25519(process.env.RENEGADE_WALLET_SIGNING_KEY)
  const content = readEd25519(process.env.RENEGADE_PROVENANCE_SIGNING_KEY)
  if (wallet && content && publicKeyRecord(wallet).kid === publicKeyRecord(content).kid) return null
  return purpose === 'wallet-link' ? wallet : content
}

export function publicKeyRecord(key: KeyObject) {
  const publicKey = key.type === 'public' ? key : createPublicKey(key)
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 key.')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  return { kid: sha256(der), algorithm: 'Ed25519' as const, spki: der.toString('base64url') }
}

export function signEnvelope(
  key: KeyObject,
  purpose: SigningPurpose,
  issuer: string,
  claims: Record<string, unknown>,
): Envelope {
  const unsigned = { version: 1 as const, purpose, issuer, kid: publicKeyRecord(key).kid, claims }
  return {
    ...unsigned,
    signature: sign(null, Buffer.from(canonical(unsigned)), key).toString('base64url'),
  }
}

export function verifyEnvelope(
  envelope: Envelope,
  trusted: KeyObject,
  purpose: SigningPurpose,
  issuer: string,
): boolean {
  try {
    const { signature, ...unsigned } = envelope
    return (
      envelope.version === 1 &&
      envelope.purpose === purpose &&
      envelope.issuer === issuer &&
      envelope.kid === publicKeyRecord(trusted).kid &&
      /^[A-Za-z0-9_-]{86}$/.test(signature) &&
      verify(
        null,
        Buffer.from(canonical(unsigned)),
        trusted.type === 'public' ? trusted : createPublicKey(trusted),
        Buffer.from(signature, 'base64url'),
      )
    )
  } catch {
    return false
  }
}
