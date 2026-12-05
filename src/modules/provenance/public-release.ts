import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { canDiscoverPublic, type PublicState } from '../public/contracts'
import { inProvenanceTransaction, type SessionDb } from './database'
import { recordId } from './http'

type RecordShape = Record<string, unknown>

export function eligibleArticle(
  content: RecordShape,
  site: RecordShape,
  now = new Date(),
): boolean {
  const isPast = (value: unknown) => typeof value === 'string' && Date.parse(value) <= now.getTime()
  return (
    site.visibility === 'public' &&
    site.lifecycle === 'active' &&
    String(site.id) === recordId(content.site) &&
    content.contentType === 'article' &&
    content.visibility === 'public' &&
    ['published', 'updated'].includes(String(content.status)) &&
    isPast(content.publishedAt) &&
    !content.requiredEntitlement &&
    (!content.embargoUntil || isPast(content.embargoUntil)) &&
    canDiscoverPublic(content as PublicState, now)
  )
}

export async function withPublicArticle<T>(
  payload: Payload,
  contentId: string,
  siteId: string,
  use: (inputs: {
    store: Payload
    content: RecordShape
    revision: RecordShape
    revisionId: string
    db: SessionDb
    lockMedia: (id: string) => Promise<boolean>
  }) => Promise<T>,
): Promise<T | null> {
  return inProvenanceTransaction(payload, async (store, db) => {
    // Existing updates also have to acquire these row locks, including ordinary
    // Payload mutations outside these routes. Locks are held through egress.
    const siteRow = await db.execute(sql`SELECT id FROM sites WHERE id=${siteId}::uuid FOR SHARE`)
    const contentRow = await db.execute(
      sql`SELECT id FROM content WHERE id=${contentId}::uuid AND site_id=${siteId}::uuid FOR SHARE`,
    )
    if (!siteRow.rows.length || !contentRow.rows.length) return null
    const read = { depth: 0, overrideAccess: true } as const
    const content = (await store.findByID({
      ...read,
      collection: 'content',
      id: contentId,
    })) as unknown as RecordShape
    const site = (await store.findByID({
      ...read,
      collection: 'sites',
      id: siteId,
    })) as unknown as RecordShape
    if (!eligibleArticle(content, site)) return null
    const rows =
      await db.execute(sql`SELECT id, latest_published_revision_id FROM article_family_content
      WHERE content_id=${contentId}::uuid FOR SHARE`)
    const row = rows.rows[0]
    const revisionId = String(row?.latest_published_revision_id ?? '')
    if (!revisionId) return null
    const revision = (await store.findByID({
      ...read,
      collection: 'revision-records',
      id: revisionId,
    })) as unknown as RecordShape
    if (recordId(revision.article) !== String(row.id) || revision.immutable !== true) return null
    return use({
      store,
      content,
      revision,
      revisionId,
      db,
      lockMedia: async (id) =>
        (
          await db.execute(
            sql`SELECT id FROM media_assets WHERE id=${id}::uuid AND site_id=${siteId}::uuid FOR SHARE`,
          )
        ).rows.length === 1,
    })
  })
}
