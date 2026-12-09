import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * HARD-02 / HF-08: shared keyring support for the colon-format
 * AES-256-GCM text envelopes (`iv:tag:ciphertext`, base64url parts)
 * used by the social and commerce/POD credential stores.
 *
 * Wire format:
 * - Legacy envelopes are exactly `iv:tag:ciphertext` and decrypt with
 *   the ring's legacy key (key id `v1`, the pre-keyring single key).
 * - Key-versioned envelopes are `keyId.iv:tag:ciphertext`: the key id
 *   rides inside the first segment, so the envelope still has exactly
 *   three colon-separated parts. New envelopes are written in the
 *   versioned form only when the active key is not the legacy key;
 *   single-key deployments keep producing the legacy format verbatim.
 *
 * Fail-closed rules: an envelope naming a key id that is not in the
 * ring throws instead of falling back to any other key, and callers
 * must never overwrite stored ciphertext when decryption fails.
 */

export const LEGACY_KEY_ID = 'v1'
const KEY_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

export type TextKeyring = Readonly<{
  activeKeyId: string
  keys: Readonly<Record<string, Buffer>>
}>

/**
 * The pre-existing key derivation shared by the social and POD
 * modules: a 64-char hex string is the raw 32-byte key; anything else
 * is hashed with SHA-256. Preserved verbatim so existing ciphertext
 * stays decryptable.
 */
export function deriveTextKey(raw: string): Buffer {
  if (raw.length === 64 && /^[0-9a-fA-F]+$/.test(raw)) return Buffer.from(raw, 'hex')
  return createHash('sha256').update(raw).digest()
}

/**
 * Builds a text keyring. `primaryRaw` becomes the legacy `v1` key.
 * `keyringJson` may add further keys as a JSON object mapping key ids
 * to raw key strings (same derivation as the primary). `activeKeyId`
 * selects the key for new envelopes (default `v1`); it must name a key
 * present in the ring or this throws — fail closed at configuration
 * time rather than at first decrypt.
 */
export function buildTextKeyring(input: {
  primaryRaw?: string
  keyringJson?: string
  activeKeyId?: string
  label: string
}): TextKeyring {
  const keys: Record<string, Buffer> = {}
  if (input.primaryRaw) keys[LEGACY_KEY_ID] = deriveTextKey(input.primaryRaw)
  if (input.keyringJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(input.keyringJson)
    } catch {
      throw new Error(`${input.label} keyring JSON is invalid.`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error(`${input.label} keyring JSON is invalid.`)
    for (const [keyId, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (!KEY_ID_PATTERN.test(keyId) || typeof raw !== 'string' || !raw)
        throw new Error(`${input.label} keyring entry ${JSON.stringify(keyId)} is invalid.`)
      keys[keyId] = deriveTextKey(raw)
    }
  }
  const activeKeyId = input.activeKeyId || LEGACY_KEY_ID
  if (!keys[activeKeyId])
    throw new Error(
      `${input.label} active key ${JSON.stringify(activeKeyId)} is not in the keyring.`,
    )
  return { activeKeyId, keys }
}

export function encryptTextEnvelope(plaintext: string, keyring: TextKeyring): string {
  const keyId = keyring.activeKeyId
  const key = keyring.keys[keyId]
  if (!key) throw new Error(`Encryption key ${JSON.stringify(keyId)} is unavailable.`)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const ivSegment =
    keyId === LEGACY_KEY_ID ? iv.toString('base64url') : `${keyId}.${iv.toString('base64url')}`
  return `${ivSegment}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`
}

export function decryptTextEnvelope(envelope: string, keyring: TextKeyring): string {
  const parts = envelope.split(':')
  if (parts.length !== 3)
    throw new Error('Invalid encrypted credential format: expected iv:tag:ciphertext')
  const [ivSegment, tagB64, cipherB64] = parts
  const dot = ivSegment.indexOf('.')
  let key: Buffer | undefined
  let ivB64 = ivSegment
  if (dot > 0) {
    const keyId = ivSegment.slice(0, dot)
    ivB64 = ivSegment.slice(dot + 1)
    key = keyring.keys[keyId]
    if (!key)
      throw new Error(
        `Encrypted credential names key ${JSON.stringify(keyId)}, which is not in the configured keyring. Refusing to decrypt with any other key.`,
      )
  } else {
    key = keyring.keys[LEGACY_KEY_ID]
    if (!key) throw new Error('The legacy (v1) encryption key is not in the configured keyring.')
  }
  const iv = Buffer.from(ivB64, 'base64url')
  const tag = Buffer.from(tagB64, 'base64url')
  if (iv.length !== 12 || tag.length !== 16)
    throw new Error('Corrupted encryption envelope parameters')
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  decipher.setAuthTag(tag)
  return Buffer.concat([
    decipher.update(Buffer.from(cipherB64, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
}

/** The key id an envelope was written under (`v1` for legacy envelopes). */
export function textEnvelopeKeyId(envelope: string): string {
  const ivSegment = envelope.split(':')[0] ?? ''
  const dot = ivSegment.indexOf('.')
  return dot > 0 ? ivSegment.slice(0, dot) : LEGACY_KEY_ID
}

/**
 * Re-encrypts one envelope onto the ring's active key. Envelopes
 * already on the active key are returned unchanged. Envelopes whose
 * key is missing from the ring throw (fail closed) — the caller must
 * leave the stored ciphertext untouched in that case.
 */
export function reencryptTextEnvelope(
  envelope: string,
  keyring: TextKeyring,
): { envelope: string; rotated: boolean } {
  if (textEnvelopeKeyId(envelope) === keyring.activeKeyId) return { envelope, rotated: false }
  const plaintext = decryptTextEnvelope(envelope, keyring)
  return { envelope: encryptTextEnvelope(plaintext, keyring), rotated: true }
}
