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
 * CSI-05B — Facebook Groups adapter: pre-conversion for the assisted
 * group migration (CSI-05 charter §2/§7). This is NOT an extraction
 * tool. Facebook offers no supported export of a group's member list
 * or history, so the input is a single JSON bundle the group owner
 * (or an organizer they authorized) supplies from material they
 * legitimately hold — their own group description/rules, the Space
 * layout they want recreated, their own posts, posts members
 * contributed with recorded consent, and invitation candidates they
 * are entitled to contact. There is no scraping, no session cookie,
 * no private API and no headless automation anywhere in this path.
 *
 * Supplied-material format `renegade-facebook-group-supplied-export`
 * v1 (JSON object):
 *
 *   format            the format string above (required)
 *   version           1 (required; unknown versions fail safely)
 *   exportedAt        ISO timestamp of the supply (optional)
 *   suppliedBy        { id, displayName, role: 'group-owner' } — the
 *                     organizer whose own material this is (required;
 *                     authorship of posts/topics is checked against
 *                     suppliedBy.id, never inferred from admin status)
 *   group             { id, name, description, rules, visibility }
 *   spaces            [{ id, name, description }] — layout to recreate
 *   posts             the organizer's own posts
 *                     [{ id, authorId, authorName, title?, body,
 *                        createdAt, visibility }]
 *   memberContributedPosts
 *                     posts a member contributed from their own
 *                     archive; each requires contributorConsent: true
 *   topics            organizer's discussion threads
 *                     [{ id, spaceId, title, body, authorId,
 *                        authorName, createdAt, visibility }]
 *   replies           replies inside imported topics
 *                     [{ id, topicId, body, authorId, authorName,
 *                        createdAt }]
 *   invitationCandidates
 *                     [{ id?, name, email, consent? }] — candidates
 *                     only; sending is CSI-05H, never this pass.
 *                     A candidate with no email cannot be invited and
 *                     is rejected, never silently dropped. A name
 *                     alone is not an extraction result.
 *   suppressions      [{ email, reason, occurredAt }] — landed before
 *                     any member record, per the §4 ordering
 *   announcement      { text } — copy for the manual transition post
 *
 * Visibility can only ever narrow across the boundary (M08): a
 * record's effective access class is the more restrictive of its own
 * visibility and the group's, and unknown stays unknown — which the
 * writers stage as private/review. Nothing here can make supplied
 * material public that was not public in a public group.
 */

export const FACEBOOK_GROUP_EXPORT_FORMAT = 'renegade-facebook-group-supplied-export'
export const FACEBOOK_GROUP_EXPORT_VERSION = 1
export const FACEBOOK_GROUP_BUNDLE_KIND = 'facebook-group-bundle'

type AccessClass = MigrationEnvelope['accessClass']

const VISIBILITY_RANK: Record<AccessClass, number> = {
  public: 0,
  members: 1,
  private: 2,
  unknown: 3,
}
const parseVisibility = (raw: unknown): AccessClass =>
  raw === 'public'
    ? 'public'
    : raw === 'members' || raw === 'member-only'
      ? 'members'
      : raw === 'private'
        ? 'private'
        : 'unknown'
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

export type FacebookGroupBundle = {
  root: Record<string, unknown>
  group: Record<string, unknown>
  suppliedBy: Record<string, unknown>
}

/** Parse + structurally validate a supplied bundle. Throws MigrationInputError on any refusal. */
export function parseFacebookGroupBundle(sourceText: string): FacebookGroupBundle {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceText)
  } catch {
    throw new MigrationInputError('The Facebook Groups bundle is not valid JSON.')
  }
  assertMigrationJsonShape(parsed, 0)
  const root = asRecord(parsed)
  if (!root) throw new MigrationInputError('The Facebook Groups bundle must be a JSON object.')
  if (root.format !== FACEBOOK_GROUP_EXPORT_FORMAT)
    throw new MigrationInputError(
      `Unsupported bundle format "${String(root.format ?? '')}". Expected "${FACEBOOK_GROUP_EXPORT_FORMAT}".`,
    )
  if (root.version !== FACEBOOK_GROUP_EXPORT_VERSION)
    throw new MigrationInputError(
      `Unsupported Facebook Groups bundle version "${String(root.version ?? '')}". This adapter implements version ${FACEBOOK_GROUP_EXPORT_VERSION} and fails safely on unknown schemas.`,
    )
  // §5 rejection discipline, applied to the whole bundle before any
  // record is read: secret/session material anywhere in the supplied
  // file refuses the file outright.
  const forbidden: string[] = []
  scanForbiddenKeys(root, '', forbidden)
  if (forbidden.length)
    throw new MigrationInputError(
      `The bundle contains secret material at ${forbidden.slice(0, 5).join(', ')}. Passwords, hashes, session cookies and tokens can never cross an import boundary — remove them and supply the bundle again.`,
    )
  const group = asRecord(root.group)
  if (!group || !optString(group.name))
    throw new MigrationInputError(
      'The bundle must describe the group (group.name) whose owner supplied it.',
    )
  const suppliedBy = asRecord(root.suppliedBy)
  if (!suppliedBy || !optString(suppliedBy.id))
    throw new MigrationInputError(
      'The bundle must identify the supplying organizer (suppliedBy.id). Authorship of supplied posts is verified against it; it is never inferred from group admin status.',
    )
  return { root, group, suppliedBy }
}

const KNOWN_SECTIONS = new Set([
  'format',
  'version',
  'exportedAt',
  'suppliedBy',
  'group',
  'spaces',
  'posts',
  'memberContributedPosts',
  'topics',
  'replies',
  'invitationCandidates',
  'suppressions',
  'announcement',
])

const countSourceRecords = (root: Record<string, unknown>): number =>
  1 +
  optArray(root.spaces).length +
  optArray(root.posts).length +
  optArray(root.memberContributedPosts).length +
  optArray(root.topics).length +
  optArray(root.replies).length +
  optArray(root.invitationCandidates).length +
  optArray(root.suppressions).length

/** Upload-time inventory for a bundle artifact (sections + record count, no content served back). */
export function inspectFacebookGroupBundle(sourceText: string): {
  headers: string[]
  rowCount: number
  warnings: string[]
} {
  const { root } = parseFacebookGroupBundle(sourceText)
  const warnings: string[] = []
  for (const key of Object.keys(root))
    if (!KNOWN_SECTIONS.has(key))
      warnings.push(`Bundle section "${key}" is not part of the supplied format and is ignored.`)
  return {
    headers: Object.keys(root).sort(),
    rowCount: countSourceRecords(root),
    warnings,
  }
}

export const FACEBOOK_GROUP_DEFAULT_MAPPINGS: Partial<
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
    { source: 'sortOrder', target: 'sortOrder', transform: 'number' },
  ],
  member: [
    { source: 'id', target: 'externalId', transform: 'copy' },
    { source: 'email', target: 'email', transform: 'email' },
    { source: 'name', target: 'displayName', transform: 'copy' },
    { source: 'optin', target: 'consentState', transform: 'consent' },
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
  spaces: new Set(['id', 'name', 'description']),
  posts: new Set(['id', 'authorId', 'authorName', 'title', 'body', 'createdAt', 'visibility']),
  memberContributedPosts: new Set([
    'id',
    'authorId',
    'authorName',
    'title',
    'body',
    'createdAt',
    'visibility',
    'contributorConsent',
  ]),
  topics: new Set([
    'id',
    'spaceId',
    'title',
    'body',
    'authorId',
    'authorName',
    'createdAt',
    'visibility',
  ]),
  replies: new Set(['id', 'topicId', 'body', 'authorId', 'authorName', 'createdAt']),
  invitationCandidates: new Set(['id', 'name', 'email', 'consent']),
  suppressions: new Set(['email', 'reason', 'occurredAt']),
}

const deriveTitle = (record: Record<string, unknown>): string => {
  const title = optString(record.title)
  if (title) return title
  const firstLine = (optString(record.body) ?? '').split('\n')[0].trim()
  return firstLine ? firstLine.slice(0, 80) : 'Untitled post'
}

export function convertFacebookGroupBundle(sourceText: string): MigrationAdapterConversion {
  const { root, group, suppliedBy } = parseFacebookGroupBundle(sourceText)
  const organizerId = optString(suppliedBy.id)!
  const groupId = optString(group.id) ?? 'group'
  const groupName = optString(group.name)!
  const groupVisibility = parseVisibility(group.visibility)
  const rejected: MigrationRecordIssue[] = []
  const duplicates: MigrationRecordIssue[] = []
  const unresolved: MigrationRecordIssue[] = []
  const warnings: string[] = []
  const accessClassByExternalId: Record<string, AccessClass> = {}
  const rightsByExternalId: Record<string, MigrationEnvelope['rights']> = {}
  const datasets: MigrationAdapterConversion['datasets'] = []
  const push = (kind: (typeof datasets)[number]['kind'], rows: Record<string, unknown>[]) => {
    if (rows.length) datasets.push({ kind, rows })
  }
  for (const key of Object.keys(root))
    if (!KNOWN_SECTIONS.has(key))
      warnings.push(`Bundle section "${key}" is not part of the supplied format and is ignored.`)
  for (const [section, known] of Object.entries(KNOWN_RECORD_FIELDS)) {
    const unknownFields = new Set<string>()
    for (const record of optArray(root[section]))
      for (const field of Object.keys(record)) if (!known.has(field)) unknownFields.add(field)
    for (const field of [...unknownFields].sort())
      warnings.push(
        `Field "${field}" in ${section} is not portable to a Renegade destination and was ignored (historical counts and reactions are never fabricated as local actions).`,
      )
  }

  // --- Structure: group -> forum-section, spaces -> forums (§7 layout).
  const groupDescription = [
    optString(group.description) ?? '',
    optString(group.rules) ? `Group rules:\n${optString(group.rules)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  push('forum-section', [
    { id: groupId, name: groupName, description: groupDescription, sortOrder: 0 },
  ])
  const spaces = optArray(root.spaces)
  const spaceIds = new Set<string>()
  const forumRows: Record<string, unknown>[] = spaces.map((space, index) => {
    const id = optString(space.id) ?? `space-${index + 1}`
    spaceIds.add(id)
    return {
      id,
      name: optString(space.name) ?? `Space ${index + 1}`,
      description: optString(space.description) ?? '',
      section: groupId,
      sortOrder: index,
    }
  })
  const generalForumId = `${groupId}-general`
  if (!forumRows.length)
    forumRows.push({
      id: generalForumId,
      name: 'General discussion',
      description: groupDescription,
      section: groupId,
      sortOrder: 0,
    })
  push('forum', forumRows)

  // --- Content: only the organizer's own posts, plus member posts
  // contributed from their own archives with recorded consent.
  const postRows: Record<string, unknown>[] = []
  const addPost = (record: Record<string, unknown>, contributed: boolean) => {
    const id = optString(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.facebook_post_rejected',
        externalId: null,
        message: 'A supplied post has no stable source ID and cannot be imported idempotently.',
      })
      return
    }
    const authorId = optString(record.authorId)
    if (contributed && record.contributorConsent !== true) {
      rejected.push({
        code: 'migration.facebook_post_rejected',
        externalId: id,
        message: `Member-contributed post ${id} has no recorded contributor consent and was not imported. Group admin status alone never authorizes republishing a member's post.`,
      })
      return
    }
    if (!contributed && authorId !== organizerId) {
      rejected.push({
        code: 'migration.facebook_post_rejected',
        externalId: id,
        message: `Post ${id} is not authored by the supplying organizer and was not imported. Only the organizer's own posts — or member posts contributed with consent — cross this boundary.`,
      })
      return
    }
    postRows.push({
      id,
      title: deriveTitle(record),
      body: optString(record.body) ?? '',
      author: authorId ?? organizerId,
      created: optString(record.createdAt),
    })
    accessClassByExternalId[id] = narrower(parseVisibility(record.visibility), groupVisibility)
    rightsByExternalId[id] = contributed ? 'licensed' : 'owned'
  }
  for (const record of optArray(root.posts)) addPost(record, false)
  for (const record of optArray(root.memberContributedPosts)) addPost(record, true)

  // Generated (not a source record): the welcome/landing post built
  // from the group's own description and rules (§7 guided setup).
  const welcomeId = `welcome-${groupId}`
  postRows.push({
    id: welcomeId,
    title: `Welcome to ${groupName}`,
    body: [
      optString(group.description) ?? '',
      optString(group.rules) ? `Group rules:\n${optString(group.rules)}` : '',
      'This community has a new home here. Your invitation arrives separately — nothing about your Facebook account is needed to join.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    author: organizerId,
    created: optString(root.exportedAt),
  })
  accessClassByExternalId[welcomeId] = groupVisibility
  rightsByExternalId[welcomeId] = 'owned'
  push('post', postRows)

  // --- Topics + replies: organizer's threads; replies ride with
  // their topic (staged in moderation review like every import).
  const topicRows: Record<string, unknown>[] = []
  const importedTopicIds = new Set<string>()
  for (const record of optArray(root.topics)) {
    const id = optString(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.facebook_topic_rejected',
        externalId: null,
        message: 'A supplied topic has no stable source ID and cannot be imported idempotently.',
      })
      continue
    }
    if (optString(record.authorId) !== organizerId) {
      rejected.push({
        code: 'migration.facebook_topic_rejected',
        externalId: id,
        message: `Topic ${id} is not authored by the supplying organizer and was not imported.`,
      })
      continue
    }
    const spaceId = optString(record.spaceId)
    const forumRef =
      spaceId && spaceIds.has(spaceId) ? spaceId : !spaces.length ? generalForumId : null
    if (!forumRef) {
      unresolved.push({
        code: 'migration.facebook_topic_unresolved',
        externalId: id,
        message: `Topic ${id} names space "${spaceId ?? ''}", which the bundle does not supply. It was left unresolved rather than placed in the wrong Space.`,
      })
      continue
    }
    importedTopicIds.add(id)
    topicRows.push({
      id,
      title: optString(record.title) ?? 'Untitled topic',
      body: optString(record.body) ?? '',
      forum: forumRef,
      author: optString(record.authorId),
      visibility: optString(record.visibility),
      created: optString(record.createdAt),
    })
    accessClassByExternalId[id] = narrower(parseVisibility(record.visibility), groupVisibility)
    rightsByExternalId[id] = 'owned'
  }
  push('topic', topicRows)
  const replyRows: Record<string, unknown>[] = []
  for (const record of optArray(root.replies)) {
    const id = optString(record.id)
    const topicId = optString(record.topicId)
    if (!id || !topicId || !importedTopicIds.has(topicId)) {
      unresolved.push({
        code: 'migration.facebook_reply_unresolved',
        externalId: id ?? null,
        message: `Reply ${id ?? '(no ID)'} belongs to topic "${topicId ?? ''}", which was not imported. It was left unresolved rather than orphaned into a fabricated thread.`,
      })
      continue
    }
    replyRows.push({
      id,
      body: optString(record.body) ?? '',
      topic: topicId,
      author: optString(record.authorId),
      created: optString(record.createdAt),
    })
    accessClassByExternalId[id] = accessClassByExternalId[topicId] ?? 'unknown'
  }
  push('reply', replyRows)

  // --- Invitation candidates: contact data the organizer is entitled
  // to use, as candidates only. No email -> no candidate (a name is
  // not an invitation channel). Duplicate addresses: first wins.
  const memberRows: Record<string, unknown>[] = []
  const seenEmails = new Set<string>()
  for (const record of optArray(root.invitationCandidates)) {
    const emailRaw = optString(record.email)
    const name = optString(record.name) ?? ''
    if (!emailRaw) {
      rejected.push({
        code: 'migration.facebook_candidate_rejected',
        externalId: optString(record.id) ?? null,
        message: `Invitation candidate "${name || '(unnamed)'}" has no email address and cannot be invited. Name-only member lists are not imported — there is no general member extraction.`,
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
        code: 'migration.facebook_candidate_duplicate',
        externalId: optString(record.id) ?? null,
        message: `Invitation candidate ${emailRaw} appears more than once; the first occurrence wins.`,
      })
      continue
    }
    seenEmails.add(emailKey)
    memberRows.push({
      id: optString(record.id) ?? `candidate:${emailKey}`,
      email: emailRaw,
      name,
      optin: optString(record.consent),
    })
  }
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

  // --- Manual handoffs (§7): steps with no supported automated path.
  // These are operator to-dos, never provider-verified deliveries.
  const announcement = asRecord(root.announcement)
  const announcementCopy =
    optString(announcement?.text) ??
    `We're moving! ${groupName} has a new home where we own our space and our history. Follow the link to join us there — you'll create an independent login (no Facebook account needed).`
  const manualTasks: MigrationManualTask[] = [
    {
      kind: 'facebook-group-announcement',
      title: 'Post the transition announcement in the Facebook group (manual)',
      detail:
        "There is no supported API for posting into a Facebook group on the organizer's behalf, so this step is a manual handoff: post the copy in the source group yourself. It is recorded as a manual task only — never as a provider-verified delivery.",
      copy: announcementCopy,
    },
    {
      kind: 'facebook-group-description-link',
      title: 'Add the new community link to the Facebook group description (manual)',
      detail:
        'Update the group description on Facebook to point at the new Renegade home (and pin the announcement if the group allows it). Renegade never edits, locks or deletes the source group. Invitation sending itself is a separate approved step (CSI-05H) and is not part of this import.',
    },
  ]

  const authorNames: Record<string, string> = {}
  const noteAuthor = (record: Record<string, unknown>) => {
    const id = optString(record.authorId)
    const name = optString(record.authorName)
    if (id && name) authorNames[id] = name
  }
  for (const section of ['posts', 'memberContributedPosts', 'topics', 'replies'])
    for (const record of optArray(root[section])) noteAuthor(record)
  if (optString(suppliedBy.displayName))
    authorNames[organizerId] = optString(suppliedBy.displayName)!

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
    rightsByExternalId,
    authorNames,
  }
}

export const FACEBOOK_GROUP_OPERATOR_INSTRUCTIONS = [
  "Facebook Groups migration is assisted, not automatic: Facebook provides no supported export of a group's member list or full history.",
  'Supply one JSON bundle in the documented supplied-material format: your group description and rules, the Space layout to recreate, your own posts, any posts members contributed from their own archives with their recorded consent, invitation candidates you are entitled to contact, and any suppressions.',
  'Never include passwords, session cookies, tokens or member data you do not hold legitimately — the import refuses files containing secret material.',
  'Imported members are invitation candidates only. Nothing is sent by this import; invitation sending is a separate approved step.',
  'Announcements inside the Facebook group are manual handoff tasks with ready copy — there is no supported posting API, and a manual post is never recorded as a provider-verified delivery.',
].join(' ')
