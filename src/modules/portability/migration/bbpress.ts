import { normalizeEmailAddress } from '../../audience/contracts'
import {
  isForbiddenSourceField,
  type MigrationAdapterConversion,
  type MigrationEnvelope,
  type MigrationFieldMapping,
  type MigrationManualTask,
  type MigrationRecordIssue,
  type MigrationRecordKind,
} from './contracts'
import { assertMigrationJsonShape, MigrationInputError } from './parse'

/**
 * CSI-05E — bbPress adapter: pre-conversion for an owner-supplied
 * bbPress export (CSI-05 charter §2, WordPress/BuddyPress/bbPress
 * row, P0 community extension).
 *
 * WHAT THIS IS — AND WHAT IT IS NOT. bbPress lives inside
 * WordPress: its forums, topics and replies are WordPress custom
 * post types (`forum`, `topic`, `reply`) and its users are
 * WordPress users. This adapter migrates ONLY that bbPress forum
 * data. It is NOT a WordPress migration: pages, posts, comments,
 * themes, plugins, menus, media library and site settings are a
 * different product surface (the WordPress WXR/legacy pipeline),
 * are not read here, and are named as a manual handoff on the plan
 * so nobody mistakes this import for a whole-site move.
 *
 * INPUT FORMAT CALL (recorded plainly, as CSI-05B/05C did for
 * theirs): WordPress's native exporter produces WXR — an XML file —
 * and the engine's hostile-input gate refuses XML outright; a
 * database dump is likewise closed (charter §6 forbids running
 * imported SQL). So the input is a documented, versioned,
 * owner-supplied structured export the site owner assembles from
 * tooling they control: WP-CLI (`wp post list
 * --post_type=forum,topic,reply --format=json`, `wp user list
 * --format=json`) or an equivalent admin export plugin, with the
 * fields named below. Unknown format/version fails safely.
 *
 * Supplied format `renegade-bbpress-supplied-export` v1 (JSON):
 *
 *   format            the format string above (required)
 *   version           1 (required; unknown versions fail safely)
 *   exportedAt        ISO timestamp of the export (optional)
 *   site              { id?, title, baseUrl?, description? } — the
 *                     WordPress site whose bbPress forums these are
 *                     (required; title names the recreated root)
 *   forums            [{ id, title, description?, slug?,
 *                        parent_id?, status, menu_order? }] —
 *                     status is the bbPress forum visibility:
 *                     'publish' (public), 'private' (logged-in
 *                     members only) or 'hidden' (staff only)
 *   topics            [{ id, forum_id, author_id, title, content,
 *                        status, type?, created_at }] — status is
 *                     the WordPress post status ('publish',
 *                     'closed', 'pending', 'spam', 'trash');
 *                     type is 'normal' | 'sticky' | 'super-sticky'
 *                     (stickiness is presentation metadata and is
 *                     reported, never recreated as a local action)
 *   replies           [{ id, topic_id, author_id, content, status,
 *                        created_at }] — bbPress replies are flat:
 *                     every reply hangs directly off its topic, so
 *                     no reply-to-reply threading is invented
 *   users             [{ id, username, display_name?, email?,
 *                        registered?, role?, consent? }] —
 *                     invitation candidates only; WordPress roles
 *                     (keymaster, administrator, moderator, …) are
 *                     never imported as local privileges. A bbPress
 *                     export carries no marketing consent, so
 *                     consent stays unknown = NOT subscribed (§5)
 *                     unless the record carries explicit opt-in
 *                     evidence in `consent` — only that explicit
 *                     evidence counts, never membership itself
 *   suppressions      [{ email, reason, occurredAt }] — an optional
 *                     owner-supplied suppression list, landed before
 *                     any member record per the §4 ordering
 *
 * STRUCTURE CALL: the bbPress installation itself becomes one
 * forum-section (the community root, mirroring 05B's group ->
 * section and 05C's instance -> section); forums become forums
 * inside it, with parent_id expressed as the forum parent link, so
 * nested forums keep their hierarchy. A topic's own content is its
 * opening body (bbPress has no separate opening post), so topics
 * convert directly and replies convert as replies — nothing is
 * merged or double-counted. The generic `post` kind carries only
 * the one generated welcome post (05B precedent: counted as
 * generated, never as a source record).
 *
 * VISIBILITY ONLY NARROWS (M08): a private forum caps everything
 * inside it at members; a hidden forum caps at private; where the
 * export carries no restriction data a record keeps its own class,
 * and anything ambiguous stays unknown — staged private/review by
 * the writers. Nothing lands more public than its source.
 */

export const BBPRESS_EXPORT_FORMAT = 'renegade-bbpress-supplied-export'
export const BBPRESS_EXPORT_VERSION = 1
export const BBPRESS_BUNDLE_KIND = 'bbpress-bundle'

type AccessClass = MigrationEnvelope['accessClass']

const VISIBILITY_RANK: Record<AccessClass, number> = {
  public: 0,
  members: 1,
  private: 2,
  unknown: 3,
}
const narrower = (a: AccessClass, b: AccessClass): AccessClass =>
  VISIBILITY_RANK[a] >= VISIBILITY_RANK[b] ? a : b

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
const optString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined
const optArray = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => asRecord(item) !== null)
    : []
const optId = (value: unknown): string | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : typeof value === 'string' && value.trim()
      ? value.trim()
      : undefined

function scanForbiddenKeys(value: unknown, path: string, found: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForbiddenKeys(item, `${path}[${index}]`, found))
    return
  }
  const record = asRecord(value)
  if (!record) return
  for (const [key, nested] of Object.entries(record)) {
    if (isForbiddenSourceField(key)) found.push(path ? `${path}.${key}` : key)
    scanForbiddenKeys(nested, path ? `${path}.${key}` : key, found)
  }
}

export type BbPressExport = {
  root: Record<string, unknown>
  site: Record<string, unknown>
}

/** Parse + structurally validate a supplied bbPress export. Throws MigrationInputError on any refusal. */
export function parseBbPressExport(sourceText: string): BbPressExport {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceText)
  } catch {
    throw new MigrationInputError('The bbPress export is not valid JSON.')
  }
  assertMigrationJsonShape(parsed, 0)
  const root = asRecord(parsed)
  if (!root) throw new MigrationInputError('The bbPress export must be a JSON object.')
  if (root.format !== BBPRESS_EXPORT_FORMAT)
    throw new MigrationInputError(
      `Unsupported export format "${String(root.format ?? '')}". Expected "${BBPRESS_EXPORT_FORMAT}". A WordPress WXR file (XML) or a database dump is never accepted — supply the structured export described in the operator instructions. This adapter migrates bbPress forum data only; it is not a WordPress migration.`,
    )
  if (root.version !== BBPRESS_EXPORT_VERSION)
    throw new MigrationInputError(
      `Unsupported bbPress export version "${String(root.version ?? '')}". This adapter implements version ${BBPRESS_EXPORT_VERSION} and fails safely on unknown schemas.`,
    )
  // §5 rejection discipline, applied to the whole export before any
  // record is read: WordPress user data can carry credential material
  // (password hashes, session tokens, cookies) — anywhere in the
  // supplied file it refuses the file outright, before any dry run.
  const forbidden: string[] = []
  scanForbiddenKeys(root, '', forbidden)
  if (forbidden.length)
    throw new MigrationInputError(
      `The export contains secret material at ${forbidden.slice(0, 5).join(', ')}. Passwords, hashes, session cookies and tokens can never cross an import boundary — remove them and supply the export again.`,
    )
  const site = asRecord(root.site)
  if (!site || !optString(site.title))
    throw new MigrationInputError(
      'The export must identify the source community (site.title) whose owner authorized it.',
    )
  return { root, site }
}

const KNOWN_SECTIONS = new Set([
  'format',
  'version',
  'exportedAt',
  'site',
  'forums',
  'topics',
  'replies',
  'users',
  'suppressions',
])

const countSourceRecords = (root: Record<string, unknown>): number =>
  1 +
  optArray(root.forums).length +
  optArray(root.topics).length +
  optArray(root.replies).length +
  optArray(root.users).length +
  optArray(root.suppressions).length

/** Upload-time inventory for a bundle artifact (sections + record count, no content served back). */
export function inspectBbPressExport(sourceText: string): {
  headers: string[]
  rowCount: number
  warnings: string[]
} {
  const { root } = parseBbPressExport(sourceText)
  const warnings: string[] = []
  for (const key of Object.keys(root))
    if (!KNOWN_SECTIONS.has(key))
      warnings.push(
        `Export section "${key}" is not part of the supplied format and is ignored. WordPress content outside bbPress (pages, posts, comments, media) is not migrated by this adapter.`,
      )
  return {
    headers: Object.keys(root).sort(),
    rowCount: countSourceRecords(root),
    warnings,
  }
}

export const BBPRESS_DEFAULT_MAPPINGS: Partial<
  Record<MigrationRecordKind, readonly MigrationFieldMapping[]>
> = {
  suppression: [
    { source: 'email', target: 'email', transform: 'email' },
    { source: 'reason', target: 'reason', transform: 'copy' },
    { source: 'when', target: 'occurredAt', transform: 'date' },
  ],
  'forum-section': [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'name', target: 'name', transform: 'copy' },
    { source: 'name', target: 'slug', transform: 'slug' },
    { source: 'description', target: 'description', transform: 'copy' },
    { source: 'sortOrder', target: 'sortOrder', transform: 'number' },
  ],
  forum: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'name', target: 'name', transform: 'copy' },
    { source: 'name', target: 'slug', transform: 'slug' },
    { source: 'description', target: 'description', transform: 'copy' },
    { source: 'section', target: 'sectionRef', transform: 'copy' },
    { source: 'parent', target: 'parentRef', transform: 'copy' },
    { source: 'sortOrder', target: 'sortOrder', transform: 'number' },
  ],
  member: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'email', target: 'email', transform: 'email' },
    { source: 'name', target: 'displayName', transform: 'copy' },
    { source: 'optin', target: 'consentState', transform: 'consent' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
  post: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'title', target: 'title', transform: 'copy' },
    { source: 'body', target: 'body', transform: 'copy' },
    { source: 'author', target: 'authorRef', transform: 'copy' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
  topic: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'title', target: 'title', transform: 'copy' },
    { source: 'body', target: 'body', transform: 'copy' },
    { source: 'forum', target: 'forumRef', transform: 'copy' },
    { source: 'author', target: 'authorRef', transform: 'copy' },
    { source: 'visibility', target: 'visibility', transform: 'copy' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
  reply: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'body', target: 'body', transform: 'copy' },
    { source: 'topic', target: 'topicRef', transform: 'copy' },
    { source: 'author', target: 'authorRef', transform: 'copy' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
}

const KNOWN_RECORD_FIELDS: Record<string, ReadonlySet<string>> = {
  forums: new Set(['id', 'title', 'description', 'slug', 'parent_id', 'status', 'menu_order']),
  topics: new Set([
    'id',
    'forum_id',
    'author_id',
    'title',
    'content',
    'status',
    'type',
    'created_at',
  ]),
  replies: new Set(['id', 'topic_id', 'forum_id', 'author_id', 'content', 'status', 'created_at']),
  users: new Set(['id', 'username', 'display_name', 'email', 'registered', 'role', 'consent']),
  suppressions: new Set(['email', 'reason', 'occurredAt']),
}

const forumRef = (rawId: string) => `forum:${rawId}`
const topicRef = (rawId: string) => `topic:${rawId}`
const replyRef = (rawId: string) => `reply:${rawId}`
const userRef = (rawId: string) => `user:${rawId}`

/** bbPress forum visibility (the `_bbp_forum_visibility` semantics) as an access class. */
const forumAccessClass = (forum: Record<string, unknown>): AccessClass => {
  const status = optString(forum.status)
  return status === 'private' ? 'members' : status === 'hidden' ? 'private' : 'public'
}

const REJECTED_STATUSES: Record<string, string> = {
  spam: 'marked as spam at the source',
  trash: 'in the trash at the source',
  pending: 'still held in moderation at the source',
  draft: 'an unpublished draft at the source',
  auto_draft: 'an unpublished auto-draft at the source',
}

export function convertBbPressExport(sourceText: string): MigrationAdapterConversion {
  const { root, site } = parseBbPressExport(sourceText)
  const siteId = optId(site.id) ?? 'bbpress'
  const siteTitle = optString(site.title)!
  const rejected: MigrationRecordIssue[] = []
  const duplicates: MigrationRecordIssue[] = []
  const unresolved: MigrationRecordIssue[] = []
  const warnings: string[] = []
  const accessClassByExternalId: Record<string, AccessClass> = {}
  const datasets: MigrationAdapterConversion['datasets'] = []
  const push = (kind: (typeof datasets)[number]['kind'], rows: Record<string, unknown>[]) => {
    if (rows.length) datasets.push({ kind, rows })
  }
  for (const key of Object.keys(root))
    if (!KNOWN_SECTIONS.has(key))
      warnings.push(
        `Export section "${key}" is not part of the supplied format and is ignored. WordPress content outside bbPress (pages, posts, comments, media) is not migrated by this adapter.`,
      )
  for (const [section, known] of Object.entries(KNOWN_RECORD_FIELDS)) {
    const unknownFields = new Set<string>()
    for (const record of optArray(root[section]))
      for (const field of Object.keys(record)) if (!known.has(field)) unknownFields.add(field)
    for (const field of [...unknownFields].sort())
      warnings.push(
        `Field "${field}" in ${section} is not portable to a Renegade destination and was ignored (bbPress/WordPress plugin fields and historical counts are reported, never fabricated as local actions).`,
      )
  }

  // --- Structure: the installation -> one forum-section; forums ->
  // forums inside it, parent_id -> the forum parent link.
  const siteDescription = [
    optString(site.description) ?? '',
    optString(site.baseUrl) ? `Imported from ${optString(site.baseUrl)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  push('forum-section', [
    { id: siteId, name: siteTitle, description: siteDescription, sortOrder: 0 },
  ])
  const forums = optArray(root.forums)
  const forumById = new Map<string, Record<string, unknown>>()
  for (const forum of forums) {
    const id = optId(forum.id)
    if (id) forumById.set(id, forum)
  }
  const forumAccess = new Map<string, AccessClass>()
  for (const [id, forum] of forumById) forumAccess.set(id, forumAccessClass(forum))
  // Emit parents before children so forum parent links resolve in
  // dependency order; a parent the export does not supply is dropped
  // with a warning, never invented.
  const forumRows: Record<string, unknown>[] = []
  const emittedForums = new Set<string>()
  const emitForum = (forum: Record<string, unknown>) => {
    const id = optId(forum.id)
    if (!id || emittedForums.has(id)) return
    emittedForums.add(id)
    const parentRaw = optId(forum.parent_id)
    let parent: string | undefined
    if (parentRaw) {
      if (forumById.has(parentRaw) && parentRaw !== id) parent = forumRef(parentRaw)
      else
        warnings.push(
          `Forum ${id} names parent forum "${parentRaw}", which the export does not supply; the forum was imported at the top level rather than placed under an invented parent.`,
        )
    }
    forumRows.push({
      id: forumRef(id),
      name: optString(forum.title) ?? `Forum ${id}`,
      description: optString(forum.description) ?? '',
      section: siteId,
      ...(parent ? { parent } : {}),
      sortOrder: typeof forum.menu_order === 'number' ? forum.menu_order : forumRows.length,
    })
  }
  for (let pass = 0; pass <= forums.length; pass++) {
    let progressed = false
    for (const forum of forums) {
      const id = optId(forum.id)
      if (!id || emittedForums.has(id)) continue
      const parentRaw = optId(forum.parent_id)
      if (parentRaw && forumById.has(parentRaw) && !emittedForums.has(parentRaw)) continue
      emitForum(forum)
      progressed = true
    }
    if (!progressed) break
  }
  for (const forum of forums) emitForum(forum)
  push('forum', forumRows)

  // --- Users -> member datasets: invitation candidates only. A
  // bbPress export carries no marketing consent, so no consent value
  // is supplied unless the record itself carries explicit opt-in
  // evidence — unknown stays unknown = NOT subscribed (§5/M11).
  // WordPress roles are never imported as local privileges. People
  // are never merged on email alone: a second account sharing an
  // address is a named duplicate, first wins.
  const memberRows: Record<string, unknown>[] = []
  const seenEmails = new Set<string>()
  const authorNames: Record<string, string> = {}
  let roleFlagged = 0
  for (const record of optArray(root.users)) {
    const id = optId(record.id)
    const displayName = optString(record.display_name) ?? optString(record.username)
    if (id && displayName) authorNames[userRef(id)] = displayName
    if (optString(record.role)) roleFlagged++
    const emailRaw = optString(record.email)
    if (!id || !emailRaw) {
      rejected.push({
        code: 'migration.bbpress_candidate_rejected',
        externalId: id ? userRef(id) : null,
        message: `bbPress user ${id ?? '(no ID)'} (${displayName ?? 'unnamed'}) has no email address in the export and cannot become an invitation candidate. It was not imported — a username alone is not an invitation channel.`,
      })
      continue
    }
    let emailKey = emailRaw.trim().toLowerCase()
    try {
      emailKey = normalizeEmailAddress(emailRaw)
    } catch {
      // Invalid addresses are quarantined by normalization downstream;
      // dedupe on the raw key so the row still reaches that gate once.
    }
    if (seenEmails.has(emailKey)) {
      duplicates.push({
        code: 'migration.bbpress_candidate_duplicate',
        externalId: userRef(id),
        message: `bbPress user ${userRef(id)} shares email ${emailRaw} with an earlier account in the export; the first occurrence wins and people are never merged on email alone.`,
      })
      continue
    }
    seenEmails.add(emailKey)
    // Consent discipline: only explicit opt-in evidence crosses.
    // `consent: true`, an 'opted-in'/'subscribed' marker, or an
    // opt-in date are evidence; anything else (including a bare
    // membership/registration) supplies nothing, and normalization
    // stores unknown = NOT subscribed.
    const consent = record.consent
    const explicitOptIn =
      consent === true ||
      (typeof consent === 'string' &&
        ['opted-in', 'opted_in', 'opt-in', 'subscribed', 'yes', 'true'].includes(
          consent.trim().toLowerCase(),
        )) ||
      (typeof consent === 'string' && /^\d{4}-\d{2}-\d{2}/.test(consent.trim()))
    memberRows.push({
      id: userRef(id),
      email: emailRaw,
      name: displayName ?? emailRaw,
      ...(explicitOptIn ? { optin: typeof consent === 'string' ? consent : true } : {}),
      created: optString(record.registered),
    })
  }
  if (roleFlagged)
    warnings.push(
      `${roleFlagged} exported user(s) carried WordPress roles. Privileges are never imported from an export (charter §5); those users arrive as ordinary invitation candidates and any local role is a separate operator decision.`,
    )
  push('member', memberRows)

  // --- Suppressions land as their own dataset (the writer ordering
  // puts them first regardless, §4).
  push(
    'suppression',
    optArray(root.suppressions).map((record) => ({
      email: optString(record.email) ?? '',
      reason: optString(record.reason) ?? 'unsubscribe',
      when: optString(record.occurredAt),
    })),
  )

  // --- Topics: a topic's own content is its opening body. Spam,
  // trashed, pending and draft topics are rejected and named; a
  // topic naming an unsupplied forum is unresolved, never placed
  // in an invented home. Closed topics still import (closed is a
  // state, not a deletion); stickiness is reported, not recreated.
  const topicRows: Record<string, unknown>[] = []
  const importedTopicIds = new Set<string>()
  const topicAccess = new Map<string, AccessClass>()
  let stickyCount = 0
  for (const record of optArray(root.topics)) {
    const id = optId(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.bbpress_topic_rejected',
        externalId: null,
        message: 'An exported topic has no stable source ID and cannot be imported idempotently.',
      })
      continue
    }
    const ref = topicRef(id)
    const status = optString(record.status) ?? 'publish'
    if (REJECTED_STATUSES[status]) {
      rejected.push({
        code: 'migration.bbpress_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} was ${REJECTED_STATUSES[status]} and was not imported.`,
      })
      continue
    }
    if (status !== 'publish' && status !== 'closed') {
      rejected.push({
        code: 'migration.bbpress_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} has status "${status}", which has no forum destination in this slice, and was not imported.`,
      })
      continue
    }
    const forumId = optId(record.forum_id)
    if (!forumId || !forumById.has(forumId)) {
      unresolved.push({
        code: 'migration.bbpress_topic_unresolved',
        externalId: ref,
        message: `Topic ${ref} names forum "${forumId ?? ''}", which the export does not supply. It was left unresolved rather than placed in an invented forum.`,
      })
      continue
    }
    const type = optString(record.type)
    if (type && type !== 'normal') stickyCount++
    const access: AccessClass = forumAccess.get(forumId) ?? 'unknown'
    importedTopicIds.add(id)
    topicAccess.set(id, access)
    topicRows.push({
      id: ref,
      title: optString(record.title) ?? 'Untitled topic',
      body: optString(record.content) ?? '',
      forum: forumRef(forumId),
      author: optId(record.author_id) ? userRef(optId(record.author_id)!) : undefined,
      visibility: access,
      created: optString(record.created_at),
    })
    accessClassByExternalId[ref] = access
  }
  if (stickyCount)
    warnings.push(
      `${stickyCount} topic(s) were sticky at the source. Stickiness is presentation metadata in bbPress and is not recreated as a local action; the topics import in date order like the rest.`,
    )
  push('topic', topicRows)

  // --- Replies: flat under their topic (bbPress core has no
  // reply-to-reply threading, so none is invented). Spam/trashed/
  // pending replies are rejected and named; a reply whose topic was
  // not imported is unresolved, never orphaned into a fabricated
  // thread.
  const replyRows: Record<string, unknown>[] = []
  for (const record of optArray(root.replies)) {
    const id = optId(record.id)
    const topicId = optId(record.topic_id)
    const ref = id ? replyRef(id) : null
    if (!id || !topicId) {
      unresolved.push({
        code: 'migration.bbpress_reply_unresolved',
        externalId: ref,
        message: `Reply ${ref ?? '(no ID)'} does not name an exported topic and was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    const status = optString(record.status) ?? 'publish'
    if (REJECTED_STATUSES[status]) {
      rejected.push({
        code: 'migration.bbpress_reply_rejected',
        externalId: ref,
        message: `Reply ${ref} was ${REJECTED_STATUSES[status]} and was not imported.`,
      })
      continue
    }
    if (status !== 'publish' && status !== 'closed') {
      rejected.push({
        code: 'migration.bbpress_reply_rejected',
        externalId: ref,
        message: `Reply ${ref} has status "${status}", which has no forum destination in this slice, and was not imported.`,
      })
      continue
    }
    if (!importedTopicIds.has(topicId)) {
      unresolved.push({
        code: 'migration.bbpress_reply_unresolved',
        externalId: ref,
        message: `Reply ${ref} belongs to topic ${topicRef(topicId)}, which was not imported (rejected, unresolved or absent from the export). It was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    replyRows.push({
      id: replyRef(id),
      body: optString(record.content) ?? '',
      topic: topicRef(topicId),
      author: optId(record.author_id) ? userRef(optId(record.author_id)!) : undefined,
      created: optString(record.created_at),
    })
    accessClassByExternalId[replyRef(id)] = topicAccess.get(topicId) ?? 'unknown'
  }
  push('reply', replyRows)

  // Generated (not a source record): the welcome/landing post built
  // from the site's own description (05B precedent, §7 guided
  // setup), staged as a draft by the writers like every import.
  const welcomeId = `welcome-${siteId}`
  const firstAuthor = memberRows.length ? optString(memberRows[0].id) : undefined
  push('post', [
    {
      id: welcomeId,
      title: `Welcome to ${siteTitle}`,
      body: [
        optString(site.description) ?? '',
        'This community has a new home here. Your invitation arrives separately — nothing about your WordPress account is needed to join.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      ...(firstAuthor ? { author: firstAuthor } : {}),
      created: optString(root.exportedAt),
    },
  ])
  accessClassByExternalId[welcomeId] = 'public'

  // --- Manual handoffs (§7): steps with no supported automated
  // path. Operator to-dos only, never provider-verified deliveries.
  const baseUrl = optString(site.baseUrl)
  const manualTasks: MigrationManualTask[] = [
    {
      kind: 'bbpress-announcement',
      title: 'Post the transition announcement in the source bbPress forums (manual)',
      detail:
        'This import never writes to the source WordPress site, so announcing the move there is a manual handoff: post the copy as a new topic in your bbPress forums yourself. It is recorded as a manual task only — never as a provider-verified delivery. Invitation sending itself is a separate approved step (CSI-05H) and is not part of this import.',
      copy: `${siteTitle} is moving to our own home on the web${baseUrl ? ` (from ${baseUrl})` : ''}. Our forums, topics and history are coming with us. Follow the invitation when it arrives to claim your place — you will create an independent login, no WordPress account needed.`,
    },
    {
      kind: 'bbpress-media-transfer',
      title: 'Move uploaded files into the Renegade media library (manual)',
      detail:
        'The export carries forum text and structure only, and the import never fetches remote media (no SSRF surface, no bypassing source access controls). Download any files attached to topics or replies from your WordPress media library yourself and add them to the Renegade media library.',
    },
    {
      kind: 'bbpress-wordpress-scope',
      title: 'Move the rest of the WordPress site separately (not part of this import)',
      detail:
        'This import is a bbPress forum migration, NOT a WordPress migration: pages, blog posts, comments, themes, plugins, menus and site settings were not read and did not move. If the wider WordPress site is also moving, that is a separate migration through the WordPress path — do not treat this plan as a whole-site move.',
    },
  ]

  return {
    datasets,
    rejected,
    duplicates,
    unresolved,
    manualTasks,
    warnings,
    sourceRecords: countSourceRecords(root),
    generated: 1,
    accessClassByExternalId,
    authorNames,
  }
}

export const BBPRESS_OPERATOR_INSTRUCTIONS = [
  'bbPress migration starts from an export you control: do NOT upload a WordPress WXR file (it is XML and is refused) or a database dump. Instead, export your forums, topics, replies and users as JSON from tooling you control — for example WP-CLI (`wp post list --post_type=forum,topic,reply --format=json` and `wp user list --format=json`) or an equivalent admin export plugin — and assemble the single supplied-export file described in the adapter documentation.',
  'This is a bbPress forum migration only, NOT a WordPress migration: pages, blog posts, comments, themes, plugins and site settings do not move here.',
  'Remove any credential material before supplying the file: a real users export must never include password hashes, tokens, cookies or session data, and the import refuses files containing them.',
  'Spam, trashed, pending and draft records are named in the dry run and left behind. Attachments are not transferred: media moves through the manual media task on the plan, never by remote fetching.',
  'Imported users are invitation candidates only — a bbPress export carries no marketing consent, so everyone without explicit opt-in evidence on their own record arrives NOT subscribed. Nothing is sent by this import; invitation sending is a separate approved step.',
].join(' ')
