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
 * CSI-05C — Discourse adapter: pre-conversion for an owner-authorized
 * Discourse community export (CSI-05 charter §2, Discourse row, P1).
 *
 * INPUT FORMAT CALL (recorded plainly, as CSI-05B did for its
 * bundle): Discourse's native full export is an admin backup — a
 * tar.gz around a PostgreSQL dump. That route is closed here twice
 * over: charter §6 forbids running imported SQL dumps, and the
 * engine's hostile-input gate refuses archives outright. So, exactly
 * like 05B, the input is a documented, versioned, owner-supplied
 * structured export the site admin assembles from Discourse's own
 * admin tooling: per-table JSON exports of categories, topics, posts
 * and users produced with the Data Explorer plugin (or an equivalent
 * admin export), with columns aliased to the names below. Unknown
 * format/version fails safely.
 *
 * Supplied format `renegade-discourse-supplied-export` v1 (JSON):
 *
 *   format            the format string above (required)
 *   version           1 (required; unknown versions fail safely)
 *   exportedAt        ISO timestamp of the export (optional)
 *   site              { id?, title, baseUrl?, description? } — the
 *                     source community (required; title names the
 *                     recreated structure)
 *   categories        [{ id, name, slug?, description?,
 *                        parent_category_id?, position?,
 *                        read_restricted?, groups? }] — `groups` is
 *                     the optional list of group names holding read
 *                     access when the category is restricted
 *   topics            [{ id, title, category_id, user_id,
 *                        archetype, visible, created_at,
 *                        deleted_at?, ... }] — archetype
 *                     'private_message' is a private communication
 *                     and is excluded, never imported (charter §6)
 *   posts             [{ id, topic_id, user_id, post_number, raw?,
 *                        cooked?, created_at, post_type, hidden?,
 *                        deleted_at?, reply_to_post_number?, ... }]
 *                     post_number 1 is the topic's opening post and
 *                     rides with the topic; post_type 1 is a regular
 *                     post — whispers (4), small actions (3) and
 *                     moderator actions (2) are not content
 *   users             [{ id, username, name?, email?, created_at,
 *                        ... }] — invitation candidates only; a
 *                     Discourse export carries no marketing consent,
 *                     so consent stays unknown = NOT subscribed (§5)
 *   uploads           [{ id, post_id?, original_filename, url? }] —
 *                     attachment references; media itself is never
 *                     fetched (no remote fetching, no SSRF surface)
 *   suppressions      [{ email, reason, occurredAt }] — an optional
 *                     owner-supplied suppression list, landed before
 *                     any member record per the §4 ordering
 *
 * STRUCTURE CALL: the Discourse instance itself becomes one
 * forum-section (the community root, mirroring 05B's group ->
 * section); categories become forums inside it, with
 * parent_category_id expressed as the forum parent link, so
 * subcategories keep their hierarchy. Topics land in their category's
 * forum. The generic `post` kind is deliberately unused: Discourse
 * has no standalone posts — every post belongs to a topic, the
 * opening post rides with its topic, and later posts are replies.
 *
 * VISIBILITY ONLY NARROWS (M08): a category carrying group
 * restrictions caps everything inside it at members; an unlisted
 * (visible: false) or hidden record caps at private; where the
 * export carries no restriction data a record keeps its own class,
 * and anything ambiguous stays unknown — staged private/review by
 * the writers. Nothing lands more public than its source.
 */

export const DISCOURSE_EXPORT_FORMAT = 'renegade-discourse-supplied-export'
export const DISCOURSE_EXPORT_VERSION = 1
export const DISCOURSE_BUNDLE_KIND = 'discourse-bundle'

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

export type DiscourseExport = {
  root: Record<string, unknown>
  site: Record<string, unknown>
}

/** Parse + structurally validate a supplied Discourse export. Throws MigrationInputError on any refusal. */
export function parseDiscourseExport(sourceText: string): DiscourseExport {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceText)
  } catch {
    throw new MigrationInputError('The Discourse export is not valid JSON.')
  }
  assertMigrationJsonShape(parsed, 0)
  const root = asRecord(parsed)
  if (!root) throw new MigrationInputError('The Discourse export must be a JSON object.')
  if (root.format !== DISCOURSE_EXPORT_FORMAT)
    throw new MigrationInputError(
      `Unsupported export format "${String(root.format ?? '')}". Expected "${DISCOURSE_EXPORT_FORMAT}". A Discourse admin backup (a tar.gz of a database dump) is never accepted — supply the structured export described in the operator instructions.`,
    )
  if (root.version !== DISCOURSE_EXPORT_VERSION)
    throw new MigrationInputError(
      `Unsupported Discourse export version "${String(root.version ?? '')}". This adapter implements version ${DISCOURSE_EXPORT_VERSION} and fails safely on unknown schemas.`,
    )
  // §5 rejection discipline, applied to the whole export before any
  // record is read: Discourse user data can carry credential material
  // (password hashes, tokens) — anywhere in the supplied file it
  // refuses the file outright, before any dry run.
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
  'categories',
  'topics',
  'posts',
  'users',
  'uploads',
  'suppressions',
])

const countSourceRecords = (root: Record<string, unknown>): number =>
  1 +
  optArray(root.categories).length +
  optArray(root.topics).length +
  optArray(root.posts).length +
  optArray(root.users).length +
  optArray(root.uploads).length +
  optArray(root.suppressions).length

/** Upload-time inventory for a bundle artifact (sections + record count, no content served back). */
export function inspectDiscourseExport(sourceText: string): {
  headers: string[]
  rowCount: number
  warnings: string[]
} {
  const { root } = parseDiscourseExport(sourceText)
  const warnings: string[] = []
  for (const key of Object.keys(root))
    if (!KNOWN_SECTIONS.has(key))
      warnings.push(`Export section "${key}" is not part of the supplied format and is ignored.`)
  return {
    headers: Object.keys(root).sort(),
    rowCount: countSourceRecords(root),
    warnings,
  }
}

export const DISCOURSE_DEFAULT_MAPPINGS: Partial<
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
    { source: 'parent', target: 'parentRef', transform: 'copy' },
    { source: 'author', target: 'authorRef', transform: 'copy' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
}

const KNOWN_RECORD_FIELDS: Record<string, ReadonlySet<string>> = {
  categories: new Set([
    'id',
    'name',
    'slug',
    'description',
    'parent_category_id',
    'position',
    'read_restricted',
    'groups',
  ]),
  topics: new Set([
    'id',
    'title',
    'slug',
    'category_id',
    'user_id',
    'archetype',
    'visible',
    'created_at',
    'deleted_at',
  ]),
  posts: new Set([
    'id',
    'topic_id',
    'user_id',
    'post_number',
    'raw',
    'cooked',
    'created_at',
    'post_type',
    'hidden',
    'deleted_at',
    'reply_to_post_number',
  ]),
  users: new Set(['id', 'username', 'name', 'email', 'created_at']),
  uploads: new Set(['id', 'post_id', 'original_filename', 'url', 'extension']),
  suppressions: new Set(['email', 'reason', 'occurredAt']),
}

const NON_CONTENT_POST_TYPES: Record<number, string> = {
  2: 'a moderator action',
  3: 'a small action',
  4: 'a whisper',
}

const categoryRef = (rawId: string) => `category:${rawId}`
const topicRef = (rawId: string) => `topic:${rawId}`
const postRef = (rawId: string) => `post:${rawId}`
const userRef = (rawId: string) => `user:${rawId}`

export function convertDiscourseExport(sourceText: string): MigrationAdapterConversion {
  const { root, site } = parseDiscourseExport(sourceText)
  const siteId = optId(site.id) ?? 'discourse'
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
      warnings.push(`Export section "${key}" is not part of the supplied format and is ignored.`)
  for (const [section, known] of Object.entries(KNOWN_RECORD_FIELDS)) {
    const unknownFields = new Set<string>()
    for (const record of optArray(root[section]))
      for (const field of Object.keys(record)) if (!known.has(field)) unknownFields.add(field)
    for (const field of [...unknownFields].sort())
      warnings.push(
        `Field "${field}" in ${section} is not portable to a Renegade destination and was ignored (historical counts, trust levels and badges are never fabricated as local actions).`,
      )
  }

  // --- Structure: the instance -> one forum-section; categories ->
  // forums inside it, parent_category_id -> the forum parent link.
  const siteDescription = [
    optString(site.description) ?? '',
    optString(site.baseUrl) ? `Imported from ${optString(site.baseUrl)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  push('forum-section', [
    { id: siteId, name: siteTitle, description: siteDescription, sortOrder: 0 },
  ])
  const categories = optArray(root.categories)
  const categoryById = new Map<string, Record<string, unknown>>()
  for (const category of categories) {
    const id = optId(category.id)
    if (id) categoryById.set(id, category)
  }
  const categoryRestricted = (category: Record<string, unknown>): boolean =>
    category.read_restricted === true ||
    (Array.isArray(category.groups) && category.groups.length > 0)
  const categoryAccess = new Map<string, AccessClass>()
  for (const [id, category] of categoryById)
    categoryAccess.set(id, categoryRestricted(category) ? 'members' : 'public')
  // Emit parents before children so forum parent links resolve in
  // dependency order; a parent the export does not supply is dropped
  // with a warning, never invented.
  const forumRows: Record<string, unknown>[] = []
  const emittedCategories = new Set<string>()
  const emitCategory = (category: Record<string, unknown>) => {
    const id = optId(category.id)
    if (!id || emittedCategories.has(id)) return
    emittedCategories.add(id)
    const parentRaw = optId(category.parent_category_id)
    let parent: string | undefined
    if (parentRaw) {
      if (categoryById.has(parentRaw) && parentRaw !== id) parent = categoryRef(parentRaw)
      else
        warnings.push(
          `Category ${id} names parent category "${parentRaw}", which the export does not supply; the category was imported at the top level rather than placed under an invented parent.`,
        )
    }
    forumRows.push({
      id: categoryRef(id),
      name: optString(category.name) ?? `Category ${id}`,
      description: optString(category.description) ?? '',
      section: siteId,
      ...(parent ? { parent } : {}),
      sortOrder: typeof category.position === 'number' ? category.position : forumRows.length,
    })
  }
  for (let pass = 0; pass <= categories.length; pass++) {
    let progressed = false
    for (const category of categories) {
      const id = optId(category.id)
      if (!id || emittedCategories.has(id)) continue
      const parentRaw = optId(category.parent_category_id)
      if (parentRaw && categoryById.has(parentRaw) && !emittedCategories.has(parentRaw)) continue
      emitCategory(category)
      progressed = true
    }
    if (!progressed) break
  }
  for (const category of categories) emitCategory(category)
  push('forum', forumRows)

  // --- Users -> member datasets: invitation candidates only. A
  // Discourse export carries no marketing consent, so no consent
  // value is supplied and normalization stores unknown = NOT
  // subscribed (§5/M11). Staff flags are never imported as local
  // privileges. People are never merged on email alone: a second
  // account sharing an address is a named duplicate, first wins.
  const memberRows: Record<string, unknown>[] = []
  const seenEmails = new Set<string>()
  const authorNames: Record<string, string> = {}
  let staffFlagged = 0
  for (const record of optArray(root.users)) {
    const id = optId(record.id)
    const displayName = optString(record.name) ?? optString(record.username)
    if (id && displayName) authorNames[userRef(id)] = displayName
    if (record.admin === true || record.moderator === true) staffFlagged++
    const emailRaw = optString(record.email)
    if (!id || !emailRaw) {
      rejected.push({
        code: 'migration.discourse_candidate_rejected',
        externalId: id ? userRef(id) : null,
        message: `Discourse user ${id ?? '(no ID)'} (${displayName ?? 'unnamed'}) has no email address in the export and cannot become an invitation candidate. It was not imported — a username alone is not an invitation channel.`,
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
        code: 'migration.discourse_candidate_duplicate',
        externalId: userRef(id),
        message: `Discourse user ${userRef(id)} shares email ${emailRaw} with an earlier account in the export; the first occurrence wins and people are never merged on email alone.`,
      })
      continue
    }
    seenEmails.add(emailKey)
    memberRows.push({
      id: userRef(id),
      email: emailRaw,
      name: displayName ?? emailRaw,
      created: optString(record.created_at),
    })
  }
  if (staffFlagged)
    warnings.push(
      `${staffFlagged} exported user(s) held Discourse staff flags (admin/moderator). Privileges are never imported from an export (charter §5); those users arrive as ordinary invitation candidates and any local role is a separate operator decision.`,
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

  // --- Posts grouped by topic: the opening post rides with its
  // topic; later posts become replies.
  const postsByTopic = new Map<string, Record<string, unknown>[]>()
  for (const post of optArray(root.posts)) {
    const topicId = optId(post.topic_id)
    if (!topicId) continue
    const list = postsByTopic.get(topicId) ?? []
    list.push(post)
    postsByTopic.set(topicId, list)
  }
  const openingPostOf = (topicId: string): Record<string, unknown> | undefined =>
    (postsByTopic.get(topicId) ?? []).find((post) => post.post_number === 1)
  const postBody = (post: Record<string, unknown>): string =>
    optString(post.raw) ?? optString(post.cooked) ?? ''
  const isDeleted = (record: Record<string, unknown>): boolean =>
    Boolean(optString(record.deleted_at))
  const isRegularPost = (post: Record<string, unknown>): boolean =>
    (typeof post.post_type === 'number' ? post.post_type : 1) === 1

  // --- Topics: private messages are private communications and are
  // excluded outright (charter §6); deleted topics are rejected;
  // a topic naming an unsupplied category is unresolved, never
  // placed in an invented home.
  const topicRows: Record<string, unknown>[] = []
  const importedTopicIds = new Set<string>()
  const topicAccess = new Map<string, AccessClass>()
  for (const record of optArray(root.topics)) {
    const id = optId(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.discourse_topic_rejected',
        externalId: null,
        message: 'An exported topic has no stable source ID and cannot be imported idempotently.',
      })
      continue
    }
    const ref = topicRef(id)
    if (isDeleted(record)) {
      rejected.push({
        code: 'migration.discourse_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} was deleted at the source and was not imported.`,
      })
      continue
    }
    const archetype = optString(record.archetype) ?? 'regular'
    if (archetype === 'private_message') {
      rejected.push({
        code: 'migration.discourse_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} is a Discourse private message. Private communications are excluded from migration (charter §6) and are never imported as content.`,
      })
      continue
    }
    if (archetype !== 'regular') {
      rejected.push({
        code: 'migration.discourse_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} has archetype "${archetype}", which has no forum destination in this slice, and was not imported.`,
      })
      continue
    }
    const categoryId = optId(record.category_id)
    if (!categoryId || !categoryById.has(categoryId)) {
      unresolved.push({
        code: 'migration.discourse_topic_unresolved',
        externalId: ref,
        message: `Topic ${ref} names category "${categoryId ?? ''}", which the export does not supply. It was left unresolved rather than placed in an invented category.`,
      })
      continue
    }
    let access: AccessClass = categoryAccess.get(categoryId) ?? 'unknown'
    if (record.visible === false) access = narrower(access, 'private')
    const opening = openingPostOf(id)
    if (opening && isRegularPost(opening) && !isDeleted(opening) && opening.hidden === true)
      access = narrower(access, 'private')
    if (!opening)
      warnings.push(
        `Topic ${ref} has no opening post in the export; it was imported with an empty opening body rather than a fabricated one.`,
      )
    importedTopicIds.add(id)
    topicAccess.set(id, access)
    topicRows.push({
      id: ref,
      title: optString(record.title) ?? 'Untitled topic',
      body: opening && isRegularPost(opening) && !isDeleted(opening) ? postBody(opening) : '',
      forum: categoryRef(categoryId),
      author: optId(record.user_id) ? userRef(optId(record.user_id)!) : undefined,
      visibility: access,
      created: optString(record.created_at),
    })
    accessClassByExternalId[ref] = access
  }
  push('topic', topicRows)

  // --- Posts: every post is accounted exactly once — merged into
  // its topic (opening post), converted to a reply, rejected
  // (deleted, or not content: whisper / small action / moderator
  // action), or unresolved (its topic was not imported).
  const replyRows: Record<string, unknown>[] = []
  let mergedOpeningPosts = 0
  for (const post of optArray(root.posts)) {
    const id = optId(post.id)
    const topicId = optId(post.topic_id)
    const ref = id ? postRef(id) : null
    if (!id || !topicId) {
      unresolved.push({
        code: 'migration.discourse_reply_unresolved',
        externalId: ref,
        message: `Post ${ref ?? '(no ID)'} does not name an exported topic and was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    if (isDeleted(post)) {
      rejected.push({
        code: 'migration.discourse_post_rejected',
        externalId: ref,
        message: `Post ${ref} was deleted at the source and was not imported.`,
      })
      continue
    }
    if (!isRegularPost(post)) {
      const postType = typeof post.post_type === 'number' ? post.post_type : 0
      rejected.push({
        code: 'migration.discourse_post_rejected',
        externalId: ref,
        message: `Post ${ref} is ${NON_CONTENT_POST_TYPES[postType] ?? 'a non-content post type'} (post_type ${postType}), not community content, and was not imported.`,
      })
      continue
    }
    if (!importedTopicIds.has(topicId)) {
      unresolved.push({
        code: 'migration.discourse_reply_unresolved',
        externalId: ref,
        message: `Post ${ref} belongs to topic ${topicRef(topicId)}, which was not imported (excluded, deleted, unresolved or absent from the export). It was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    if (post.post_number === 1) {
      // The opening post rides with its topic (envelope convention):
      // counted as merged in the reconciliation, never double-counted
      // as a separate reply.
      mergedOpeningPosts++
      continue
    }
    let parent: string | undefined
    const replyTo = post.reply_to_post_number
    if (typeof replyTo === 'number' && replyTo > 1) {
      const parentPost = (postsByTopic.get(topicId) ?? []).find(
        (candidate) => candidate.post_number === replyTo,
      )
      const parentId = parentPost ? optId(parentPost.id) : undefined
      if (parentPost && parentId && isRegularPost(parentPost) && !isDeleted(parentPost))
        parent = postRef(parentId)
    }
    replyRows.push({
      id: postRef(id),
      body: postBody(post),
      topic: topicRef(topicId),
      ...(parent ? { parent } : {}),
      author: optId(post.user_id) ? userRef(optId(post.user_id)!) : undefined,
      created: optString(post.created_at),
    })
    accessClassByExternalId[postRef(id)] =
      post.hidden === true
        ? narrower(topicAccess.get(topicId) ?? 'unknown', 'private')
        : (topicAccess.get(topicId) ?? 'unknown')
  }
  push('reply', replyRows)

  // --- Uploads/attachments: references only. Media is never fetched
  // remotely (no SSRF surface); each upload is named as unresolved
  // with the manual media path in the manual tasks below.
  for (const upload of optArray(root.uploads)) {
    const id = optId(upload.id)
    const filename = optString(upload.original_filename) ?? '(unnamed file)'
    const postId = optId(upload.post_id)
    unresolved.push({
      code: 'migration.discourse_upload_unresolved',
      externalId: id ? `upload:${id}` : null,
      message: `Upload "${filename}"${postId ? ` (attached to post ${postRef(postId)})` : ''} was not transferred: the import never fetches remote media. Move it through the manual media task on this plan and it can be attached locally.`,
    })
  }

  // --- Manual handoffs (§7): steps with no supported automated
  // path. Operator to-dos only, never provider-verified deliveries.
  const baseUrl = optString(site.baseUrl)
  const manualTasks: MigrationManualTask[] = [
    {
      kind: 'discourse-announcement',
      title: 'Post the transition announcement in the source Discourse (manual)',
      detail:
        'This import never writes to the source Discourse, so announcing the move there is a manual handoff: post the copy as a new topic in your Discourse yourself. It is recorded as a manual task only — never as a provider-verified delivery. Invitation sending itself is a separate approved step (CSI-05H) and is not part of this import.',
      copy: `${siteTitle} is moving to our own home on the web${baseUrl ? ` (from ${baseUrl})` : ''}. Our categories, topics and history are coming with us. Follow the invitation when it arrives to claim your place — you will create an independent login, no Discourse account needed.`,
    },
    {
      kind: 'discourse-media-transfer',
      title: 'Move uploaded files into the Renegade media library (manual)',
      detail:
        'The export carries attachment references only, and the import never fetches remote media (no SSRF surface, no bypassing source access controls). Download the uploads from your Discourse admin backup or uploads area yourself and add them to the Renegade media library; the dry-run report names every untransferred file.',
    },
  ]

  // Merged is not a conversion bucket; opening posts ride with
  // their topics. The reconciliation the operator reads is:
  // converted dataset rows + merged opening posts + rejected +
  // duplicates + unresolved = sourceRecords. It is surfaced as a
  // warning so it is named in the dry-run report itself.
  if (mergedOpeningPosts)
    warnings.push(
      `${mergedOpeningPosts} opening post(s) ride with their topics and are counted as merged into the topic records, not as separate replies.`,
    )
  return {
    datasets,
    rejected,
    duplicates,
    unresolved,
    manualTasks,
    warnings,
    sourceRecords: countSourceRecords(root),
    generated: 0,
    accessClassByExternalId,
    authorNames,
  }
}

export const DISCOURSE_OPERATOR_INSTRUCTIONS = [
  'Discourse migration starts from an export you control: do NOT upload a Discourse admin backup — it is a database dump (a tar.gz) and is refused. Instead, in your Discourse admin, use the Data Explorer plugin (or an equivalent admin export) to export categories, topics, posts and users as JSON, alias the columns to the documented names, and assemble the single supplied-export file described in the adapter documentation.',
  'Remove any credential material before supplying the file: a real users export must never include password hashes, tokens or session data, and the import refuses files containing them.',
  'Private messages are excluded by design and are never imported. Whispers, small actions, moderator actions and deleted records are named in the dry run and left behind.',
  'Imported users are invitation candidates only — a Discourse export carries no marketing consent, so everyone arrives NOT subscribed. Nothing is sent by this import; invitation sending is a separate approved step.',
  'Attachments are references only: media moves through the manual media task on the plan, never by remote fetching.',
].join(' ')
