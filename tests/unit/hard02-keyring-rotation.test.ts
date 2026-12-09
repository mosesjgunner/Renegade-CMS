import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decryptCredential,
  encryptCredential,
  reencryptCredential,
} from '../../src/modules/commerce/pod-connection'
import {
  decryptTextEnvelope,
  encryptTextEnvelope,
  buildTextKeyring,
} from '../../src/modules/core/credential-envelope'
import { enterpriseIdpKeyring } from '../../src/modules/identity/enterprise-idp'
import {
  decryptDestination,
  decryptDestinationWithKeyring,
  destinationKeyring,
  encryptDestination,
  encryptDestinationWithKeyring,
  reencryptDestinationWithKeyring,
} from '../../src/modules/live-media/destination-credentials'
import { decryptSecret, encryptSecret, reencryptSecret } from '../../src/modules/social/security'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const LIVE_A = 'a1'.repeat(32)
const LIVE_B = 'b2'.repeat(32)
const B64_A = Buffer.alloc(32, 7).toString('base64url')
const B64_B = Buffer.alloc(32, 9).toString('base64url')

afterEach(() => vi.unstubAllEnvs())

describe('shared text keyring helper', () => {
  const ring = buildTextKeyring({
    primaryRaw: KEY_A,
    keyringJson: JSON.stringify({ v2: KEY_B }),
    activeKeyId: 'v2',
    label: 'TEST',
  })

  it('encrypts with the new key and still decrypts old envelopes after rotation', () => {
    const legacy = buildTextKeyring({ primaryRaw: KEY_A, label: 'TEST' })
    const oldEnvelope = encryptTextEnvelope('old-secret', legacy)
    expect(oldEnvelope.split(':')).toHaveLength(3)
    expect(oldEnvelope).not.toContain('.')
    expect(decryptTextEnvelope(oldEnvelope, ring)).toBe('old-secret')

    const fresh = encryptTextEnvelope('new-secret', ring)
    expect(fresh.startsWith('v2.')).toBe(true)
    expect(fresh.split(':')).toHaveLength(3)
    expect(decryptTextEnvelope(fresh, ring)).toBe('new-secret')
    // The old single-key ring cannot read the new envelope.
    expect(() => decryptTextEnvelope(fresh, legacy)).toThrow(/not in the configured keyring/)
  })

  it('rejects tampered ciphertext', () => {
    const envelope = encryptTextEnvelope('tamper-me', ring)
    const [iv, tag, ct] = envelope.split(':')
    const flipped = `${iv}:${tag}:${ct.startsWith('A') ? 'B' : 'A'}${ct.slice(1)}`
    expect(() => decryptTextEnvelope(flipped, ring)).toThrow()
  })

  it('fails closed for an unknown key id instead of trying other keys', () => {
    const stranger = buildTextKeyring({
      primaryRaw: KEY_A,
      keyringJson: JSON.stringify({ v9: 'c'.repeat(64) }),
      activeKeyId: 'v9',
      label: 'TEST',
    })
    const envelope = encryptTextEnvelope('orphan', stranger)
    expect(() => decryptTextEnvelope(envelope, ring)).toThrow(/not in the configured keyring/)
  })

  it('rejects an active key id that is not in the ring at build time', () => {
    expect(() => buildTextKeyring({ primaryRaw: KEY_A, activeKeyId: 'v7', label: 'TEST' })).toThrow(
      /not in the keyring/,
    )
  })
})

describe('social envelope keyring (RENEGADE_ENCRYPTION_KEY*)', () => {
  it('rotates: old envelopes decrypt, new envelopes carry the new key id, re-encryption migrates', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', KEY_A)
    const before = encryptSecret('social-secret')
    expect(before.split(':')).toHaveLength(3)

    vi.stubEnv('RENEGADE_ENCRYPTION_KEYRING_JSON', JSON.stringify({ v2: KEY_B }))
    vi.stubEnv('RENEGADE_ENCRYPTION_ACTIVE_KEY_ID', 'v2')
    expect(decryptSecret(before)).toBe('social-secret')
    const after = encryptSecret('social-secret-2')
    expect(after.startsWith('v2.')).toBe(true)
    expect(decryptSecret(after)).toBe('social-secret-2')

    const migrated = reencryptSecret(before)
    expect(migrated.rotated).toBe(true)
    expect(migrated.envelope.startsWith('v2.')).toBe(true)
    expect(decryptSecret(migrated.envelope)).toBe('social-secret')
    expect(reencryptSecret(migrated.envelope).rotated).toBe(false)
  })

  it('fails closed when the envelope key has been removed from the ring', () => {
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', KEY_A)
    vi.stubEnv('RENEGADE_ENCRYPTION_KEYRING_JSON', JSON.stringify({ v2: KEY_B }))
    vi.stubEnv('RENEGADE_ENCRYPTION_ACTIVE_KEY_ID', 'v2')
    const envelope = encryptSecret('doomed')
    vi.stubEnv('RENEGADE_ENCRYPTION_KEYRING_JSON', '')
    vi.stubEnv('RENEGADE_ENCRYPTION_ACTIVE_KEY_ID', '')
    expect(() => decryptSecret(envelope)).toThrow(/not in the configured keyring/)
    expect(() => reencryptSecret(envelope)).toThrow()
  })
})

describe('POD envelope keyring (RENEGADE_POD_*)', () => {
  it('rotates: old envelopes decrypt, new envelopes carry the new key id, re-encryption migrates', () => {
    vi.stubEnv('RENEGADE_POD_ENCRYPTION_KEY', KEY_A)
    vi.stubEnv('RENEGADE_ENCRYPTION_KEY', '')
    const before = encryptCredential('pod-api-key')
    expect(before.split(':')).toHaveLength(3)

    vi.stubEnv('RENEGADE_POD_KEYRING_JSON', JSON.stringify({ v2: KEY_B }))
    vi.stubEnv('RENEGADE_POD_ACTIVE_KEY_ID', 'v2')
    expect(decryptCredential(before)).toBe('pod-api-key')
    const after = encryptCredential('pod-api-key-2')
    expect(after.startsWith('v2.')).toBe(true)
    expect(decryptCredential(after)).toBe('pod-api-key-2')

    const migrated = reencryptCredential(before)
    expect(migrated.rotated).toBe(true)
    expect(decryptCredential(migrated.envelope)).toBe('pod-api-key')
  })

  it('rejects tampered ciphertext and unknown key ids', () => {
    vi.stubEnv('RENEGADE_POD_ENCRYPTION_KEY', KEY_A)
    vi.stubEnv('RENEGADE_POD_KEYRING_JSON', JSON.stringify({ v2: KEY_B }))
    vi.stubEnv('RENEGADE_POD_ACTIVE_KEY_ID', 'v2')
    const envelope = encryptCredential('pod-tamper')
    const [iv, tag, ct] = envelope.split(':')
    expect(() =>
      decryptCredential(`${iv}:${tag}:${ct.startsWith('A') ? 'B' : 'A'}${ct.slice(1)}`),
    ).toThrow()

    const stranger = encryptCredential('pod-orphan', 'c'.repeat(64))
    // Single explicit key still works for its own envelopes…
    expect(decryptCredential(stranger, 'c'.repeat(64))).toBe('pod-orphan')
    // …but the configured ring refuses an envelope whose key it lacks.
    const ringEnvelope = encryptCredential('pod-ring')
    vi.stubEnv('RENEGADE_POD_KEYRING_JSON', '')
    vi.stubEnv('RENEGADE_POD_ACTIVE_KEY_ID', '')
    expect(() => decryptCredential(ringEnvelope)).toThrow(/not in the configured keyring/)
    void stranger
  })
})

describe('live destination credential keyring (LIVE_DESTINATION_*)', () => {
  const credential = { ingest: 'rtmps://example.com/live2', key: 'stream-key-1' }

  it('keeps legacy binary envelopes byte-compatible and decryptable', () => {
    const keyring = destinationKeyring({
      LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A,
      LIVE_DESTINATION_KEYRING_JSON: JSON.stringify({ v2: LIVE_B }),
      LIVE_DESTINATION_ACTIVE_KEY_ID: 'v2',
    })!
    const legacy = encryptDestination(Buffer.from(LIVE_A, 'hex'), 'dest-1', credential)
    expect(decryptDestinationWithKeyring(keyring, 'dest-1', legacy)).toEqual(credential)
    // The pre-keyring single-key path still reads its own envelopes.
    expect(decryptDestination(Buffer.from(LIVE_A, 'hex'), 'dest-1', legacy)).toEqual(credential)
    // Active v1 writes the legacy format verbatim.
    const v1Ring = destinationKeyring({ LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A })!
    expect(encryptDestinationWithKeyring(v1Ring, 'dest-1', credential).equals(legacy)).toBe(false)
    expect(
      decryptDestination(
        Buffer.from(LIVE_A, 'hex'),
        'dest-1',
        encryptDestinationWithKeyring(v1Ring, 'dest-1', credential),
      ),
    ).toEqual(credential)
  })

  it('encrypts with the new key after rotation and re-encrypts legacy credentials onto it', () => {
    const keyring = destinationKeyring({
      LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A,
      LIVE_DESTINATION_KEYRING_JSON: JSON.stringify({ v2: LIVE_B }),
      LIVE_DESTINATION_ACTIVE_KEY_ID: 'v2',
    })!
    const fresh = encryptDestinationWithKeyring(keyring, 'dest-2', credential)
    expect(fresh.subarray(0, 4).toString('ascii')).toBe('RGK2')
    expect(decryptDestinationWithKeyring(keyring, 'dest-2', fresh)).toEqual(credential)
    // The old single key alone cannot read a v2 envelope.
    expect(() => decryptDestination(Buffer.from(LIVE_A, 'hex'), 'dest-2', fresh)).toThrow()

    const legacy = encryptDestination(Buffer.from(LIVE_A, 'hex'), 'dest-2', credential)
    const migrated = reencryptDestinationWithKeyring(keyring, 'dest-2', legacy)
    expect(migrated.rotated).toBe(true)
    expect(decryptDestinationWithKeyring(keyring, 'dest-2', migrated.encrypted)).toEqual(credential)
    expect(reencryptDestinationWithKeyring(keyring, 'dest-2', migrated.encrypted).rotated).toBe(
      false,
    )
  })

  it('fails closed for unknown key ids, tampering, and bad ring configuration', () => {
    const keyring = destinationKeyring({
      LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A,
      LIVE_DESTINATION_KEYRING_JSON: JSON.stringify({ v2: LIVE_B }),
      LIVE_DESTINATION_ACTIVE_KEY_ID: 'v2',
    })!
    const fresh = encryptDestinationWithKeyring(keyring, 'dest-3', credential)
    const shrunk = destinationKeyring({ LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A })!
    expect(() => decryptDestinationWithKeyring(shrunk, 'dest-3', fresh)).toThrow(
      /not in the configured keyring/,
    )
    const tampered = Buffer.from(fresh)
    tampered[tampered.length - 1] ^= 0xff
    expect(() => decryptDestinationWithKeyring(keyring, 'dest-3', tampered)).toThrow()
    expect(destinationKeyring({ LIVE_DESTINATION_ENCRYPTION_KEY: 'nope' })).toBeNull()
    expect(
      destinationKeyring({
        LIVE_DESTINATION_ENCRYPTION_KEY: LIVE_A,
        LIVE_DESTINATION_ACTIVE_KEY_ID: 'v9',
      }),
    ).toBeNull()
  })
})

describe('enterprise IdP keyring builder', () => {
  it('defaults to v1 and honors ring + active id additions', () => {
    expect(enterpriseIdpKeyring({})).toBeNull()
    expect(enterpriseIdpKeyring({ ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL: B64_A })).toEqual({
      activeKeyId: 'v1',
      keys: { v1: B64_A },
    })
    expect(
      enterpriseIdpKeyring({
        ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL: B64_A,
        ENTERPRISE_IDP_KEYRING_JSON: JSON.stringify({ v2: B64_B }),
        ENTERPRISE_IDP_ACTIVE_KEY_ID: 'v2',
      }),
    ).toEqual({ activeKeyId: 'v2', keys: { v1: B64_A, v2: B64_B } })
    expect(
      enterpriseIdpKeyring({
        ENTERPRISE_IDP_CREDENTIAL_KEY_BASE64URL: B64_A,
        ENTERPRISE_IDP_ACTIVE_KEY_ID: 'v9',
      }),
    ).toBeNull()
  })
})
