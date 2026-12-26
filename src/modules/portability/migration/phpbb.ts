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
 * CSI-05D — phpBB adapter: pre-conversion for an owner-supplied
 * phpBB board export (CSI-05 charter §2, phpBB row).
 *
 * INPUT FORMAT CALL (recorded plainly, as CSI-05B/05C did for their
 * bundles): a phpBB board's native full backup is a database dump
 * (SQL, often gzipped) of the phpbb_* tables. That route is closed
 * here twice over: charter §6 forbids running imported SQL dumps,
 * and the engine's hostile-input gate refuses archives outright.
 * So, exactly like 05B/05C, the input is a documented, versioned,
 * owner-supplied structured export the board owner assembles from
 * material they legitimately hold — their own board's
 * backup-derived data, exported per table to JSON with the columns
 * named below (an admin-panel export, a read-only query against
 * their own database, or an equivalent owner-side tool). Only the
 * documented non-credential columns are supplied: a real phpBB
 * users table carries password hashes and session keys, and those
 * NEVER cross — the whole-file §5 scan refuses the export outright
 * if credential or session material appears anywhere in it, before
 * any record is read and before any dry run. There is no scraping,
 * no remote fetching and no live phpBB connection anywhere in this
 * path. Unknown format/version fails safely.
 *
 * Supplied format `renegade-phpbb-supplied-export` v1 (JSON):
 *
 *   format            the format string above (required)
 *   version           1 (required; unknown versions fail safely)
 *   exportedAt        ISO timestamp of the export (optional)
 *   board             { id?, name, description?, baseUrl? } — the
 *                     source board (required; name identifies the
 *                     community whose owner authorized the export)
 *   categories        [{ id, name, description?, position? }] —
 *                     phpBB categories (the grouping rows of the
 *                     forums table) become forum sections
 *   forums            [{ id, category_id, parent_id?, name,
 *                        description?, position?, restricted?,
 *                        groups? }] — forums become forums inside
 *                     their category's section; parent_id is a
 *                     subforum link; `restricted`/`groups` record
 *                     that read access was limited to members
 *   topics            [{ id, forum_id, user_id, title,
 *                        created_at, visibility?, first_post_id? }]
 *                     — visibility is phpBB's topic_visibility:
 *                     1 approved, 0 unapproved, 3 reapprove,
 *                     2 deleted (never imported)
 *   posts             [{ id, topic_id, user_id, text,
 *                        created_at, visibility?,
 *                        reply_to_post_id? }] — text is the post's
 *                     BBCode source, carried verbatim into the
 *                     staged draft for operator review; the topic's
 *                     first post (first_post_id, else the earliest
 *                     post) rides with the topic; post_visibility
 *                     uses the same codes as topics
 *   users             [{ id, username, displayName?, email?,
 *                        registered_at?, user_type?,
 *                        group?, invitationConsent? }] —
 *                     invitation candidates only. user_type is
 *                     phpBB's: 0 normal, 1 inactive, 2 ignore/bot,
 *                     3 founder. invitationConsent is the ONLY
 *                     consent evidence: `true` or an ISO date
 *                     string records an explicit opt-in the owner
 *                     holds; `false` records an explicit opt-out;
 *                     anything else (or its absence) is unknown =
 *                     NOT subscribed (§5/M11), never assumed
 *   attachments       [{ id, post_id?, filename, extension? }] —
 *                     attachment references; media itself is never
 *                     fetched (no remote fetching, no SSRF surface)
 *   suppressions      [{ email, reason, occurredAt }] — an optional
 *                     owner-supplied suppression list, landed before
 *                     any member record per the §4 ordering
 *   announcement      { text } — optional copy for the manual
 *                     transition announcement on the source board
 *
 * STRUCTURE CALL: categories become forum-sections and forums
 * become forums inside them (subforums keep their parent link),
 * mirroring phpBB's own hierarchy. The board object itself is the
 * container and is not a source record — the reconciliation counts
 * the categories, forums, topics, posts, users, attachments and
 * suppressions. The generic `post` kind is deliberately unused:
 * phpBB has no standalone posts — every post belongs to a topic,
 * the first post rides with its topic, and later posts are replies.
 *
 * VISIBILITY ONLY NARROWS (M08): a restricted forum caps
 * everything inside it at members; an unapproved or reapprove
 * topic/post (visibility 0/3) caps at private; where the export
 * carries no restriction data a record keeps its own class, and
 * anything ambiguous stays unknown — staged private/review by the
 * writers. Nothing lands more public than its source, and
 * members-only content never becomes public.
 */

export const PHPBB_EXPORT_FORMAT = 'renegade-phpbb-supplied-export'
export const PHPBB_EXPORT_VERSION = 1
export const PHPBB_BUNDLE_KIND = 'phpbb-bundle'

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

export type PhpbbExport = {
  root: Record<string, unknown>
  board: Record<string, unknown>
}

/** Parse + structurally validate a supplied phpBB export. Throws MigrationInputError on any refusal. */
export function parsePhpbbExport(sourceText: string): PhpbbExport {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceText)
  } catch {
    throw new MigrationInputError('The phpBB export is not valid JSON.')
  }
  assertMigrationJsonShape(parsed, 0)
  const root = asRecord(parsed)
  if (!root) throw new MigrationInputError('The phpBB export must be a JSON object.')
  if (root.format !== PHPBB_EXPORT_FORMAT)
    throw new MigrationInputError(
      `Unsupported export format "${String(root.format ?? '')}". Expected "${PHPBB_EXPORT_FORMAT}". A phpBB backup (a database dump) is never accepted — supply the structured export described in the operator instructions.`,
    )
  if (root.version !== PHPBB_EXPORT_VERSION)
    throw new MigrationInputError(
      `Unsupported phpBB export version "${String(root.version ?? '')}". This adapter implements version ${PHPBB_EXPORT_VERSION} and fails safely on unknown schemas.`,
    )
  // §5 rejection discipline, applied to the whole export before any
  // record is read: phpBB user data can carry credential material
  // (password hashes, session keys, tokens) — anywhere in the
  // supplied file it refuses the file outright, before any dry run.
  const forbidden: string[] = []
  scanForbiddenKeys(root, '', forbidden)
  if (forbidden.length)
    throw new MigrationInputError(
      `The export contains secret material at ${forbidden.slice(0, 5).join(', ')}. Passwords, hashes, session cookies and tokens can never cross an import boundary — remove them and supply the export again.`,
    )
  const board = asRecord(root.board)
  if (!board || !optString(board.name))
    throw new MigrationInputError(
      'The export must identify the source board (board.name) whose owner authorized it.',
    )
  return { root, board }
}

const KNOWN_SECTIONS = new Set([
  'format',
  'version',
  'exportedAt',
  'board',
  'categories',
  'forums',
  'topics',
  'posts',
  'users',
  'attachments',
  'suppressions',
  'announcement',
])

const countSourceRecords = (root: Record<string, unknown>): number =>
  optArray(root.categories).length +
  optArray(root.forums).length +
  optArray(root.topics).length +
  optArray(root.posts).length +
  optArray(root.users).length +
  optArray(root.attachments).length +
  optArray(root.suppressions).length

/** Upload-time inventory for a bundle artifact (sections + record count, no content served back). */
export function inspectPhpbbExport(sourceText: string): {
  headers: string[]
  rowCount: number
  warnings: string[]
} {
  const { root } = parsePhpbbExport(sourceText)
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

export const PHPBB_DEFAULT_MAPPINGS: Partial<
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
  categories: new Set(['id', 'name', 'description', 'position']),
  forums: new Set([
    'id',
    'category_id',
    'parent_id',
    'name',
    'description',
    'position',
    'restricted',
    'groups',
  ]),
  topics: new Set([
    'id',
    'forum_id',
    'user_id',
    'title',
    'created_at',
    'visibility',
    'first_post_id',
  ]),
  posts: new Set([
    'id',
    'topic_id',
    'user_id',
    'text',
    'created_at',
    'visibility',
    'reply_to_post_id',
  ]),
  users: new Set([
    'id',
    'username',
    'displayName',
    'email',
    'registered_at',
    'user_type',
    'group',
    'invitationConsent',
  ]),
  attachments: new Set(['id', 'post_id', 'filename', 'extension']),
  suppressions: new Set(['email', 'reason', 'occurredAt']),
}

const categoryRef = (rawId: string) => `category:${rawId}`
const forumRef = (rawId: string) => `forum:${rawId}`
const topicRef = (rawId: string) => `topic:${rawId}`
const postRef = (rawId: string) => `post:${rawId}`
const userRef = (rawId: string) => `user:${rawId}`

/** phpBB item visibility: 1 approved; 0 unapproved / 3 reapprove are not public; 2 deleted. */
const visibilityCode = (record: Record<string, unknown>): number =>
  typeof record.visibility === 'number' ? record.visibility : 1
const isDeleted = (record: Record<string, unknown>): boolean => visibilityCode(record) === 2
const isUnapproved = (record: Record<string, unknown>): boolean =>
  visibilityCode(record) === 0 || visibilityCode(record) === 3

export function convertPhpbbExport(sourceText: string): MigrationAdapterConversion {
  const { root, board } = parsePhpbbExport(sourceText)
  const boardName = optString(board.name)!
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
        `Field "${field}" in ${section} is not portable to a Renegade destination and was ignored (historical counts and extension data are never fabricated as local actions).`,
      )
  }

  // --- Structure: categories -> forum-sections; forums -> forums
  // inside their category's section, parent_id -> the forum parent
  // link (subforums). A forum naming an unsupplied category is
  // unresolved, never placed in an invented section.
  const categories = optArray(root.categories)
  const categoryById = new Map<string, Record<string, unknown>>()
  for (const category of categories) {
    const id = optId(category.id)
    if (id) categoryById.set(id, category)
  }
  push(
    'forum-section',
    categories
      .filter((category) => optId(category.id))
      .map((category, index) => ({
        id: categoryRef(optId(category.id)!),
        name: optString(category.name) ?? `Category ${optId(category.id)}`,
        description: optString(category.description) ?? '',
        sortOrder: typeof category.position === 'number' ? category.position : index,
      })),
  )
  const forums = optArray(root.forums)
  const forumById = new Map<string, Record<string, unknown>>()
  for (const forum of forums) {
    const id = optId(forum.id)
    if (id) forumById.set(id, forum)
  }
  const forumRestricted = (forum: Record<string, unknown>): boolean =>
    forum.restricted === true || (Array.isArray(forum.groups) && forum.groups.length > 0)
  const forumAccess = new Map<string, AccessClass>()
  for (const [id, forum] of forumById)
    forumAccess.set(id, forumRestricted(forum) ? 'members' : 'public')
  const forumRows: Record<string, unknown>[] = []
  const emittedForums = new Set<string>()
  const emitForum = (forum: Record<string, unknown>) => {
    const id = optId(forum.id)
    if (!id || emittedForums.has(id)) return
    const categoryId = optId(forum.category_id)
    if (!categoryId || !categoryById.has(categoryId)) {
      unresolved.push({
        code: 'migration.phpbb_forum_unresolved',
        externalId: forumRef(id),
        message: `Forum ${forumRef(id)} names category "${categoryId ?? ''}", which the export does not supply. It was left unresolved rather than placed in an invented section.`,
      })
      emittedForums.add(id)
      return
    }
    emittedForums.add(id)
    const parentRaw = optId(forum.parent_id)
    let parent: string | undefined
    if (parentRaw) {
      if (forumById.has(parentRaw) && parentRaw !== id) parent = forumRef(parentRaw)
      else
        warnings.push(
          `Forum ${id} names parent forum "${parentRaw}", which the export does not supply; the forum was imported at the top level of its section rather than placed under an invented parent.`,
        )
    }
    forumRows.push({
      id: forumRef(id),
      name: optString(forum.name) ?? `Forum ${id}`,
      description: optString(forum.description) ?? '',
      section: categoryRef(categoryId),
      ...(parent ? { parent } : {}),
      sortOrder: typeof forum.position === 'number' ? forum.position : forumRows.length,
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
  const importedForumIds = new Set(forumRows.map((row) => String(row.id).slice('forum:'.length)))

  // --- Users -> member datasets: invitation candidates only.
  // Consent discipline (§5/M11): only an explicit opt-in the owner
  // recorded counts as consent evidence — `invitationConsent: true`
  // or an ISO opt-in date is carried through the consent
  // classification as subscribed-with-evidence; `false` is an
  // explicit opt-out; anything else is omitted, so normalization
  // stores unknown = NOT subscribed, never assumed. Bots
  // (user_type 2) are not people and are rejected by name. Staff
  // standing is never imported as a local privilege. People are
  // never merged on email alone: a second account sharing an
  // address is a named duplicate, first wins.
  const memberRows: Record<string, unknown>[] = []
  const seenEmails = new Set<string>()
  const authorNames: Record<string, string> = {}
  let staffFlagged = 0
  for (const record of optArray(root.users)) {
    const id = optId(record.id)
    const displayName = optString(record.displayName) ?? optString(record.username)
    if (id && displayName) authorNames[userRef(id)] = displayName
    if (record.user_type === 3 || optString(record.group) === 'ADMINISTRATORS') staffFlagged++
    if (record.user_type === 2) {
      rejected.push({
        code: 'migration.phpbb_candidate_rejected',
        externalId: id ? userRef(id) : null,
        message: `phpBB user ${id ? userRef(id) : '(no ID)'} (${displayName ?? 'unnamed'}) is a bot/ignore account (user_type 2), not a person, and cannot become an invitation candidate.`,
      })
      continue
    }
    const emailRaw = optString(record.email)
    if (!id || !emailRaw) {
      rejected.push({
        code: 'migration.phpbb_candidate_rejected',
        externalId: id ? userRef(id) : null,
        message: `phpBB user ${id ?? '(no ID)'} (${displayName ?? 'unnamed'}) has no email address in the export and cannot become an invitation candidate. It was not imported — a username alone is not an invitation channel.`,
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
        code: 'migration.phpbb_candidate_duplicate',
        externalId: userRef(id),
        message: `phpBB user ${userRef(id)} shares email ${emailRaw} with an earlier account in the export; the first occurrence wins and people are never merged on email alone.`,
      })
      continue
    }
    seenEmails.add(emailKey)
    const consent = record.invitationConsent
    memberRows.push({
      id: userRef(id),
      email: emailRaw,
      name: displayName ?? emailRaw,
      ...(consent === true || consent === false || typeof consent === 'string'
        ? { optin: consent }
        : {}),
      created: optString(record.registered_at),
    })
  }
  if (staffFlagged)
    warnings.push(
      `${staffFlagged} exported user(s) held phpBB staff standing (founder or ADMINISTRATORS group). Privileges are never imported from an export (charter §5); those users arrive as ordinary invitation candidates and any local role is a separate operator decision.`,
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

  // --- Posts grouped by topic: the topic's first post rides with
  // its topic; later posts become replies.
  const postsByTopic = new Map<string, Record<string, unknown>[]>()
  for (const post of optArray(root.posts)) {
    const topicId = optId(post.topic_id)
    if (!topicId) continue
    const list = postsByTopic.get(topicId) ?? []
    list.push(post)
    postsByTopic.set(topicId, list)
  }
  const openingPostOf = (topic: Record<string, unknown>, topicId: string) => {
    const posts = postsByTopic.get(topicId) ?? []
    const firstId = optId(topic.first_post_id)
    const named = firstId ? posts.find((post) => optId(post.id) === firstId) : undefined
    if (named) return named
    return [...posts].sort((a, b) => Number(optId(a.id) ?? 0) - Number(optId(b.id) ?? 0))[0]
  }
  const postBody = (post: Record<string, unknown>): string => optString(post.text) ?? ''

  // --- Topics: deleted topics are rejected; a topic naming an
  // unsupplied (or unresolved) forum is unresolved, never placed
  // in an invented home; unapproved topics cap at private.
  const topicRows: Record<string, unknown>[] = []
  const importedTopicIds = new Set<string>()
  const topicAccess = new Map<string, AccessClass>()
  for (const record of optArray(root.topics)) {
    const id = optId(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.phpbb_topic_rejected',
        externalId: null,
        message: 'An exported topic has no stable source ID and cannot be imported idempotently.',
      })
      continue
    }
    const ref = topicRef(id)
    if (isDeleted(record)) {
      rejected.push({
        code: 'migration.phpbb_topic_rejected',
        externalId: ref,
        message: `Topic ${ref} was deleted at the source (topic_visibility 2) and was not imported.`,
      })
      continue
    }
    const forumId = optId(record.forum_id)
    if (!forumId || !importedForumIds.has(forumId)) {
      unresolved.push({
        code: 'migration.phpbb_topic_unresolved',
        externalId: ref,
        message: `Topic ${ref} names forum "${forumId ?? ''}", which the export does not supply (or which was itself unresolved). It was left unresolved rather than placed in an invented forum.`,
      })
      continue
    }
    let access: AccessClass = forumAccess.get(forumId) ?? 'unknown'
    if (isUnapproved(record)) access = narrower(access, 'private')
    const opening = openingPostOf(record, id)
    if (opening && !isDeleted(opening) && isUnapproved(opening))
      access = narrower(access, 'private')
    if (!opening)
      warnings.push(
        `Topic ${ref} has no posts in the export; it was imported with an empty opening body rather than a fabricated one.`,
      )
    importedTopicIds.add(id)
    topicAccess.set(id, access)
    topicRows.push({
      id: ref,
      title: optString(record.title) ?? 'Untitled topic',
      body: opening && !isDeleted(opening) ? postBody(opening) : '',
      forum: forumRef(forumId),
      author: optId(record.user_id) ? userRef(optId(record.user_id)!) : undefined,
      visibility: access,
      created: optString(record.created_at),
    })
    accessClassByExternalId[ref] = access
  }
  push('topic', topicRows)

  // --- Posts: every post is accounted exactly once — merged into
  // its topic (the first post), converted to a reply, rejected
  // (deleted at the source), or unresolved (its topic was not
  // imported).
  const replyRows: Record<string, unknown>[] = []
  let mergedOpeningPosts = 0
  const openingPostIds = new Set<string>()
  for (const record of optArray(root.topics)) {
    const topicId = optId(record.id)
    if (!topicId || !importedTopicIds.has(topicId)) continue
    const opening = openingPostOf(record, topicId)
    if (opening && optId(opening.id)) openingPostIds.add(optId(opening.id)!)
  }
  for (const post of optArray(root.posts)) {
    const id = optId(post.id)
    const topicId = optId(post.topic_id)
    const ref = id ? postRef(id) : null
    if (!id || !topicId) {
      unresolved.push({
        code: 'migration.phpbb_reply_unresolved',
        externalId: ref,
        message: `Post ${ref ?? '(no ID)'} does not name an exported topic and was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    if (isDeleted(post)) {
      rejected.push({
        code: 'migration.phpbb_post_rejected',
        externalId: ref,
        message: `Post ${ref} was deleted at the source (post_visibility 2) and was not imported.`,
      })
      continue
    }
    if (!importedTopicIds.has(topicId)) {
      unresolved.push({
        code: 'migration.phpbb_reply_unresolved',
        externalId: ref,
        message: `Post ${ref} belongs to topic ${topicRef(topicId)}, which was not imported (deleted, unresolved or absent from the export). It was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    if (openingPostIds.has(id)) {
      // The first post rides with its topic (envelope convention):
      // counted as merged in the reconciliation, never double-counted
      // as a separate reply.
      mergedOpeningPosts++
      continue
    }
    let parent: string | undefined
    const replyTo = optId(post.reply_to_post_id)
    if (replyTo && replyTo !== id) {
      const parentPost = (postsByTopic.get(topicId) ?? []).find(
        (candidate) => optId(candidate.id) === replyTo,
      )
      if (parentPost && !isDeleted(parentPost) && !openingPostIds.has(replyTo))
        parent = postRef(replyTo)
    }
    replyRows.push({
      id: postRef(id),
      body: postBody(post),
      topic: topicRef(topicId),
      ...(parent ? { parent } : {}),
      author: optId(post.user_id) ? userRef(optId(post.user_id)!) : undefined,
      created: optString(post.created_at),
    })
    accessClassByExternalId[postRef(id)] = isUnapproved(post)
      ? narrower(topicAccess.get(topicId) ?? 'unknown', 'private')
      : (topicAccess.get(topicId) ?? 'unknown')
  }
  push('reply', replyRows)

  // --- Attachments: references only. Media is never fetched
  // remotely (no SSRF surface); each attachment is named as
  // unresolved with the manual media path in the manual tasks below.
  for (const attachment of optArray(root.attachments)) {
    const id = optId(attachment.id)
    const filename = optString(attachment.filename) ?? '(unnamed file)'
    const postId = optId(attachment.post_id)
    unresolved.push({
      code: 'migration.phpbb_attachment_unresolved',
      externalId: id ? `attachment:${id}` : null,
      message: `Attachment "${filename}"${postId ? ` (attached to post ${postRef(postId)})` : ''} was not transferred: the import never fetches remote media. Move it through the manual media task on this plan and it can be attached locally.`,
    })
  }

  // --- Manual handoffs (§7): steps with no supported automated
  // path. Operator to-dos only, never provider-verified deliveries.
  const announcement = asRecord(root.announcement)
  const baseUrl = optString(board.baseUrl)
  const announcementCopy =
    optString(announcement?.text) ??
    `${boardName} is moving to our own home on the web${baseUrl ? ` (from ${baseUrl})` : ''}. Our categories, forums and history are coming with us. Follow the invitation when it arrives to claim your place — you will create an independent login, no phpBB account needed.`
  const manualTasks: MigrationManualTask[] = [
    {
      kind: 'phpbb-announcement',
      title: 'Post the transition announcement on the source phpBB board (manual)',
      detail:
        'This import never writes to the source board, so announcing the move there is a manual handoff: post the copy as a new topic on your phpBB board yourself (and lock or sticky it if your board allows). It is recorded as a manual task only — never as a provider-verified delivery. Invitation sending itself is a separate approved step (CSI-05H) and is not part of this import.',
      copy: announcementCopy,
    },
    {
      kind: 'phpbb-media-transfer',
      title: 'Move attached files into the Renegade media library (manual)',
      detail:
        'The export carries attachment references only, and the import never fetches remote media (no SSRF surface, no bypassing source access controls). Download the attachments from your phpBB files directory or admin backup yourself and add them to the Renegade media library; the dry-run report names every untransferred file.',
    },
  ]

  // Merged is not a conversion bucket; first posts ride with their
  // topics. The reconciliation the operator reads is:
  // converted dataset rows + merged first posts + rejected +
  // duplicates + unresolved = sourceRecords. It is surfaced as a
  // warning so it is named in the dry-run report itself.
  if (mergedOpeningPosts)
    warnings.push(
      `${mergedOpeningPosts} first post(s) ride with their topics and are counted as merged into the topic records, not as separate replies.`,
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

export const PHPBB_OPERATOR_INSTRUCTIONS = [
  'phpBB migration starts from an export you control: do NOT upload a phpBB backup — it is a database dump and is refused. Instead, export your own board\u2019s categories, forums, topics, posts, users and attachments to JSON with the documented column names (from your admin tooling or a read-only export of your own database) and assemble the single supplied-export file described in the adapter documentation.',
  'Strip credential material before supplying the file: a real phpBB users table carries password hashes and session keys, and the import refuses any file containing passwords, hashes, session cookies or tokens, anywhere in it, before any dry run.',
  'Deleted topics and posts are named in the dry run and left behind; unapproved content is staged private, and members-only forums stay members-only — nothing becomes more public than it was on your board.',
  'Imported users are invitation candidates only. Only an explicit opt-in you recorded counts as consent (invitationConsent); everyone else arrives NOT subscribed. Nothing is sent by this import; invitation sending is a separate approved step.',
  'Post text is carried as its BBCode source into staged drafts for your review. Attachments are references only: media moves through the manual media task on the plan, never by remote fetching.',
].join(' ')
