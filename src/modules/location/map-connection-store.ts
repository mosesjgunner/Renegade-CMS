import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import {
  EncryptedCredentialBoundary,
  type CredentialEnvelope,
} from '../extensions/connection-runtime'
import { verifiedMapDisplay } from './google-foundation'

const PROVIDER = 'location.google-embed'
type Scope = {
  siteId: string
  actorId: string
  authorize: (siteId: string, access: 'read' | 'manage') => Promise<void>
}
type MapRow = {
  id: string
  site_id: string
  revision: string
  provider_key: string
  status: 'active' | 'unconfigured' | 'disconnected' | 'degraded'
  credential_ref: string | null
  credential_envelope: CredentialEnvelope | null
  tested_at: Date | null
  verification_source: 'real-provider' | 'fixture' | null
}
const safe = (row: MapRow) => ({
  id: row.id,
  siteId: row.site_id,
  status: row.status,
  providerKey: row.provider_key,
  verified: row.status === 'active' && row.verification_source === 'real-provider',
  testedAt:
    row.verification_source === 'real-provider' ? (row.tested_at?.toISOString() ?? null) : null,
})
const fields =
  'id,site_id,revision,provider_key,status,credential_ref,credential_envelope,tested_at,verification_source'
export function validMapOrigin(value: string) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.origin === value &&
      url.hostname.includes('.') &&
      !/^(?:\d+\.|localhost\.|.*\.local$)/i.test(url.hostname) &&
      url.port === ''
    )
  } catch {
    return false
  }
}
export class MapConnectionStore {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly cipher: EncryptedCredentialBoundary,
    private readonly scope: Scope,
  ) {}
  async list() {
    await this.scope.authorize(this.scope.siteId, 'read')
    const result = await this.pool.query<MapRow>(
      `SELECT ${fields} FROM extension_runtime_connections WHERE site_id=$1 AND provider_key=$2`,
      [this.scope.siteId, PROVIDER],
    )
    return result.rows.map(safe)
  }
  async configure(input: { publicKey: string; origin: string; restrictionsConfirmed: boolean }) {
    await this.scope.authorize(this.scope.siteId, 'manage')
    if (
      !validMapOrigin(input.origin) ||
      !/^AIza[A-Za-z0-9_-]{30,50}$/.test(input.publicKey) ||
      input.restrictionsConfirmed !== true
    )
      throw new Error('Restricted Maps Embed display key and site HTTPS origin required.')
    const ref = randomUUID()
    const envelope = this.cipher.encrypt({
      siteId: this.scope.siteId,
      providerKey: PROVIDER,
      credentialRef: ref,
      credentialClass: 'restricted-public-display-key',
      publicKey: input.publicKey,
      restrictedOrigin: input.origin,
      restrictedApi: 'maps.embed',
    })
    const result = await this.pool.query<MapRow>(
      `
      WITH changed AS (
        INSERT INTO extension_runtime_connections(id,site_id,provider_key,credential_ref,credential_envelope)
        VALUES($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT(site_id,provider_key) DO UPDATE SET credential_ref=EXCLUDED.credential_ref,
          credential_envelope=EXCLUDED.credential_envelope,status='unconfigured',tested_at=NULL,verification_source=NULL,
          revision=gen_random_uuid(),updated_at=now()
        RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events(id,site_id,action,outcome,subject,occurred_at)
        SELECT gen_random_uuid(),site_id,'connection.configured','allowed',
          jsonb_build_object('connectionId',id,'providerKey',provider_key,'actorId',$6::text),now() FROM changed
      ) SELECT * FROM changed`,
      [
        randomUUID(),
        this.scope.siteId,
        PROVIDER,
        ref,
        JSON.stringify(envelope),
        this.scope.actorId,
      ],
    )
    return safe(result.rows[0])
  }
  /** Accept only a trusted adapter's observation of the exact, current display
   * configuration. No production route currently registers a live adapter.
   * Fixture receipts are deliberately distinguishable and never public-ready.
   */
  async verify(
    id: string,
    origin: string,
    probe: (input: {
      siteId: string
      connectionId: string
      revision: string
      publicKey: string
      origin: string
    }) => Promise<{
      siteId: string
      connectionId: string
      revision: string
      origin: string
      source: 'fixture' | 'real-provider'
      supported: boolean
    }>,
  ) {
    await this.scope.authorize(this.scope.siteId, 'manage')
    const row = (
      await this.pool.query<MapRow>(
        `SELECT ${fields} FROM extension_runtime_connections WHERE site_id=$1 AND provider_key=$2 AND id=$3`,
        [this.scope.siteId, PROVIDER, id],
      )
    ).rows[0]
    if (!row?.credential_envelope || !row.credential_ref || !validMapOrigin(origin))
      throw new Error('Map verification unavailable.')
    const value = this.cipher.decrypt(row.credential_envelope)
    if (
      value.siteId !== this.scope.siteId ||
      value.providerKey !== PROVIDER ||
      value.credentialRef !== row.credential_ref ||
      value.credentialClass !== 'restricted-public-display-key' ||
      value.restrictedApi !== 'maps.embed' ||
      value.restrictedOrigin !== origin ||
      typeof value.publicKey !== 'string' ||
      !/^AIza[A-Za-z0-9_-]{30,50}$/.test(value.publicKey)
    )
      throw new Error('Map verification unavailable.')
    const result = await probe({
      siteId: this.scope.siteId,
      connectionId: id,
      revision: row.revision,
      publicKey: value.publicKey,
      origin,
    })
    if (
      result.siteId !== this.scope.siteId ||
      result.connectionId !== id ||
      result.revision !== row.revision ||
      result.origin !== origin ||
      !['fixture', 'real-provider'].includes(result.source) ||
      typeof result.supported !== 'boolean'
    )
      throw new Error('Invalid map verification receipt.')
    await this.scope.authorize(this.scope.siteId, 'manage')
    const updated = await this.pool.query<MapRow>(
      `
      WITH changed AS (
        UPDATE extension_runtime_connections SET status=$5,tested_at=now(),verification_source=$6,revision=gen_random_uuid(),updated_at=now()
        WHERE site_id=$1 AND provider_key=$2 AND id=$3 AND revision=$4 RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events(id,site_id,action,outcome,subject,occurred_at)
        SELECT gen_random_uuid(),site_id,'connection.tested',CASE WHEN status='active' THEN 'allowed' ELSE 'failed' END,
          jsonb_build_object('connectionId',id,'providerKey',provider_key,'actorId',$7::text,'source',verification_source),now() FROM changed
      ) SELECT * FROM changed`,
      [
        this.scope.siteId,
        PROVIDER,
        id,
        row.revision,
        result.supported ? 'active' : 'degraded',
        result.source,
        this.scope.actorId,
      ],
    )
    if (!updated.rows[0]) throw new Error('Connection changed. Test again.')
    return safe(updated.rows[0])
  }

  async disconnect(id: string) {
    await this.scope.authorize(this.scope.siteId, 'manage')
    const result = await this.pool.query<MapRow>(
      `
      WITH changed AS (
        UPDATE extension_runtime_connections SET status='disconnected', credential_ref=NULL, credential_envelope=NULL,
          tested_at=NULL, verification_source=NULL,revision=gen_random_uuid(),updated_at=now()
        WHERE site_id=$1 AND provider_key=$2 AND id=$3 RETURNING ${fields}
      ), audit AS (
        INSERT INTO integration_audit_events(id,site_id,action,outcome,subject,occurred_at)
        SELECT gen_random_uuid(),site_id,'connection.disconnected','allowed',
          jsonb_build_object('connectionId',id,'providerKey',provider_key,'actorId',$4::text),now() FROM changed
      ) SELECT * FROM changed`,
      [this.scope.siteId, PROVIDER, id, this.scope.actorId],
    )
    if (!result.rows[0]) throw new Error('Map connection unavailable.')
    return safe(result.rows[0])
  }
}
// Public document hydrator calls only with the server-derived site and its
// explicit canonical HTTPS origin. Fixture receipts are categorically excluded.
export async function readVerifiedPublicMap(
  pool: Pick<Pool, 'query'>,
  cipher: EncryptedCredentialBoundary,
  context: { siteId: string; origin: string; address: string; now: string },
) {
  if (!validMapOrigin(context.origin)) return null
  const row = (
    await pool.query<MapRow>(
      `SELECT ${fields} FROM extension_runtime_connections WHERE site_id=$1 AND provider_key=$2 AND status='active' AND verification_source='real-provider'`,
      [context.siteId, PROVIDER],
    )
  ).rows[0]
  if (!row?.credential_envelope || !row.tested_at || !row.credential_ref) return null
  try {
    const v = cipher.decrypt(row.credential_envelope)
    if (
      v.siteId !== context.siteId ||
      v.providerKey !== PROVIDER ||
      v.credentialRef !== row.credential_ref ||
      v.credentialClass !== 'restricted-public-display-key' ||
      v.restrictedApi !== 'maps.embed' ||
      typeof v.publicKey !== 'string' ||
      typeof v.restrictedOrigin !== 'string'
    )
      return null
    return verifiedMapDisplay(
      {
        siteId: context.siteId,
        connectionId: row.id,
        revision: row.revision,
        status: row.status,
        credentialClass: 'restricted-public-display-key',
        publicKey: v.publicKey,
        restrictedOrigin: v.restrictedOrigin,
        restrictedApi: 'maps.embed',
        verification: {
          source: 'real-provider',
          siteId: context.siteId,
          connectionId: row.id,
          revision: row.revision,
          observedAt: row.tested_at.toISOString(),
        },
      },
      context,
    )
  } catch {
    return null
  }
}
