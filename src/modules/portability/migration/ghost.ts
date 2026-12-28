import { normalizeEmailAddress } from '../../audience/contracts'
import { IMPORT_ADAPTERS, type ImportAdapter } from '../contracts'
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
 * CSI-05F — Ghost adapter: pre-conversion for a Ghost JSON export
 * (CSI-05 charter §2, Ghost row; filed CSI-05F rulings, Dec 25, 2026).
 *
 * Ghost is a publishing platform, not a forum. Its own admin export
 * (Settings → Labs → Export, or the Admin API content export) is a
 * real native download the site owner legitimately holds, so —
 * unlike the assisted Facebook/Discourse slices — the input here IS
 * the native format:
 *
 *   { db: [ { meta: { exported_on, version },
 *             data: { posts, tags, users, posts_authors, posts_tags,
 *                     members, ... } } ] }
 *
 * Unknown shapes fail safely. The §5 forbidden-field scan runs over
 * the WHOLE file before any record is read: a Ghost export can carry
 * credential/session material (an `api_keys` table, integration
 * secrets in settings) and any of it refuses the file outright,
 * before any dry run — exactly as CSI-05B refuses its bundle.
 *
 * FILED RULINGS THIS ADAPTER IMPLEMENTS (Harbor, Dec 25, 2026):
 *  - Posts AND pages map to Renegade publications/articles (the
 *    `post` record kind, staged as drafts like every import).
 *  - Authors are ATTRIBUTION ONLY: Ghost `users` never become
 *    accounts or contacts; their names land as author attribution
 *    on the posts they wrote, via the engine's author records.
 *  - Tags are DECLARED PRESERVED — no silent drop: the framework
 *    register entry for `ghost-export` lists tags in `preserves`,
 *    every tag attached to an imported post is carried onto that
 *    post and written to the canonical tags taxonomy by the post
 *    writer, and every tag that cannot land (attached to no
 *    imported post) is named unresolved in the dry run.
 *  - MEMBERS — REGISTER EXPANSION (see the record below): Ghost
 *    members become invitation candidates ONLY (contacts, zero
 *    accounts created; invitation sending is CSI-05H, not this
 *    pass), and only explicit opt-in counts as consent evidence:
 *    a member whose export record says `subscribed: true` carries
 *    subscribed-with-evidence; `subscribed: false` is stored as
 *    unsubscribed evidence; anything else is unknown = NOT
 *    subscribed.
 *
 * ── REGISTER EXPANSION RECORD (CSI-05F, Dec 25, 2026) ────────────
 * Before this pass, the framework register entry for `ghost-export`
 * (IMPORT_ADAPTERS in src/modules/portability/contracts.ts)
 * declared `preserves: ['posts', 'tags', 'authors']` — members were
 * NOT declared, so no adapter could lawfully touch them. This pass
 * DELIBERATELY expands that declaration, as an explicit recorded
 * act (here, in the register entry itself, and in the CSI-05F pass
 * file): `preserves` now also declares members as invitation
 * candidates only. The expansion is not a default and not a side
 * effect: the adapter checks the live register at conversion time
 * (`ghostRegisterDeclaresMembers`) and, if the declaration is ever
 * absent, members are left unresolved and untouched — never
 * imported. Only under the expanded declaration does the member
 * conversion below run.
 * ─────────────────────────────────────────────────────────────────
 *
 * VISIBILITY ONLY NARROWS (M08): Ghost visibility maps public →
 * public, members → members, tiers → members, paid → private (there
 * is no paywall destination in this slice; paid content stages at
 * the most restrictive class). Content still lands as a draft and
 * only the separate publish approval takes it live.
 *
 * SOURCE DRAFTS DO NOT CROSS: a Ghost post/page with status 'draft'
 * is rejected and named. Imported content is staged for the
 * engine's separate publish approval, which would take a source
 * draft live — publish it in Ghost and re-export, or move it by
 * hand (see the manual tasks).
 */

export const GHOST_BUNDLE_KIND = 'ghost-export-bundle'

type AccessClass = MigrationEnvelope['accessClass']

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

/**
 * The register-expansion gate: members may be converted only while
 * the framework register's `ghost-export` entry declares them in
 * `preserves`. Pure over the entry so the rule is unit-testable
 * against synthetic entries (declared and undeclared).
 */
export function ghostRegisterDeclaresMembers(
  entry: Pick<ImportAdapter, 'preserves'> | undefined,
): boolean {
  return Boolean(entry?.preserves.some((item) => item.toLowerCase().includes('member')))
}

/** The live register verdict for this adapter (see the expansion record above). */
export const GHOST_MEMBERS_DECLARED = ghostRegisterDeclaresMembers(
  IMPORT_ADAPTERS.find((adapter) => adapter.key === 'ghost-export'),
)

export type GhostExport = {
  root: Record<string, unknown>
  data: Record<string, unknown>
}

/** Parse + structurally validate a native Ghost export. Throws MigrationInputError on any refusal. */
export function parseGhostExport(sourceText: string): GhostExport {
  let parsed: unknown
  try {
    parsed = JSON.parse(sourceText)
  } catch {
    throw new MigrationInputError('The Ghost export is not valid JSON.')
  }
  assertMigrationJsonShape(parsed, 0)
  const root = asRecord(parsed)
  if (!root) throw new MigrationInputError('The Ghost export must be a JSON object.')
  // §5 rejection discipline, applied to the whole file before any
  // record is read: credential/session material anywhere in the
  // export (an api_keys table, a token in settings, a session key on
  // any record) refuses the file outright, before any dry run.
  const forbidden: string[] = []
  scanForbiddenKeys(root, '', forbidden)
  if (forbidden.length)
    throw new MigrationInputError(
      `The export contains secret material at ${forbidden.slice(0, 5).join(', ')}. Passwords, hashes, session cookies, API keys and tokens can never cross an import boundary — remove them and supply the export again.`,
    )
  const db = Array.isArray(root.db) ? root.db : []
  const first = asRecord(db[0])
  const data = first ? asRecord(first.data) : null
  if (!data)
    throw new MigrationInputError(
      'Unsupported export shape: expected a native Ghost export — a JSON object whose "db" array carries a "data" object with posts, tags, users and members tables. Nothing was guessed from the file.',
    )
  if (!Array.isArray(data.posts))
    throw new MigrationInputError(
      'The Ghost export carries no posts table (data.posts). Supply the full Ghost export from the source site.',
    )
  return { root, data }
}

/** Data sections this adapter claims; anything else present is named in a warning, never silently dropped. */
const CLAIMED_SECTIONS = new Set([
  'posts',
  'tags',
  'users',
  'posts_authors',
  'posts_tags',
  'members',
])

const countSourceRecords = (data: Record<string, unknown>): number =>
  optArray(data.posts).length +
  optArray(data.tags).length +
  optArray(data.users).length +
  optArray(data.members).length

/** Upload-time inventory for a bundle artifact (sections + record count, no content served back). */
export function inspectGhostExport(sourceText: string): {
  headers: string[]
  rowCount: number
  warnings: string[]
} {
  const { data } = parseGhostExport(sourceText)
  const warnings: string[] = []
  for (const key of Object.keys(data))
    if (!CLAIMED_SECTIONS.has(key))
      warnings.push(
        `Export section "${key}" (${optArray(data[key]).length} record(s)) is not imported by this adapter and was left behind — nothing in it was read into a destination.`,
      )
  return { headers: Object.keys(data).sort(), rowCount: countSourceRecords(data), warnings }
}

export const GHOST_DEFAULT_MAPPINGS: Partial<
  Record<MigrationRecordKind, readonly MigrationFieldMapping[]>
> = {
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
    { source: 'excerpt', target: 'excerpt', transform: 'copy' },
    { source: 'slug', target: 'slug', transform: 'slug' },
    { source: 'url', target: 'legacyUrl', transform: 'copy' },
    { source: 'author', target: 'authorRef', transform: 'copy' },
    { source: 'tags', target: 'tags', transform: 'list' },
    { source: 'created', target: 'createdAt', transform: 'date' },
  ],
}

const KNOWN_POST_FIELDS = new Set([
  'id',
  'uuid',
  'title',
  'slug',
  'mobiledoc',
  'lexical',
  'html',
  'comment_id',
  'plaintext',
  'feature_image',
  'featured',
  'type',
  'status',
  'visibility',
  'created_at',
  'updated_at',
  'published_at',
  'custom_excerpt',
  'excerpt',
  'meta_title',
  'meta_description',
  'og_image',
  'og_title',
  'og_description',
  'twitter_image',
  'twitter_title',
  'twitter_description',
  'codeinjection_head',
  'codeinjection_foot',
  'canonical_url',
  'primary_author_id',
  'primary_tag_id',
])

const postRef = (rawId: string) => `post:${rawId}`
const tagRef = (rawId: string) => `tag:${rawId}`
const userRef = (rawId: string) => `user:${rawId}`
const memberRef = (rawId: string) => `member:${rawId}`

const ghostAccessClass = (raw: unknown): AccessClass =>
  raw === 'public'
    ? 'public'
    : raw === 'members' || raw === 'tiers'
      ? 'members'
      : raw === 'paid'
        ? 'private'
        : 'unknown'

export function convertGhostExport(sourceText: string): MigrationAdapterConversion {
  const { data } = parseGhostExport(sourceText)
  const rejected: MigrationRecordIssue[] = []
  const duplicates: MigrationRecordIssue[] = []
  const unresolved: MigrationRecordIssue[] = []
  const warnings: string[] = []
  const accessClassByExternalId: Record<string, AccessClass> = {}
  const datasets: MigrationAdapterConversion['datasets'] = []
  const push = (kind: (typeof datasets)[number]['kind'], rows: Record<string, unknown>[]) => {
    if (rows.length) datasets.push({ kind, rows })
  }
  for (const key of Object.keys(data))
    if (!CLAIMED_SECTIONS.has(key))
      warnings.push(
        `Export section "${key}" (${optArray(data[key]).length} record(s)) is not imported by this adapter and was left behind — nothing in it was read into a destination.`,
      )
  const unknownPostFields = new Set<string>()
  for (const record of optArray(data.posts))
    for (const field of Object.keys(record))
      if (!KNOWN_POST_FIELDS.has(field)) unknownPostFields.add(field)
  for (const field of [...unknownPostFields].sort())
    warnings.push(
      `Field "${field}" in posts is not portable to a Renegade destination and was ignored.`,
    )

  // --- Authors (Ghost users): ATTRIBUTION ONLY. Names resolve onto
  // the posts they wrote through posts_authors; no author becomes a
  // contact or an account in this pass.
  const usersById = new Map<string, Record<string, unknown>>()
  for (const user of optArray(data.users)) {
    const id = optId(user.id)
    if (id) usersById.set(id, user)
  }
  const authorNames: Record<string, string> = {}
  for (const [id, user] of usersById) {
    const name = optString(user.name) ?? optString(user.slug)
    if (name) authorNames[userRef(id)] = name
  }

  // --- Join tables: posts_authors (primary author = lowest sort
  // order) and posts_tags (tags in source order).
  const primaryAuthorByPost = new Map<string, string>()
  const extraAuthorsByPost = new Map<string, string[]>()
  for (const join of optArray(data.posts_authors)) {
    const postId = optId(join.post_id)
    const authorId = optId(join.author_id)
    if (!postId || !authorId) continue
    const order = typeof join.sort_order === 'number' ? join.sort_order : 0
    const current = primaryAuthorByPost.get(postId)
    if (order === 0 || !current) primaryAuthorByPost.set(postId, authorId)
    else if (authorId !== current) {
      const extras = extraAuthorsByPost.get(postId) ?? []
      extras.push(authorId)
      extraAuthorsByPost.set(postId, extras)
    }
  }
  const tagsById = new Map<string, Record<string, unknown>>()
  for (const tag of optArray(data.tags)) {
    const id = optId(tag.id)
    if (id) tagsById.set(id, tag)
  }
  const tagIdsByPost = new Map<string, string[]>()
  for (const join of [...optArray(data.posts_tags)].sort((a, b) => {
    const ao = typeof a.sort_order === 'number' ? a.sort_order : 0
    const bo = typeof b.sort_order === 'number' ? b.sort_order : 0
    return ao - bo
  })) {
    const postId = optId(join.post_id)
    const tagId = optId(join.tag_id)
    if (!postId || !tagId) continue
    const list = tagIdsByPost.get(postId) ?? []
    list.push(tagId)
    tagIdsByPost.set(postId, list)
  }

  // --- Posts and pages -> post datasets (articles), staged drafts.
  const postRows: Record<string, unknown>[] = []
  const importedPostIds = new Set<string>()
  const attributedAuthorIds = new Set<string>()
  const preservedTagIds = new Set<string>()
  let featuredImageCount = 0
  for (const record of optArray(data.posts)) {
    const id = optId(record.id)
    if (!id) {
      rejected.push({
        code: 'migration.ghost_post_rejected',
        externalId: null,
        message:
          'An exported Ghost post has no stable source ID and cannot be imported idempotently.',
      })
      continue
    }
    const ref = postRef(id)
    const type = optString(record.type) ?? 'post'
    if (type !== 'post' && type !== 'page') {
      rejected.push({
        code: 'migration.ghost_post_rejected',
        externalId: ref,
        message: `Ghost record ${ref} has type "${type}", which has no publication destination in this slice, and was not imported.`,
      })
      continue
    }
    const status = optString(record.status) ?? 'published'
    if (status !== 'published') {
      rejected.push({
        code: 'migration.ghost_post_rejected',
        externalId: ref,
        message: `Ghost ${type} ${ref} has status "${status}" at the source and was not imported: imported content is staged for a separate publish approval, which would take a source draft live. Publish it in Ghost and re-export, or move it by hand.`,
      })
      continue
    }
    const slug = optString(record.slug)
    const primaryAuthor = primaryAuthorByPost.get(id) ?? optId(record.primary_author_id)
    const tagNames: string[] = []
    for (const tagId of tagIdsByPost.get(id) ?? []) {
      const tag = tagsById.get(tagId)
      const name = tag ? (optString(tag.name) ?? optString(tag.slug)) : undefined
      if (name) {
        tagNames.push(name)
        preservedTagIds.add(tagId)
      } else
        warnings.push(
          `Post ${ref} references tag ${tagRef(tagId)}, which the export does not supply; that tag was not invented.`,
        )
    }
    if (optString(record.feature_image)) featuredImageCount++
    if (!optString(record.html) && (optString(record.mobiledoc) || optString(record.lexical)))
      warnings.push(
        `Post ${ref} carries no HTML body in the export; its plaintext was imported and its rich formatting was not reconstructed.`,
      )
    if (primaryAuthor && !usersById.has(primaryAuthor))
      warnings.push(
        `Post ${ref} names author ${userRef(primaryAuthor)}, who is not in the export's users table; attribution falls back to the source reference and no author record is invented.`,
      )
    const extras = (extraAuthorsByPost.get(id) ?? []).filter((extra) => usersById.has(extra))
    if (extras.length)
      warnings.push(
        `Post ${ref} has ${extras.length} additional author(s) (${extras.map((extra) => authorNames[userRef(extra)] ?? userRef(extra)).join(', ')}). The engine carries one primary author per article; the additional authors are named here, not silently dropped — credit them in the article by hand if they should appear.`,
      )
    if (primaryAuthor && usersById.has(primaryAuthor)) attributedAuthorIds.add(primaryAuthor)
    importedPostIds.add(id)
    postRows.push({
      id: ref,
      title: optString(record.title) ?? 'Untitled',
      body: optString(record.html) ?? optString(record.plaintext) ?? '',
      excerpt:
        optString(record.custom_excerpt) ??
        optString(record.excerpt) ??
        optString(record.meta_description),
      slug,
      // Renegade canonical paths carry no trailing slash; the
      // source path is preserved modulo that normalization.
      url: slug ? `/${slug}` : undefined,
      author: primaryAuthor ? userRef(primaryAuthor) : undefined,
      tags: tagNames,
      created: optString(record.published_at) ?? optString(record.created_at),
    })
    accessClassByExternalId[ref] = ghostAccessClass(record.visibility)
  }
  push('post', postRows)

  // --- Tag accounting (declared preserved — nothing silent): a tag
  // is preserved when it lands on at least one imported post; every
  // other tag is named unresolved with its reason.
  for (const [id, tag] of tagsById) {
    if (preservedTagIds.has(id)) continue
    const attachedTo = [...tagIdsByPost.entries()]
      .filter(([, ids]) => ids.includes(id))
      .map(([postId]) => postId)
    unresolved.push({
      code: 'migration.ghost_tag_unresolved',
      externalId: tagRef(id),
      message: attachedTo.length
        ? `Tag "${optString(tag.name) ?? id}" is attached only to post(s) that were not imported (${attachedTo.map(postRef).join(', ')}), so it has nowhere to land and was not imported. It is preserved in this report, not silently dropped.`
        : `Tag "${optString(tag.name) ?? id}" is not attached to any post in the export, so it has nowhere to land and was not imported. It is preserved in this report, not silently dropped.`,
    })
  }
  if (preservedTagIds.size)
    warnings.push(
      `${preservedTagIds.size} tag(s) are preserved on their imported posts and land in the Renegade tags taxonomy.`,
    )

  // --- Author accounting: an author whose attribution landed on an
  // imported post is accounted as attribution (never an account);
  // an author with no imported post is named unresolved.
  for (const id of usersById.keys()) {
    if (attributedAuthorIds.has(id)) continue
    unresolved.push({
      code: 'migration.ghost_author_unresolved',
      externalId: userRef(id),
      message: `Ghost author "${authorNames[userRef(id)] ?? id}" has no imported post in this export, so their attribution has nowhere to land. Authors are attribution only — no account or contact was created for them.`,
    })
  }
  if (attributedAuthorIds.size)
    warnings.push(
      `${attributedAuthorIds.size} author(s) are carried as attribution on their imported posts. Authors are never accounts or contacts in this pass.`,
    )

  // --- Members -> member datasets, ONLY under the register
  // expansion recorded above. Invitation candidates only: contacts
  // with zero accounts created; sending is CSI-05H. Consent is
  // evidence only, and only an explicit opt-in counts: Ghost's
  // `subscribed: true` is the member's own opt-in to the source
  // publication's email; false is unsubscribed evidence; anything
  // else is unknown = NOT subscribed.
  const memberRows: Record<string, unknown>[] = []
  const members = optArray(data.members)
  if (members.length && !GHOST_MEMBERS_DECLARED) {
    for (const record of members) {
      const id = optId(record.id)
      unresolved.push({
        code: 'migration.ghost_member_unresolved',
        externalId: id ? memberRef(id) : null,
        message:
          'The framework register does not declare members for the Ghost adapter, so this member record was not touched. Members cross only under the explicit register expansion recorded in CSI-05F.',
      })
    }
  } else {
    const seenEmails = new Set<string>()
    for (const record of members) {
      const id = optId(record.id)
      const emailRaw = optString(record.email)
      if (!id || !emailRaw) {
        rejected.push({
          code: 'migration.ghost_member_rejected',
          externalId: id ? memberRef(id) : null,
          message: `Ghost member ${id ?? '(no ID)'} has no email address in the export and cannot become an invitation candidate. It was not imported — a name alone is not an invitation channel.`,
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
          code: 'migration.ghost_member_duplicate',
          externalId: memberRef(id),
          message: `Ghost member ${memberRef(id)} shares email ${emailRaw} with an earlier member in the export; the first occurrence wins and people are never merged on email alone.`,
        })
        continue
      }
      seenEmails.add(emailKey)
      memberRows.push({
        id: memberRef(id),
        email: emailRaw,
        name: optString(record.name) ?? emailRaw,
        optin:
          record.subscribed === true
            ? 'subscribed'
            : record.subscribed === false
              ? 'unsubscribed'
              : undefined,
        created: optString(record.created_at),
      })
    }
  }
  push('member', memberRows)

  // --- Manual handoffs (§7): steps with no supported automated
  // path. Operator to-dos only, never provider-verified deliveries.
  const manualTasks: MigrationManualTask[] = [
    {
      kind: 'ghost-announcement',
      title: 'Announce the move on the source Ghost site (manual)',
      detail:
        'This import never writes to the source Ghost site, so announcing the move there is a manual handoff: publish the copy as a post (or email it to members from Ghost) yourself. It is recorded as a manual task only — never as a provider-verified delivery. Invitation sending itself is a separate approved step (CSI-05H) and is not part of this import.',
      copy: 'This publication is moving to our own home on the web. Every post, page and tag is coming with us. If you are a member, watch for an invitation to claim your place — you will create an independent login, no Ghost account needed.',
    },
    {
      kind: 'ghost-media-transfer',
      title: 'Move images and files into the Renegade media library (manual)',
      detail: `The export carries image references (URLs), not files, and the import never fetches remote media (no SSRF surface). ${featuredImageCount} imported post(s) reference a feature image. Download the images from your Ghost content directory or admin and add them to the Renegade media library, then attach them locally.`,
    },
    {
      kind: 'ghost-theme-settings',
      title: 'Recreate theme, settings and paid-tier configuration by hand (manual)',
      detail:
        'Ghost theme code, site settings, custom integrations and paid-tier pricing have no automated destination in this slice and were not imported (theme code requires conversion review; paid tiers are a financial configuration an import never finalizes). Recreate them in Renegade by hand. URL redirects and cutover are CSI-05G, not this pass.',
    },
  ]

  return {
    datasets,
    rejected,
    duplicates,
    unresolved,
    manualTasks,
    warnings,
    sourceRecords: countSourceRecords(data),
    generated: 0,
    accessClassByExternalId,
    authorNames,
  }
}

export const GHOST_OPERATOR_INSTRUCTIONS = [
  'Ghost migration starts from the export you control: in Ghost Admin use Settings → Labs → Export (or the Admin API) to download the JSON export of your own site and upload that file here. It is your data, from your site — no Ghost credentials are ever asked for, and a file containing credential or session material (API keys, tokens) is refused outright.',
  'Posts and pages arrive as articles, staged as drafts; Ghost drafts do not cross (publish them in Ghost first, or move them by hand). Tags are preserved on their posts. Authors are attribution only — they never become accounts.',
  "Members arrive only because the Ghost adapter's register declaration was deliberately expanded in CSI-05F to include them: they become invitation candidates (contacts) only — no accounts are created and nothing is sent; invitation sending is a separate approved step. Only a member whose export record shows an explicit opt-in (subscribed) carries subscribed consent evidence; everyone else arrives NOT subscribed.",
  'Images are references in the export, not files: media moves through the manual media task on the plan, never by remote fetching. Theme code, settings and paid-tier configuration are manual recreation tasks, named on the plan.',
].join(' ')
