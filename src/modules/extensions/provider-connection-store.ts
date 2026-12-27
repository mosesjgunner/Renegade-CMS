import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'

import {
  connectionProjection,
  EncryptedCredentialBoundary,
  ProviderConnectionRuntime,
  type ConnectionCredentialStore,
  type CredentialEnvelope,
  type ProviderConnection,
} from './connection-runtime'
import { ProviderVerificationDeferred, type ProviderAdapter } from './contracts'

type ProviderKey = 'stock.pexels' | 'stock.pixabay'
type Access = 'read' | 'manage'
type Scope = {
  siteId: string
  actorId: string
  authorize: (siteId: string, access: Access) => Promise<void>
}
type Row = {
  id: string
  site_id: string
  provider_key: ProviderKey
  status: 'unconfigured' | 'active' | 'degraded' | 'disconnected'
  credential_ref: string | null
  revision: string
  tested_at: Date | null
}
const fields = 'id, site_id, provider_key, status, credential_ref, tested_at, revision'
const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const label = (key: ProviderKey) => (key === 'stock.pexels' ? 'Pexels' : 'Pixabay')
const allowedProvider = (key: string): key is ProviderKey =>
  key === 'stock.pexels' || key === 'stock.pixabay'
const shape = (row: Row): ProviderConnection => {
  const testedAt = row.tested_at?.toISOString() ?? null
  return {
    id: row.id,
    siteId: row.site_id,
    providerKey: row.provider_key,
    externalAccountId: row.id,
    label: label(row.provider_key),
    status: row.status,
    credentialRef: row.credential_ref,
    encryptedSecretRef: null,
    scopes: row.status === 'active' ? ['stock.search'] : [],
    expiresAt: null,
    refreshMetadata: null,
    capabilities:
      row.status === 'active' && testedAt
        ? [{ key: 'media.stock.search', support: 'supported', observedAt: testedAt }]
        : [],
    lastHealthCheckAt: testedAt,
    lastError:
      row.status === 'degraded'
        ? { code: 'unavailable', message: 'Provider verification failed.', retryable: true }
        : null,
    auditEventIds: [],
  }
}

/** The existing extension-runtime connection contract backed by PostgreSQL.
 * Only a trusted server caller constructs the scope and authorization callback.
 * Management and content-use rights are distinct. No provider adapter or HTTP
 * route is registered here, and saving a credential never enables a provider.
 */
export class PostgresProviderConnectionStore {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly cipher: EncryptedCredentialBoundary,
    private readonly scope: Scope,
  ) {}

  private async authorize(access: Access) {
    if (!isUuid(this.scope.siteId) || !this.scope.actorId || this.scope.actorId.length > 128)
      throw new Error('Provider connection is not authorized.')
    await this.scope.authorize(this.scope.siteId, access)
  }

  async list() {
    await this.authorize('read')
    const result = await this.pool.query<Row>(
      `SELECT ${fields} FROM extension_runtime_connections WHERE site_id = $1 AND provider_key IN ('stock.pexels','stock.pixabay') ORDER BY provider_key`,
      [this.scope.siteId],
    )
    return result.rows.map((row) => connectionProjection(shape(row)))
  }

  async findConnection(siteId: string, connectionId: string): Promise<ProviderConnection | null> {
    await this.authorize('read')
    if (siteId !== this.scope.siteId || !isUuid(connectionId)) return null
    return this.find(connectionId)
  }

  private async findRow(connectionId: string) {
    const row = (
      await this.pool.query<Row>(
        `SELECT ${fields} FROM extension_runtime_connections WHERE site_id = $1 AND id = $2 AND provider_key IN ('stock.pexels','stock.pixabay')`,
        [this.scope.siteId, connectionId],
      )
    ).rows[0]
    return row ?? null
  }

  private async find(connectionId: string) {
    const row = await this.findRow(connectionId)
    return row ? shape(row) : null
  }

  /** Atomic replacement of credential + state. A key edit invalidates every
   * previous test and selection. The audit record is committed in the same
   * statement; no raw key, envelope or provider error is ever recorded. */
  async configure(provider: string, apiKey: string) {
    await this.authorize('manage')
    if (
      !allowedProvider(provider) ||
      typeof apiKey !== 'string' ||
      !/^[A-Za-z0-9_-]{4,256}$/.test(apiKey)
    )
      throw new Error('Invalid provider configuration.')
    const ref = randomUUID()
    const envelope = this.cipher.encrypt({
      apiKey,
      siteId: this.scope.siteId,
      providerKey: provider,
      credentialRef: ref,
    })
    const result = await this.pool.query<Row>(
      `WITH changed AS (
        INSERT INTO extension_runtime_connections (id, site_id, provider_key, credential_ref, credential_envelope)
        VALUES ($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT (site_id, provider_key) DO UPDATE SET
          credential_ref = EXCLUDED.credential_ref, credential_envelope = EXCLUDED.credential_envelope,
          status = 'unconfigured', tested_at = NULL, revision = gen_random_uuid(), updated_at = now()
        RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events (id, site_id, action, outcome, subject, occurred_at)
        SELECT gen_random_uuid(), site_id, 'connection.configured', 'allowed',
          jsonb_build_object('connectionId', id, 'providerKey', provider_key, 'actorId', $6::text), now()
        FROM changed
      ) SELECT * FROM changed`,
      [
        randomUUID(),
        this.scope.siteId,
        provider,
        ref,
        JSON.stringify(envelope),
        this.scope.actorId,
      ],
    )
    return connectionProjection(shape(result.rows[0]))
  }

  /** Scoped credential-store port for the canonical runtime. It can only get
   * the exact current reference of this connection. Writes use atomic methods
   * above/below rather than the runtime's separate put/delete sequence. */
  private credentialStore(
    connection: ProviderConnection,
    forTest = false,
  ): ConnectionCredentialStore {
    return {
      put: async () => {
        throw new Error('Use atomic provider configuration.')
      },
      delete: async () => {
        throw new Error('Use atomic provider disconnect.')
      },
      get: async (ref): Promise<CredentialEnvelope | null> => {
        if (
          connection.siteId !== this.scope.siteId ||
          !isUuid(connection.id) ||
          !isUuid(ref) ||
          ref !== connection.credentialRef
        )
          return null
        const row = (
          await this.pool.query<{ credential_envelope: CredentialEnvelope }>(
            `SELECT credential_envelope FROM extension_runtime_connections
           WHERE site_id = $1 AND id = $2 AND provider_key = $3 AND credential_ref = $4
             AND (status = 'active' OR ($5 AND status IN ('unconfigured','degraded')))`,
            [this.scope.siteId, connection.id, connection.providerKey, ref, forTest],
          )
        ).rows[0]
        return row?.credential_envelope ?? null
      },
    }
  }

  private async readCredential(connection: ProviderConnection, forTest = false) {
    const runtime = new ProviderConnectionRuntime(
      [],
      this.credentialStore(connection, forTest),
      this.cipher,
    )
    const data = await runtime.credential(connection)
    if (
      !data ||
      data.siteId !== this.scope.siteId ||
      data.providerKey !== connection.providerKey ||
      data.credentialRef !== connection.credentialRef ||
      typeof data.apiKey !== 'string' ||
      !/^[A-Za-z0-9_-]{4,256}$/.test(data.apiKey)
    )
      return null
    return { apiKey: data.apiKey }
  }

  async credential(connection: ProviderConnection) {
    await this.authorize('read')
    if (!allowedProvider(connection.providerKey)) return null
    return this.readCredential(connection)
  }

  /** Trusted adapter factory runs the existing runtime test. The factory is
   * internal dependency injection, not request data. There are no stock
   * transport adapters registered by this slice. CAS rejects a stale result
   * after disconnect, key edit or another test has completed. */
  async testConnection(
    connectionId: string,
    adapterFactory: (credential: { apiKey: string }) => ProviderAdapter,
  ) {
    await this.authorize('manage')
    if (!isUuid(connectionId)) throw new Error('Connection unavailable.')
    const row = await this.findRow(connectionId)
    const connection = row ? shape(row) : null
    if (!row || !connection?.credentialRef) throw new Error('Connection unavailable.')
    const credential = await this.readCredential(connection, true)
    if (!credential) throw new Error('Connection unavailable.')
    let adapter: ProviderAdapter
    try {
      adapter = adapterFactory(credential)
    } catch {
      throw new Error('Provider verification unavailable.')
    }
    if (adapter.contract.key !== connection.providerKey) throw new Error('Connection unavailable.')
    const port = this.credentialStore(connection, true)
    const runtime = new ProviderConnectionRuntime([adapter], port, this.cipher)
    let tested: ProviderConnection
    try {
      tested = await runtime.test(connection, new Date().toISOString())
    } catch (error) {
      if (!(error instanceof ProviderVerificationDeferred)) throw error
      // No fresh provider observation: preserve the exact prior state and
      // timestamp, without recording a tested receipt or extending its age.
      // Recheck permissions and the credential/revision before returning it.
      await this.authorize('manage')
      const current = await this.pool.query<Row>(
        `SELECT ${fields} FROM extension_runtime_connections
         WHERE site_id = $1 AND id = $2 AND credential_ref = $3 AND revision = $4`,
        [this.scope.siteId, connectionId, connection.credentialRef, row.revision],
      )
      if (!current.rows[0]) throw new Error('Connection changed. Test again.')
      return {
        ...connectionProjection(shape(current.rows[0])),
        verificationDeferred: true as const,
      }
    }
    const active =
      tested.status === 'active' &&
      tested.capabilities.some(
        (capability) =>
          capability.key === 'media.stock.search' && capability.support === 'supported',
      )
    await this.authorize('manage')
    const result = await this.pool.query<Row>(
      `WITH changed AS (
        UPDATE extension_runtime_connections SET status = $5, tested_at = now(), revision = gen_random_uuid(), updated_at = now()
        WHERE site_id = $1 AND id = $2 AND credential_ref = $3
          AND revision = $4
        RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events (id, site_id, action, outcome, subject, occurred_at)
        SELECT gen_random_uuid(), site_id, 'connection.tested',
          CASE WHEN status = 'active' THEN 'allowed' ELSE 'failed' END,
          jsonb_build_object('connectionId', id, 'providerKey', provider_key, 'actorId', $6::text), now()
        FROM changed
      ) SELECT * FROM changed`,
      [
        this.scope.siteId,
        connectionId,
        connection.credentialRef,
        row.revision,
        active ? 'active' : 'degraded',
        this.scope.actorId,
      ],
    )
    if (!result.rows[0]) throw new Error('Connection changed. Test again.')
    return connectionProjection(shape(result.rows[0]))
  }

  async disconnect(connectionId: string) {
    await this.authorize('manage')
    if (!isUuid(connectionId)) throw new Error('Connection unavailable.')
    const result = await this.pool.query<Row>(
      `WITH changed AS (
        UPDATE extension_runtime_connections SET status = 'disconnected', credential_ref = NULL,
          credential_envelope = NULL, tested_at = NULL, revision = gen_random_uuid(), updated_at = now()
        WHERE site_id = $1 AND id = $2 AND provider_key IN ('stock.pexels','stock.pixabay')
        RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events (id, site_id, action, outcome, subject, occurred_at)
        SELECT gen_random_uuid(), site_id, 'connection.disconnected', 'allowed',
          jsonb_build_object('connectionId', id, 'providerKey', provider_key, 'actorId', $3::text), now()
        FROM changed
      ) SELECT * FROM changed`,
      [this.scope.siteId, connectionId, this.scope.actorId],
    )
    if (!result.rows[0]) throw new Error('Connection unavailable.')
    return connectionProjection(shape(result.rows[0]))
  }
}
