import { randomUUID, type KeyObject } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { inProvenanceTransaction } from './database'
import { withPublicArticle } from './public-release'
import { canonical, publicKeyRecord, sha256, signEnvelope } from './signing'

export async function issueContentManifest(
  payload: Payload,
  contentId: string,
  site: string,
  issuer: string,
  key: KeyObject,
) {
  return withPublicArticle(
    payload,
    contentId,
    site,
    async ({ content, revision, revisionId, db }) => {
      const path = content.canonicalPath
      const text = (revision.document as { plainTextProjection?: unknown } | null)
        ?.plainTextProjection
      if (
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        path.startsWith('//') ||
        new URL(path, issuer).origin !== issuer ||
        typeof text !== 'string' ||
        Buffer.byteLength(text) > 1_000_000
      )
        return null
      const publicPayload = { kind: 'article-plain-text-v1', text }
      const publicKey = publicKeyRecord(key)
      // Only an artifact-specific ID is public; no internal post, user, or revision IDs.
      const artifact = randomUUID()
      const payloadHash = sha256(canonical(publicPayload))
      const envelope = signEnvelope(key, 'content-manifest', issuer, {
        artifact,
        revision: revision.sequence,
        path,
        payloadHash,
        issuedAt: new Date().toISOString(),
      })
      await db.execute(sql`INSERT INTO rc411_manifests (id, content_id, revision_id, kid, issuer, envelope, public_payload, public_key)
      VALUES (${artifact}, ${contentId}, ${revisionId}, ${publicKey.kid}, ${issuer},
        ${JSON.stringify(envelope)}::jsonb, ${JSON.stringify(publicPayload)}::jsonb, ${JSON.stringify(publicKey)}::jsonb)
      ON CONFLICT (content_id, revision_id, kid, issuer) DO NOTHING`)
      const found =
        await db.execute(sql`SELECT id FROM rc411_manifests WHERE content_id=${contentId}
      AND revision_id=${revisionId} AND kid=${publicKey.kid} AND issuer=${issuer}`)
      return String(found.rows[0]?.id)
    },
  )
}

export async function readContentManifest(
  payload: Payload,
  artifact: string,
  site: string,
  issuer: string,
) {
  const result = await inProvenanceTransaction(payload, async (_store, db) =>
    db.execute(sql`
    SELECT manifest.* FROM rc411_manifests manifest JOIN content ON content.id=manifest.content_id
    WHERE manifest.id=${artifact} AND manifest.issuer=${issuer} AND content.site_id=${site}`),
  )
  const row = result.rows[0]
  if (!row) return null
  return withPublicArticle(payload, String(row.content_id), site, async ({ revisionId }) =>
    revisionId === String(row.revision_id)
      ? { manifest: row.envelope, payload: row.public_payload }
      : null,
  )
}

export async function historicalManifestKey(payload: Payload, issuer: string, kid: string) {
  return inProvenanceTransaction(payload, async (_store, db) => {
    const result = await db.execute(
      sql`SELECT public_key FROM rc411_manifests WHERE kid=${kid} AND issuer=${issuer} LIMIT 1`,
    )
    return result.rows[0]?.public_key ?? null
  })
}
