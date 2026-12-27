import type { Payload } from 'payload'
import { audienceDigest } from '../../audience/contracts'
import { legacyBodyToLexical } from '../legacy-migration/body'
import {
  migrationChecksum,
  migrationIdempotencyKey,
  migrationSlug,
  type MigrationEnvelope,
} from './contracts'
import type { MigrationLinkRow } from './store'

/**
 * CSI-05A destination writers — the allowlist. Each writer handles
 * exactly one record kind and writes exactly one canonical
 * destination through the same Payload paths the existing importers
 * use (the legacy pipeline's store shapes for content/authors; the
 * audience CSV import's shapes for contacts/suppressions). No writer
 * creates a member account, grants a role, enrolls marketing, or
 * publishes: imported content lands staged (draft / review / hidden)
 * and only the separate publish approval changes that (CSI-05 §3
 * step 5, §5 hard rules).
 */

export type WriterOutcome =
  | {
      outcome: 'created' | 'updated'
      targetId: string
      writtenChecksum: string
      /** Target's updatedAt at write time (bookkeeping; the local-edit tripwire is the writtenChecksum fingerprint). */
      targetUpdatedAt: string
    }
  | { outcome: 'conflict'; message: string }
  | { outcome: 'failed'; message: string }

export type WriterContext = {
  siteId: string
  sourceSystem: string
  sourceInstance: string
  runId: string
  /** Live view of the link ledger for dependency resolution (sections, forums, topics, authors). */
  links: ReadonlyMap<string, MigrationLinkRow>
}

/**
 * Local-edit tripwire for the update-capable kinds. The fingerprint
 * covers exactly the canonical fields an approved update would
 * overwrite, computed over a key-sorted stringify so a PostgreSQL
 * JSONB round-trip (which does not preserve object key order) cannot
 * produce a false "edited" verdict. Timestamps are NOT used: hooks
 * on canonical collections touch updatedAt after engine writes, so
 * an updatedAt baseline reports phantom local edits.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

type DocLike = Record<string, unknown>

function postWrittenFingerprint(doc: DocLike): string {
  return migrationChecksum(
    stableStringify({
      canonicalPath: doc.canonicalPath ?? null,
      title: doc.title ?? null,
      excerpt: doc.excerpt ?? null,
      body: doc.body ?? null,
      // CSI-05F: tags are engine-written fields for adapters that
      // declare them preserved, so they belong in the local-edit
      // tripwire. Normalized to sorted IDs so relationship storage
      // order cannot produce a false "edited" verdict; posts with
      // no tags fingerprint exactly as an empty list.
      tags: Array.isArray(doc.tags)
        ? doc.tags
            .map((tag) =>
              String(tag && typeof tag === 'object' ? ((tag as DocLike).id ?? '') : (tag ?? '')),
            )
            .sort()
        : [],
    }),
  )
}

/**
 * CSI-05F — resolve a source tag name to the site's canonical tags
 * taxonomy (find by slug, create on first use). Tags are declared
 * preserved by the adapters that supply them (Ghost); dropping them
 * silently is not an option, and inventing a parallel taxonomy is
 * not either — this is the same find-or-create shape as authors.
 */
async function findOrCreateTag(
  payload: Payload,
  siteId: string,
  name: string,
): Promise<string | null> {
  const slug = migrationSlug(name)
  const existing = await payload.find({
    collection: 'tags',
    where: {
      and: [{ site: { equals: siteId } }, { slug: { equals: slug } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return String(existing.docs[0].id)
  const created = await payload.create({
    collection: 'tags',
    overrideAccess: true,
    // Site-scoped: the taxonomy scope defaults to 'publication',
    // which would demand a publication the import does not own.
    data: { site: siteId, name, slug, scope: 'site' } as never,
  })
  return String(created.id)
}

async function resolveTagIds(
  payload: Payload,
  siteId: string,
  envelope: MigrationEnvelope,
): Promise<string[]> {
  const raw = envelope.fields.tags
  if (!Array.isArray(raw)) return []
  const ids: string[] = []
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : ''
    if (!name) continue
    const id = await findOrCreateTag(payload, siteId, name)
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

function memberWrittenFingerprint(doc: DocLike): string {
  const profile = (doc.profile as DocLike | null) ?? null
  return migrationChecksum(
    stableStringify({
      displayName: doc.displayName ?? null,
      migration: profile ? ((profile.migration as DocLike | null) ?? null) : null,
    }),
  )
}

const keyOf = (ctx: WriterContext, recordType: string, externalId: string) =>
  migrationIdempotencyKey({
    siteId: ctx.siteId,
    sourceInstance: ctx.sourceInstance,
    recordType,
    externalId,
  })

const linkTarget = (
  ctx: WriterContext,
  recordType: string,
  externalId: string | undefined,
): string | null => {
  if (!externalId) return null
  return ctx.links.get(keyOf(ctx, recordType, externalId))?.targetId ?? null
}

async function findOrCreateAuthor(
  payload: Payload,
  envelope: MigrationEnvelope,
): Promise<string | null> {
  if (!envelope.authorRef) return null
  const slug = migrationSlug(envelope.authorRef)
  const existing = await payload.find({
    collection: 'authors',
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return String(existing.docs[0].id)
  const created = await payload.create({
    collection: 'authors',
    overrideAccess: true,
    data: {
      displayName: envelope.authorDisplayName ?? envelope.authorRef,
      slug,
    } as never,
  })
  return String(created.id)
}

const SUPPRESSION_REASONS = [
  'unsubscribe',
  'bounce',
  'complaint',
  'provider',
  'invalid',
  'block',
  'operator',
  'legal',
] as const

async function writeSuppression(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const email = String(envelope.fields.email ?? '')
  const emailHash = audienceDigest(email)
  const reasonRaw = String(envelope.fields.reason ?? 'unsubscribe')
  const reason = (SUPPRESSION_REASONS as readonly string[]).includes(reasonRaw)
    ? reasonRaw
    : 'unsubscribe'
  const existing = await payload.find({
    collection: 'suppressions',
    where: {
      and: [
        { site: { equals: ctx.siteId } },
        { emailHash: { equals: emailHash } },
        { reason: { equals: reason } },
      ],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0])
    return {
      outcome: 'created',
      targetId: String(existing.docs[0].id),
      writtenChecksum: migrationChecksum({ emailHash, reason }),
      targetUpdatedAt: String((existing.docs[0] as { updatedAt?: unknown }).updatedAt ?? ''),
    }
  const created = await payload.create({
    collection: 'suppressions',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      emailHash,
      reason,
      occurredAt: (envelope.fields.occurredAt as string) ?? new Date().toISOString(),
      global: false,
      scope: 'site',
      source: `migration:${ctx.sourceSystem}`,
    } as never,
  })
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: migrationChecksum({ emailHash, reason }),
    targetUpdatedAt: String((created as { updatedAt?: unknown }).updatedAt ?? ''),
  }
}

async function writeMember(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const email = String(envelope.fields.email ?? '')
  const emailHash = audienceDigest(email)
  const existing = await payload.find({
    collection: 'contacts',
    where: {
      and: [{ site: { equals: ctx.siteId } }, { emailHash: { equals: emailHash } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0])
    return {
      outcome: 'conflict',
      message: `A contact with this email already exists on the site and was not written by an import. People are never merged on email alone (CSI-05 §5).`,
    }
  const consentState =
    typeof envelope.fields.consentState === 'string' ? envelope.fields.consentState : 'unknown'
  const created = await payload.create({
    collection: 'contacts',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      email,
      emailHash,
      displayName: (envelope.fields.displayName as string) ?? email,
      status: 'lead',
      retentionMode: 'permanent',
      retentionHold: 'none',
      profile: {
        migration: {
          sourceSystem: ctx.sourceSystem,
          sourceInstance: ctx.sourceInstance,
          externalId: envelope.externalId,
          // Invitation candidate only: no account, no role, no
          // subscription is created by an import. Consent is stored
          // as evidence; unknown means NOT subscribed.
          invitationCandidate: true,
          consentState,
          consentEvidence: consentState === 'subscribed' ? 'source-export' : 'none',
        },
      },
    } as never,
  })
  const stored = (await payload.findByID({
    collection: 'contacts',
    id: created.id,
    depth: 0,
    overrideAccess: true,
  })) as unknown as DocLike
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: memberWrittenFingerprint(stored),
    targetUpdatedAt: String(stored.updatedAt ?? ''),
  }
}

async function writePost(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const title = String(envelope.fields.title ?? '')
  const slug = (envelope.fields.slug as string) ?? migrationSlug(title)
  const legacyUrl = envelope.fields.legacyUrl as string | undefined
  const canonicalPath = legacyUrl && legacyUrl.startsWith('/') ? legacyUrl : `/articles/${slug}`
  const existing = await payload.find({
    collection: 'content',
    where: {
      and: [{ site: { equals: ctx.siteId } }, { canonicalPath: { equals: canonicalPath } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0])
    return {
      outcome: 'conflict',
      message: `Content already exists at ${canonicalPath} and was not written by this import.`,
    }
  const authorId = await findOrCreateAuthor(payload, envelope)
  const tagIds = await resolveTagIds(payload, ctx.siteId, envelope)
  const created = (await payload.create({
    collection: 'content',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      contentType: 'article',
      title,
      slug,
      canonicalPath,
      pathOverride: true,
      excerpt: envelope.fields.excerpt,
      body: legacyBodyToLexical(String(envelope.fields.body ?? '')),
      tags: tagIds,
      // Staged: an import never publishes. The run's separate publish
      // approval is what takes imported posts live.
      status: 'draft',
      publishedAt: envelope.sourceCreatedAt,
      authors: authorId ? [{ author: authorId, displayOrder: 1 }] : [],
    } as never,
  })) as { id: string | number }
  const stored = (await payload.findByID({
    collection: 'content',
    id: created.id,
    depth: 0,
    overrideAccess: true,
  })) as unknown as DocLike
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: postWrittenFingerprint(stored),
    targetUpdatedAt: String(stored.updatedAt ?? ''),
  }
}

async function writeForumSection(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const name = String(envelope.fields.name ?? '')
  const slug = (envelope.fields.slug as string) ?? migrationSlug(name)
  const created = await payload.create({
    collection: 'forum-sections',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      name,
      slug,
      description: envelope.fields.description,
      sortOrder: (envelope.fields.sortOrder as number) ?? 0,
    } as never,
  })
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: migrationChecksum({ slug, name }),
    targetUpdatedAt: String((created as { updatedAt?: unknown }).updatedAt ?? ''),
  }
}

async function writeForum(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const sectionId = linkTarget(ctx, 'forum-section', envelope.fields.sectionRef as string)
  if (!sectionId)
    return {
      outcome: 'failed',
      message: `Forum section "${String(envelope.fields.sectionRef)}" has not been imported.`,
    }
  const parentId = linkTarget(ctx, 'forum', envelope.parentExternalId)
  const name = String(envelope.fields.name ?? '')
  const slug = (envelope.fields.slug as string) ?? migrationSlug(name)
  const created = await payload.create({
    collection: 'forums',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      section: sectionId,
      parent: parentId,
      name,
      slug,
      description: envelope.fields.description,
      sortOrder: (envelope.fields.sortOrder as number) ?? 0,
    } as never,
  })
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: migrationChecksum({ slug, name }),
    targetUpdatedAt: String((created as { updatedAt?: unknown }).updatedAt ?? ''),
  }
}

async function writeTopic(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const forumId = linkTarget(ctx, 'forum', envelope.fields.forumRef as string)
  if (!forumId)
    return {
      outcome: 'failed',
      message: `Forum "${String(envelope.fields.forumRef)}" has not been imported.`,
    }
  const forum = await payload.findByID({
    collection: 'forums',
    id: forumId,
    depth: 0,
    overrideAccess: true,
  })
  const forumSlug = String((forum as { slug?: unknown }).slug ?? '')
  const title = String(envelope.fields.title ?? '')
  const slug = migrationSlug(title)
  const canonicalPath = `/forums/${forumSlug}/${slug}`
  const existing = await payload.find({
    collection: 'discussions',
    where: {
      and: [{ site: { equals: ctx.siteId } }, { canonicalPath: { equals: canonicalPath } }],
    },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0])
    return {
      outcome: 'conflict',
      message: `A discussion already exists at ${canonicalPath} and was not written by this import.`,
    }
  const authorId = await findOrCreateAuthor(payload, envelope)
  const discussion = (await payload.create({
    collection: 'discussions',
    overrideAccess: true,
    data: {
      site: ctx.siteId,
      kind: 'thread',
      title,
      forum: forumId,
      canonicalPath,
      status: 'open',
      // Staged in the moderation review queue until publish approval:
      // the policy evaluator refuses non-staff reads of 'review'
      // content, so an import can never widen visibility on its own.
      visibility: envelope.accessClass === 'public' ? 'public' : 'private',
      moderationState: 'review',
      commentsPolicy: 'open',
    } as never,
  })) as { id: string | number; canonicalPath?: unknown }
  const writtenPath =
    typeof discussion.canonicalPath === 'string' ? discussion.canonicalPath : canonicalPath
  await payload.create({
    collection: 'discussion-posts',
    overrideAccess: true,
    data: {
      discussion: String(discussion.id),
      authorGuest: authorId,
      body: String(envelope.fields.body ?? ''),
      displayOrder: 0,
      permalink: `${writtenPath}#post-1`,
      paginationAnchor: 'post-1',
      status: 'published',
      visibility: envelope.accessClass === 'public' ? 'public' : 'private',
    } as never,
  })
  return {
    outcome: 'created',
    targetId: String(discussion.id),
    writtenChecksum: migrationChecksum({ canonicalPath, title }),
    targetUpdatedAt: String((discussion as unknown as { updatedAt?: unknown }).updatedAt ?? ''),
  }
}

async function writeReply(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const discussionId = linkTarget(ctx, 'topic', envelope.fields.topicRef as string)
  if (!discussionId)
    return {
      outcome: 'failed',
      message: `Topic "${String(envelope.fields.topicRef)}" has not been imported.`,
    }
  const discussion = await payload.findByID({
    collection: 'discussions',
    id: discussionId,
    depth: 0,
    overrideAccess: true,
  })
  const canonicalPath = String((discussion as { canonicalPath?: unknown }).canonicalPath ?? '')
  const parentId = linkTarget(ctx, 'reply', envelope.parentExternalId)
  const count = await payload.count({
    collection: 'discussion-posts',
    where: { discussion: { equals: discussionId } },
    overrideAccess: true,
  })
  const order = count.totalDocs
  const authorId = await findOrCreateAuthor(payload, envelope)
  const created = await payload.create({
    collection: 'discussion-posts',
    overrideAccess: true,
    data: {
      discussion: discussionId,
      authorGuest: authorId,
      body: String(envelope.fields.body ?? ''),
      parent: parentId,
      displayOrder: order,
      permalink: `${canonicalPath}#comment-${order}`,
      paginationAnchor: `comment-${order}`,
      status: 'published',
      visibility: envelope.accessClass === 'public' ? 'public' : 'private',
    } as never,
  })
  return {
    outcome: 'created',
    targetId: String(created.id),
    writtenChecksum: migrationChecksum({ discussionId, order }),
    targetUpdatedAt: String((created as { updatedAt?: unknown }).updatedAt ?? ''),
  }
}

const WRITERS: Record<string, typeof writeMember> = {
  suppression: writeSuppression,
  member: writeMember,
  post: writePost,
  'forum-section': writeForumSection,
  forum: writeForum,
  topic: writeTopic,
  reply: writeReply,
}

export async function writeMigrationRecord(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
): Promise<WriterOutcome> {
  const writer = WRITERS[envelope.recordType]
  if (!writer)
    return { outcome: 'failed', message: `No destination writer for ${envelope.recordType}.` }
  try {
    return await writer(payload, ctx, envelope)
  } catch (error) {
    return {
      outcome: 'failed',
      message: error instanceof Error ? error.message : 'Destination write failed.',
    }
  }
}

/**
 * Approved-update path (conflict policy 'update'): rewrite a record
 * this engine previously wrote, only when the target's current
 * engine-owned fields still fingerprint to what the engine last
 * wrote (the link's writtenChecksum) — a locally edited record is a
 * conflict, never an overwrite (CSI-05 §4).
 */
export async function updateMigrationRecord(
  payload: Payload,
  ctx: WriterContext,
  envelope: MigrationEnvelope,
  link: MigrationLinkRow,
): Promise<WriterOutcome> {
  const locallyEditedConflict: WriterOutcome = {
    outcome: 'conflict',
    message:
      'The imported record has been edited locally since import; an approved update never overwrites local edits.',
  }
  try {
    if (envelope.recordType === 'post') {
      const current = (await payload.findByID({
        collection: 'content',
        id: link.targetId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as DocLike
      if (!link.writtenChecksum || postWrittenFingerprint(current) !== link.writtenChecksum)
        return locallyEditedConflict
      const title = String(envelope.fields.title ?? '')
      const tagIds = await resolveTagIds(payload, ctx.siteId, envelope)
      await payload.update({
        collection: 'content',
        id: link.targetId,
        overrideAccess: true,
        data: {
          title,
          excerpt: envelope.fields.excerpt,
          body: legacyBodyToLexical(String(envelope.fields.body ?? '')),
          tags: tagIds,
        } as never,
      })
      const after = (await payload.findByID({
        collection: 'content',
        id: link.targetId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as DocLike
      return {
        outcome: 'updated',
        targetId: link.targetId,
        writtenChecksum: postWrittenFingerprint(after),
        targetUpdatedAt: String(after.updatedAt ?? ''),
      }
    }
    if (envelope.recordType === 'member') {
      const current = (await payload.findByID({
        collection: 'contacts',
        id: link.targetId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as DocLike
      if (!link.writtenChecksum || memberWrittenFingerprint(current) !== link.writtenChecksum)
        return locallyEditedConflict
      const consentState =
        typeof envelope.fields.consentState === 'string' ? envelope.fields.consentState : 'unknown'
      await payload.update({
        collection: 'contacts',
        id: link.targetId,
        overrideAccess: true,
        data: {
          displayName: (envelope.fields.displayName as string) ?? undefined,
          profile: {
            migration: {
              sourceSystem: ctx.sourceSystem,
              sourceInstance: ctx.sourceInstance,
              externalId: envelope.externalId,
              invitationCandidate: true,
              consentState,
              consentEvidence: consentState === 'subscribed' ? 'source-export' : 'none',
            },
          },
        } as never,
      })
      const after = (await payload.findByID({
        collection: 'contacts',
        id: link.targetId,
        depth: 0,
        overrideAccess: true,
      })) as unknown as DocLike
      return {
        outcome: 'updated',
        targetId: link.targetId,
        writtenChecksum: memberWrittenFingerprint(after),
        targetUpdatedAt: String(after.updatedAt ?? ''),
      }
    }
    return {
      outcome: 'conflict',
      message: `Approved updates are supported for post and member records in this slice; ${envelope.recordType} stays as imported.`,
    }
  } catch (error) {
    return {
      outcome: 'failed',
      message: error instanceof Error ? error.message : 'Destination update failed.',
    }
  }
}
