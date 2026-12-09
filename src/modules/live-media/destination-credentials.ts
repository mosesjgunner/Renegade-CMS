import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { isPrivateAddress } from '../core/external-boundary'

export type DestinationProvider = 'custom' | 'youtube' | 'twitch'
type Credential = { ingest: string; key: string }

export const termsVersion = 1
export const relayBitrateKbps = 2700

export function destinationKey() {
  const value = process.env.LIVE_DESTINATION_ENCRYPTION_KEY ?? ''
  return /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, 'hex') : null
}

/**
 * HARD-02 / HF-08: keyring for live destination credentials.
 * `LIVE_DESTINATION_ENCRYPTION_KEY` remains the legacy `v1` key;
 * `LIVE_DESTINATION_KEYRING_JSON` may add keys as
 * `{"v2": "<64-char hex>"}` and `LIVE_DESTINATION_ACTIVE_KEY_ID`
 * selects the key for new envelopes (default `v1`). Returns null —
 * the module's existing "encryption unavailable" signal — when the
 * primary or active key is missing or malformed.
 */
export type DestinationKeyring = Readonly<{
  activeKeyId: string
  keys: Readonly<Record<string, Buffer>>
}>

export function destinationKeyring(
  env: Record<string, string | undefined> = process.env,
): DestinationKeyring | null {
  const primary = env.LIVE_DESTINATION_ENCRYPTION_KEY ?? ''
  if (!/^[a-f0-9]{64}$/i.test(primary)) return null
  const keys: Record<string, Buffer> = { v1: Buffer.from(primary, 'hex') }
  if (env.LIVE_DESTINATION_KEYRING_JSON) {
    let parsed: unknown
    try {
      parsed = JSON.parse(env.LIVE_DESTINATION_KEYRING_JSON)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    for (const [keyId, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(keyId) || typeof raw !== 'string') return null
      if (!/^[a-f0-9]{64}$/i.test(raw)) return null
      keys[keyId] = Buffer.from(raw, 'hex')
    }
  }
  const activeKeyId = env.LIVE_DESTINATION_ACTIVE_KEY_ID || 'v1'
  if (!keys[activeKeyId]) return null
  return { activeKeyId, keys }
}

export function validateTarget(provider: DestinationProvider, ingest: string, key: string) {
  if (
    !/^rtmps?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\/?$/i.test(ingest) ||
    !/^[a-z0-9_-]{1,256}$/i.test(key) ||
    ingest.length > 300
  )
    throw new Error('Invalid destination')
  const url = new URL(ingest.replace(/\/$/, ''))
  const port = Number(url.port || (url.protocol === 'rtmps:' ? 443 : 1935))
  const endpoint = `${url.protocol}//${url.hostname}:${port}`
  const localFixture =
    provider === 'custom' &&
    process.env.LIVE_DESTINATION_FIXTURE_ENDPOINTS?.split(',')
      .map((value) => value.trim())
      .includes(endpoint) === true
  if (
    !port ||
    !process.env.LIVE_DESTINATION_ENDPOINTS?.split(',')
      .map((value) => value.trim())
      .includes(endpoint)
  )
    throw new Error('Unapproved destination')
  if (
    !localFixture &&
    (url.protocol !== 'rtmps:' || url.hostname === 'localhost' || isPrivateAddress(url.hostname))
  )
    throw new Error('Destination must use RTMPS on a public endpoint')
  if (
    (provider === 'youtube' &&
      (url.protocol !== 'rtmps:' ||
        !/^(?:[a-z0-9-]+\.)+youtube\.com$/.test(url.hostname) ||
        url.pathname !== '/live2')) ||
    (provider === 'twitch' &&
      (!/^(?:[a-z0-9-]+\.)+(?:twitch\.tv|live-video\.net)$/.test(url.hostname) ||
        url.pathname !== '/app'))
  )
    throw new Error('Invalid provider destination')
  return { url, port, key, localFixture }
}

export function encryptDestination(key: Buffer, id: string, credential: Credential) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(id))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credential)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
}

export function decryptDestination(key: Buffer, id: string, encrypted: Buffer): Credential {
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12))
  decipher.setAAD(Buffer.from(id))
  decipher.setAuthTag(encrypted.subarray(12, 28))
  return JSON.parse(
    Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(),
  )
}

/**
 * HARD-02 / HF-08: key-versioned destination envelopes. New envelopes
 * are `RGK2` magic + 1-byte key-id length + key id + the legacy
 * `iv|tag|ciphertext` body, so a stored credential names the key that
 * wrote it. Legacy envelopes (no magic) decrypt with the ring's `v1`
 * key. An envelope naming a key removed from the ring throws — fail
 * closed, never a fallback to another key.
 */
const KEYRING_MAGIC = Buffer.from('RGK2', 'ascii')

export function encryptDestinationWithKeyring(
  keyring: DestinationKeyring,
  id: string,
  credential: Credential,
) {
  const keyId = keyring.activeKeyId
  const key = keyring.keys[keyId]
  if (!key) throw new Error(`Destination encryption key ${JSON.stringify(keyId)} is unavailable.`)
  if (keyId === 'v1') return encryptDestination(key, id, credential)
  const keyIdBytes = Buffer.from(keyId, 'ascii')
  return Buffer.concat([
    KEYRING_MAGIC,
    Buffer.from([keyIdBytes.length]),
    keyIdBytes,
    encryptDestination(key, id, credential),
  ])
}

export function decryptDestinationWithKeyring(
  keyring: DestinationKeyring,
  id: string,
  encrypted: Buffer,
): Credential {
  if (encrypted.subarray(0, KEYRING_MAGIC.length).equals(KEYRING_MAGIC)) {
    const keyIdLength = encrypted[KEYRING_MAGIC.length]
    const keyIdStart = KEYRING_MAGIC.length + 1
    const keyId = encrypted.subarray(keyIdStart, keyIdStart + keyIdLength).toString('ascii')
    const key = keyring.keys[keyId]
    if (!key)
      throw new Error(
        `Destination credential names key ${JSON.stringify(keyId)}, which is not in the configured keyring.`,
      )
    return decryptDestination(key, id, encrypted.subarray(keyIdStart + keyIdLength))
  }
  const legacy = keyring.keys.v1
  if (!legacy) throw new Error('The legacy (v1) destination encryption key is not configured.')
  return decryptDestination(legacy, id, encrypted)
}

/**
 * Re-encrypts one stored credential onto the ring's active key.
 * Fails closed (throws) when the credential's key is no longer in the
 * ring; callers must leave the stored bytes untouched in that case.
 */
export function reencryptDestinationWithKeyring(
  keyring: DestinationKeyring,
  id: string,
  encrypted: Buffer,
): { encrypted: Buffer; rotated: boolean } {
  const credential = decryptDestinationWithKeyring(keyring, id, encrypted)
  const current = encrypted.subarray(0, KEYRING_MAGIC.length).equals(KEYRING_MAGIC)
    ? encrypted
        .subarray(
          KEYRING_MAGIC.length + 1,
          KEYRING_MAGIC.length + 1 + encrypted[KEYRING_MAGIC.length],
        )
        .toString('ascii')
    : 'v1'
  if (current === keyring.activeKeyId) return { encrypted, rotated: false }
  return { encrypted: encryptDestinationWithKeyring(keyring, id, credential), rotated: true }
}
