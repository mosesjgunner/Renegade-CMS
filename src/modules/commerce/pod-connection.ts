import {
  buildTextKeyring,
  decryptTextEnvelope,
  deriveTextKey,
  encryptTextEnvelope,
  LEGACY_KEY_ID,
  reencryptTextEnvelope,
  type TextKeyring,
} from '../core/credential-envelope'
import type { PodProviderCapabilityMatrix, PodProviderAdapter } from './pod-contract'

export type PodConnectionStatus = 'active' | 'degraded' | 'disabled'

export type PodConnectionRecord = Readonly<{
  id: string
  siteId: string
  spaceId?: string
  providerKey: string
  label: string
  remoteStoreId?: string
  remoteStoreName?: string
  encryptedApiKey: string
  encryptedWebhookSecret?: string
  status: PodConnectionStatus
  capabilities: PodProviderCapabilityMatrix
  lastHealthCheckedAt?: string
  lastHealthStatus?: 'healthy' | 'degraded' | 'unavailable'
  lastHealthReason?: string
  disabledReason?: string
  createdAt: string
  updatedAt: string
}>

export type PublicPodConnectionProjection = Readonly<{
  id: string
  siteId: string
  spaceId?: string
  providerKey: string
  label: string
  remoteStoreId?: string
  remoteStoreName?: string
  redactedApiKey: string
  hasWebhookSecret: boolean
  status: PodConnectionStatus
  capabilities: PodProviderCapabilityMatrix
  lastHealthCheckedAt?: string
  lastHealthStatus?: 'healthy' | 'degraded' | 'unavailable'
  lastHealthReason?: string
  disabledReason?: string
  createdAt: string
  updatedAt: string
}>

/** Redacts sensitive credentials: shows prefix and last 4 characters only. */
export function redactSecret(secret: string): string {
  if (!secret) return ''
  const trimmed = secret.trim()
  if (trimmed.length <= 8) return '********'
  const prefix = trimmed.slice(0, 4)
  const suffix = trimmed.slice(-4)
  return `${prefix}***${suffix}`
}

function resolveKey(explicitKey?: string): Buffer {
  const configured =
    explicitKey || process.env.RENEGADE_POD_ENCRYPTION_KEY || process.env.RENEGADE_ENCRYPTION_KEY
  if (!configured && process.env.NODE_ENV === 'production') {
    throw new Error('Configure RENEGADE_POD_ENCRYPTION_KEY before using POD credentials.')
  }
  const raw = configured || 'renegade-default-32-byte-secret-dev-key!!'
  return deriveTextKey(raw)
}

/**
 * HARD-02 / HF-08: keyring for the POD credential envelopes. The
 * resolved single key (`RENEGADE_POD_ENCRYPTION_KEY`, falling back to
 * `RENEGADE_ENCRYPTION_KEY`) remains the legacy `v1` key;
 * `RENEGADE_POD_KEYRING_JSON` (falling back to the shared
 * `RENEGADE_ENCRYPTION_KEYRING_JSON`) may add keys and
 * `RENEGADE_POD_ACTIVE_KEY_ID` (falling back to
 * `RENEGADE_ENCRYPTION_ACTIVE_KEY_ID`) selects the key for new
 * envelopes. An explicit key argument keeps its single-key meaning.
 * Envelopes naming a key removed from the ring fail closed.
 */
export function resolveKeyring(explicitKey?: string): TextKeyring {
  if (explicitKey) {
    return { activeKeyId: LEGACY_KEY_ID, keys: { [LEGACY_KEY_ID]: deriveTextKey(explicitKey) } }
  }
  const keyringJson =
    process.env.RENEGADE_POD_KEYRING_JSON || process.env.RENEGADE_ENCRYPTION_KEYRING_JSON
  const activeKeyId =
    process.env.RENEGADE_POD_ACTIVE_KEY_ID || process.env.RENEGADE_ENCRYPTION_ACTIVE_KEY_ID
  if (!keyringJson && !activeKeyId) {
    return { activeKeyId: LEGACY_KEY_ID, keys: { [LEGACY_KEY_ID]: resolveKey() } }
  }
  const configured = process.env.RENEGADE_POD_ENCRYPTION_KEY || process.env.RENEGADE_ENCRYPTION_KEY
  if (!configured && process.env.NODE_ENV === 'production') {
    throw new Error('Configure RENEGADE_POD_ENCRYPTION_KEY before using POD credentials.')
  }
  return buildTextKeyring({
    primaryRaw: configured || 'renegade-default-32-byte-secret-dev-key!!',
    keyringJson,
    activeKeyId,
    label: 'RENEGADE_POD',
  })
}

export function encryptCredential(plaintext: string, explicitKey?: string): string {
  return encryptTextEnvelope(plaintext, resolveKeyring(explicitKey))
}

export function decryptCredential(envelope: string, explicitKey?: string): string {
  if (envelope.split(':').length !== 3) {
    throw new Error('Invalid encrypted credential format: expected iv:tag:ciphertext')
  }
  return decryptTextEnvelope(envelope, resolveKeyring(explicitKey))
}

/**
 * HARD-02 / HF-08: re-encrypts one stored envelope onto the active
 * keyring key. Fails closed — and the caller must leave the stored
 * envelope untouched — when the envelope's key is no longer in the
 * ring.
 */
export function reencryptCredential(
  envelope: string,
  explicitKey?: string,
): { envelope: string; rotated: boolean } {
  return reencryptTextEnvelope(envelope, resolveKeyring(explicitKey))
}

export function createPodConnection(
  input: {
    id: string
    siteId: string
    spaceId?: string
    providerKey: string
    label: string
    apiKey: string
    webhookSecret?: string
    remoteStoreId?: string
    remoteStoreName?: string
    capabilities: PodProviderCapabilityMatrix
  },
  encryptionKey?: string,
): PodConnectionRecord {
  if (!input.apiKey || input.apiKey.trim().length === 0) {
    throw new Error('Cannot create POD connection without API credentials.')
  }
  const now = new Date().toISOString()
  return {
    id: input.id,
    siteId: input.siteId,
    spaceId: input.spaceId,
    providerKey: input.providerKey,
    label: input.label,
    remoteStoreId: input.remoteStoreId,
    remoteStoreName: input.remoteStoreName,
    encryptedApiKey: encryptCredential(input.apiKey, encryptionKey),
    encryptedWebhookSecret: input.webhookSecret
      ? encryptCredential(input.webhookSecret, encryptionKey)
      : undefined,
    status: 'active',
    capabilities: input.capabilities,
    createdAt: now,
    updatedAt: now,
  }
}

export function rotatePodConnectionCredentials(
  connection: PodConnectionRecord,
  newCredentials: { apiKey: string; webhookSecret?: string },
  encryptionKey?: string,
): PodConnectionRecord {
  if (!newCredentials.apiKey || newCredentials.apiKey.trim().length === 0) {
    throw new Error('New API credentials must be non-empty.')
  }
  return {
    ...connection,
    encryptedApiKey: encryptCredential(newCredentials.apiKey, encryptionKey),
    encryptedWebhookSecret: newCredentials.webhookSecret
      ? encryptCredential(newCredentials.webhookSecret, encryptionKey)
      : connection.encryptedWebhookSecret,
    updatedAt: new Date().toISOString(),
  }
}

export function disablePodConnection(
  connection: PodConnectionRecord,
  reason: string,
): PodConnectionRecord {
  return {
    ...connection,
    status: 'disabled',
    disabledReason: reason,
    updatedAt: new Date().toISOString(),
  }
}

export async function revalidatePodConnection(
  connection: PodConnectionRecord,
  adapter: PodProviderAdapter,
): Promise<PodConnectionRecord> {
  const health = await adapter.health()
  const status: PodConnectionStatus =
    connection.status === 'disabled'
      ? 'disabled'
      : health.health === 'healthy'
        ? 'active'
        : 'degraded'

  return {
    ...connection,
    status,
    lastHealthCheckedAt: new Date().toISOString(),
    lastHealthStatus: health.health,
    lastHealthReason: health.reason,
    updatedAt: new Date().toISOString(),
  }
}

export function decryptPodConnectionCredentials(
  connection: PodConnectionRecord,
  encryptionKey?: string,
): { apiKey: string; webhookSecret?: string } {
  return {
    apiKey: decryptCredential(connection.encryptedApiKey, encryptionKey),
    webhookSecret: connection.encryptedWebhookSecret
      ? decryptCredential(connection.encryptedWebhookSecret, encryptionKey)
      : undefined,
  }
}

export function getPublicPodConnectionProjection(
  connection: PodConnectionRecord,
  encryptionKey?: string,
): PublicPodConnectionProjection {
  let redactedKey = '********'
  try {
    const raw = decryptCredential(connection.encryptedApiKey, encryptionKey)
    redactedKey = redactSecret(raw)
  } catch {
    // If decryption fails, keep redacted mask
  }

  return {
    id: connection.id,
    siteId: connection.siteId,
    spaceId: connection.spaceId,
    providerKey: connection.providerKey,
    label: connection.label,
    remoteStoreId: connection.remoteStoreId,
    remoteStoreName: connection.remoteStoreName,
    redactedApiKey: redactedKey,
    hasWebhookSecret: Boolean(connection.encryptedWebhookSecret),
    status: connection.status,
    capabilities: connection.capabilities,
    lastHealthCheckedAt: connection.lastHealthCheckedAt,
    lastHealthStatus: connection.lastHealthStatus,
    lastHealthReason: connection.lastHealthReason,
    disabledReason: connection.disabledReason,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  }
}
