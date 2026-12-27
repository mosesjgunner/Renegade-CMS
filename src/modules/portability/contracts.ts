import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/** Versioned, lawful-export-only M15 portability interchange boundary. */
export const PORTABILITY_FORMAT_VERSION = 1
export const IMPORT_FRAMEWORK_VERSION = 1

export type ImportAdapterKey =
  | 'markdown'
  | 'rss'
  | 'json-csv'
  | 'facebook-groups'
  | 'wordpress-export'
  | 'wordpress-api'
  | 'joomla-api'
  | 'drupal-api'
  | 'webflow-api'
  | 'wix-api'
  | 'framer-api'
  | 'squarespace-export'
  | 'ghost-export'
  | 'medium-export'
  | 'substack-export'
  | 'podcast-rss'
  | 'youtube-export'
  | 'event-timeline-map'
  | 'legacy-cms-map'
  | 'phpbb-export'
  | 'bbpress-export'
  | 'discourse-export'
export type ImportAdapter = {
  key: ImportAdapterKey
  version: number
  acceptedInputs: readonly string[]
  access: 'local-export' | 'authorized-api' | 'feed'
  status: 'implemented-contract' | 'contract-only' | 'requires-source-fixture'
  preserves: readonly string[]
  limitations: readonly string[]
}
/**
 * Adapter registry. Status is honest about executability:
 * 'implemented-contract' only where a real executable import path
 * exists today (the Renegade portable format, WordPress WXR via the
 * legacy pipeline, podcast RSS in the podcast modules, and the
 * CSI-05 migration module's registered adapters — generic CSV/JSON,
 * the assisted Facebook Groups supplied-export adapter, and the
 * Ghost native-export adapter);
 * 'contract-only' entries declare a mapping boundary only — there is
 * no parser or executable import behind them.
 */
export const IMPORT_ADAPTERS: readonly ImportAdapter[] = [
  {
    key: 'markdown',
    version: 1,
    acceptedInputs: ['.md', '.markdown'],
    access: 'local-export',
    status: 'contract-only',
    preserves: ['content', 'frontmatter', 'slug'],
    limitations: ['unsupported Markdown extensions are reported'],
  },
  {
    key: 'rss',
    version: 1,
    acceptedInputs: ['RSS 2.0', 'Atom'],
    access: 'feed',
    status: 'contract-only',
    preserves: ['entries', 'dates', 'enclosures'],
    limitations: ['feed-only fields are reported'],
  },
  {
    key: 'json-csv',
    version: 1,
    acceptedInputs: ['.json', '.csv'],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: ['mapped records', 'source rows'],
    limitations: ['mapping and identity review are required'],
  },
  {
    key: 'facebook-groups',
    version: 1,
    acceptedInputs: ['organizer-supplied JSON bundle (renegade-facebook-group-supplied-export v1)'],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: [
      'group description and rules',
      'Space layout',
      "organizer's own posts",
      'member-contributed posts with recorded consent',
      'invitation candidates',
      'suppressions',
    ],
    limitations: [
      'assisted workflow only: no member extraction, no scraping, no session cookies, no private APIs',
      'only material the organizer legitimately supplies is accepted',
      'invitation candidates are staged, never sent (sending is a separate approved step)',
      'announcements inside Facebook are manual handoff tasks, never provider-verified deliveries',
    ],
  },
  {
    key: 'wordpress-export',
    version: 1,
    acceptedInputs: ['WXR XML'],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: ['posts', 'pages', 'authors', 'taxonomy', 'comments', 'attachments'],
    limitations: ['plugin/shortcode behavior is not imported'],
  },
  {
    key: 'wordpress-api',
    version: 1,
    acceptedInputs: [
      'renegade-wordpress-rest-snapshot-v1 JSON',
      'authorized WP REST API (live unverified)',
    ],
    access: 'authorized-api',
    status: 'requires-source-fixture',
    preserves: ['public API records'],
    limitations: [
      'local snapshot staged through legacy migration; live capture is not verified',
      'requires source authorization; no access-control bypass',
    ],
  },
  {
    key: 'joomla-api',
    version: 1,
    acceptedInputs: ['renegade-joomla-rest-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['public articles', 'categories', 'tags', 'authorized local media'],
    limitations: [
      'local snapshot only; live source authorization and capture unverified',
      'no template, plugin or menu execution',
    ],
  },
  {
    key: 'drupal-api',
    version: 1,
    acceptedInputs: ['renegade-drupal-jsonapi-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['public articles and basic pages', 'tags', 'authorized local images'],
    limitations: [
      'local Drupal 11 snapshot only; live capture unverified',
      'custom bundles are reported, not imported',
    ],
  },
  {
    key: 'webflow-api',
    version: 1,
    acceptedInputs: ['renegade-webflow-data-v2-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['mapped public CMS content and tag references', 'authorized local images'],
    limitations: [
      'primary locale only; live capture unverified',
      'no layout, commerce or membership import',
    ],
  },
  {
    key: 'wix-api',
    version: 1,
    acceptedInputs: ['renegade-wix-data-v2-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: [
      'mapped public native CMS articles and pages',
      'reviewed tag references and local images',
    ],
    limitations: [
      'local snapshot only; live capture unverified',
      'no Wix apps, layouts, members or commerce',
    ],
  },
  {
    key: 'framer-api',
    version: 1,
    acceptedInputs: ['renegade-framer-cms-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: [
      'reviewed user-managed public CMS content',
      'public tag references and local images',
    ],
    limitations: [
      'local capture only; live authorization unverified',
      'no plugin-managed content, layouts, commerce or membership',
    ],
  },
  {
    key: 'squarespace-export',
    version: 1,
    acceptedInputs: ['renegade-squarespace-wxr-snapshot-v1 JSON'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['reviewed public WXR posts and pages', 'referenced terms and local images'],
    limitations: [
      'one blog in native export; live source unverified',
      'no authors, comments, layouts, commerce or members',
    ],
  },
  {
    key: 'ghost-export',
    version: 1,
    acceptedInputs: ['Ghost JSON export'],
    access: 'local-export',
    status: 'implemented-contract',
    // CSI-05F REGISTER EXPANSION (explicit, recorded act — Dec 25,
    // 2026): this entry previously declared only posts, tags and
    // authors. CSI-05F deliberately expands the declaration to
    // include members BEFORE any member is imported, so members
    // may cross — as invitation candidates only, under the consent
    // discipline in the limitations below. The expansion is
    // recorded here, in the adapter module (ghost.ts) and in the
    // CSI-05F pass file; it is not a default and not a side effect,
    // and the adapter refuses to touch members if this declaration
    // is ever absent.
    preserves: [
      'posts',
      'pages as articles',
      'tags (declared preserved — carried onto their posts, never silently dropped)',
      'authors (attribution only — never accounts)',
      'members (invitation candidates only, under the CSI-05F register expansion)',
    ],
    limitations: [
      'theme code requires conversion review (manual recreation, named on the plan)',
      'only the owner-supplied native Ghost export is accepted; no Ghost credentials, Admin API keys or session material are ever used, and credential material anywhere in the file refuses it before any dry run',
      'members become contacts flagged as invitation candidates only — zero accounts are created, and invitation sending is a separate approved step (CSI-05H)',
      'only explicit opt-in counts as consent evidence (a member record showing subscribed); unknown consent is never subscribed by default',
      'Ghost drafts do not cross: imported content is staged for a separate publish approval, which would take a source draft live',
      'images are references only — media moves through a manual task, never by remote fetching',
    ],
  },
  {
    key: 'medium-export',
    version: 1,
    acceptedInputs: ['authorized Medium export'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['exported stories'],
    limitations: ['only user-supplied lawful exports'],
  },
  {
    key: 'substack-export',
    version: 1,
    acceptedInputs: ['authorized Substack export'],
    access: 'local-export',
    status: 'requires-source-fixture',
    preserves: ['exported posts and subscribers'],
    limitations: ['consent review is mandatory'],
  },
  {
    key: 'podcast-rss',
    version: 1,
    acceptedInputs: ['podcast RSS'],
    access: 'feed',
    status: 'implemented-contract',
    preserves: ['episodes', 'dates', 'enclosures'],
    limitations: ['remote media requires transfer verification'],
  },
  {
    key: 'youtube-export',
    version: 1,
    acceptedInputs: ['existing authorized YouTube adapter output'],
    access: 'authorized-api',
    status: 'requires-source-fixture',
    preserves: ['videos', 'captions when exported'],
    limitations: ['uses the existing media adapter boundary'],
  },
  {
    key: 'event-timeline-map',
    version: 1,
    acceptedInputs: ['.csv', '.json'],
    access: 'local-export',
    status: 'contract-only',
    preserves: ['events', 'date ranges', 'memberships', 'manual order'],
    limitations: ['unmapped source fields are reported'],
  },
  {
    key: 'legacy-cms-map',
    version: 1,
    acceptedInputs: ['documented database/export map'],
    access: 'local-export',
    status: 'contract-only',
    preserves: ['declared mapped fields'],
    limitations: ['requires an explicit source mapping document'],
  },
  {
    key: 'phpbb-export',
    version: 1,
    acceptedInputs: [
      "owner-supplied structured JSON export (renegade-phpbb-supplied-export v1), assembled from the board owner's own backup-derived data",
    ],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: [
      'categories as forum sections and forums (subforums keep their parent link)',
      'topics with their first posts',
      'replies with threading where the export records it',
      'user references as invitation candidates',
      'suppressions',
    ],
    limitations: [
      'a phpBB backup (a database dump) is never accepted — charter §6 forbids imported SQL dumps and the intake gate refuses archives',
      'credential or session material anywhere in the file (password hashes, session keys, tokens) refuses the file before any dry run',
      'only an explicit recorded opt-in counts as consent: everyone else arrives NOT subscribed, as an invitation candidate only',
      'deleted topics and posts are named in the dry run and left behind; unapproved content is staged private; members-only forums stay members-only',
      'post text is carried as its BBCode source into staged drafts for operator review',
      'attachments are references only — media moves through a manual task, never by remote fetching',
      'announcements on the source board are manual handoff tasks, never provider-verified deliveries',
    ],
  },
  {
    key: 'bbpress-export',
    version: 1,
    acceptedInputs: [
      'owner-supplied structured JSON export (renegade-bbpress-supplied-export v1), assembled from WP-CLI or an equivalent admin export of the bbPress forum, topic, reply and user tables',
    ],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: [
      'forums as forums (nested forums keep their parent link)',
      'topics with their own content as the opening body',
      'replies flat under their topics',
      'user references as invitation candidates',
      'suppressions',
    ],
    limitations: [
      'bbPress forum data only — this is NOT a WordPress migration: pages, posts, comments, themes, plugins and site settings do not move here',
      'a WordPress WXR file (XML) or a database dump is never accepted — the intake gate refuses XML and charter §6 forbids imported SQL dumps',
      'spam, trashed, pending and draft records are named in the dry run and left behind; bbPress/WordPress plugin fields are reported, never fabricated as local actions',
      'a bbPress export carries no marketing consent: every imported user without explicit opt-in evidence on their own record arrives NOT subscribed, as an invitation candidate only',
      'credential material anywhere in the file (password hashes, tokens, cookies, sessions) refuses the file before any dry run',
      'attachments are not transferred — media moves through a manual task, never by remote fetching',
      'announcements inside the source forums are manual handoff tasks, never provider-verified deliveries',
    ],
  },
  {
    key: 'discourse-export',
    version: 1,
    acceptedInputs: [
      'owner-supplied structured JSON export (renegade-discourse-supplied-export v1), assembled from Discourse admin tooling (Data Explorer or equivalent)',
    ],
    access: 'local-export',
    status: 'implemented-contract',
    preserves: [
      'categories as forums (subcategories keep their parent link)',
      'topics with their opening posts',
      'replies with threading',
      'user references as invitation candidates',
      'suppressions',
    ],
    limitations: [
      'the native Discourse admin backup (a tar.gz database dump) is never accepted — charter §6 forbids imported SQL dumps and the intake gate refuses archives',
      'private messages are excluded as private communications; whispers, small actions, moderator actions and deleted records are named in the dry run and left behind',
      'a Discourse export carries no marketing consent: every imported user arrives NOT subscribed, as an invitation candidate only',
      'credential material anywhere in the file (password hashes, tokens, sessions) refuses the file before any dry run',
      'attachments are references only — media moves through a manual task, never by remote fetching',
      'announcements inside the source Discourse are manual handoff tasks, never provider-verified deliveries',
    ],
  },
]
/** The generic adapter's framework key — named once here so callers never hard-code it. */
export const GENERIC_IMPORT_ADAPTER_KEY: ImportAdapterKey = 'json-csv'

export type SourceRecord = {
  sourceId: string
  kind: string
  payload: Record<string, unknown>
  checksum?: string
}
export type ImportDiscovery = {
  adapter: ImportAdapterKey
  sourceChecksum: string
  records: readonly SourceRecord[]
  mediaReferences: readonly string[]
  warnings: readonly string[]
}
export type FieldMapping = {
  source: string
  target: string
  transform: 'copy' | 'date' | 'slug' | 'identity' | 'markdown'
  required?: boolean
}
export type MappingPreview = {
  adapter: ImportAdapterKey
  mappings: readonly FieldMapping[]
  sample: readonly Record<string, unknown>[]
  unmappedSourceFields: readonly string[]
  identityReviewRequired: boolean
  consentReviewRequired: boolean
  financialReviewRequired: boolean
}
export type ImportWarning = { code: string; sourceId: string | null; message: string }
export type ImportError = ImportWarning & { severity: 'error' }
export type RedirectOutput = {
  fromPath: string
  toPath: string
  status: 301 | 302
  sourceId: string
}
export type ImportCheckpoint = {
  runId: string
  completedSourceIds: readonly string[]
  sourceChecksum: string
  frameworkVersion: number
}
export type ImportPlan = {
  runId: string
  adapter: ImportAdapterKey
  discovery: ImportDiscovery
  mapping: MappingPreview
  dryRun: boolean
  allowMarketingEnrollment: false
  allowFinancialFinalization: false
  rollbackBoundary: 'created-by-run-only'
}
export type ImportResult = {
  completed: number
  total: number
  resumed: boolean
  state: 'dry-run' | 'completed' | 'failed'
  checkpoint: ImportCheckpoint
  deterministicIds: Record<string, string>
  warnings: ImportWarning[]
  errors: ImportError[]
  redirects: RedirectOutput[]
  unsupportedFields: readonly string[]
}
const canonical = (value: unknown): string =>
  value === null || typeof value !== 'object'
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(canonical).join(',')}]`
      : `{${Object.keys(value as Record<string, unknown>)
          .sort()
          .map(
            (key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
          )
          .join(',')}}`
export const checksum = (value: unknown) =>
  `sha256:${createHash('sha256').update(canonical(value)).digest('hex')}`
export const deterministicImportId = (adapter: ImportAdapterKey, sourceId: string) =>
  `imp_${createHash('sha256').update(`${IMPORT_FRAMEWORK_VERSION}:${adapter}:${sourceId}`).digest('hex').slice(0, 32)}`
export function discoverImport(
  adapter: ImportAdapterKey,
  records: readonly SourceRecord[],
  mediaReferences: readonly string[] = [],
): ImportDiscovery {
  if (!IMPORT_ADAPTERS.some((candidate) => candidate.key === adapter))
    throw new Error('Unknown import adapter.')
  if (records.some((record) => !record.sourceId || !record.kind))
    throw new Error('Each imported record needs a stable source ID and kind.')
  return { adapter, sourceChecksum: checksum(records), records, mediaReferences, warnings: [] }
}
export function previewMapping(
  input: Omit<MappingPreview, 'sample' | 'unmappedSourceFields'> & {
    records: readonly SourceRecord[]
  },
): MappingPreview {
  const fields = new Set(input.records.flatMap((record) => Object.keys(record.payload)))
  const mapped = new Set(input.mappings.map((mapping) => mapping.source))
  return {
    ...input,
    sample: input.records.slice(0, 5).map((record) => record.payload),
    unmappedSourceFields: [...fields].filter((field) => !mapped.has(field)).sort(),
  }
}
export function validateImportPlan(plan: ImportPlan): ImportError[] {
  const errors: ImportError[] = []
  if (plan.allowMarketingEnrollment !== false)
    errors.push({
      severity: 'error',
      code: 'import.marketing_enrollment_forbidden',
      sourceId: null,
      message: 'Imports never silently enroll a person in marketing.',
    })
  if (plan.allowFinancialFinalization !== false)
    errors.push({
      severity: 'error',
      code: 'import.financial_finalization_forbidden',
      sourceId: null,
      message: 'Imports never silently finalize financial records or processor mandates.',
    })
  if (
    !plan.dryRun &&
    (plan.mapping.consentReviewRequired ||
      plan.mapping.financialReviewRequired ||
      plan.mapping.identityReviewRequired)
  )
    errors.push({
      severity: 'error',
      code: 'import.review_required',
      sourceId: null,
      message:
        'Identity, consent, and financial mappings require an explicit reviewed run after dry run.',
    })
  return errors
}
export function executeImport(plan: ImportPlan, prior?: ImportCheckpoint): ImportResult {
  const errors = validateImportPlan(plan)
  const resumed =
    prior?.sourceChecksum === plan.discovery.sourceChecksum &&
    prior.frameworkVersion === IMPORT_FRAMEWORK_VERSION
  const done = new Set(resumed ? prior.completedSourceIds : [])
  const deterministicIds: Record<string, string> = {}
  const redirects: RedirectOutput[] = []
  for (const record of plan.discovery.records) {
    deterministicIds[record.sourceId] = deterministicImportId(plan.adapter, record.sourceId)
    if (!plan.dryRun) done.add(record.sourceId)
    const { legacyUrl, canonicalPath } = record.payload
    if (
      typeof legacyUrl === 'string' &&
      typeof canonicalPath === 'string' &&
      legacyUrl !== canonicalPath
    )
      redirects.push({
        fromPath: legacyUrl,
        toPath: canonicalPath,
        status: 301,
        sourceId: record.sourceId,
      })
  }
  const warnings = plan.mapping.unmappedSourceFields.map((field) => ({
    code: 'import.unsupported_field',
    sourceId: null,
    message: `Unmapped source field: ${field}`,
  }))
  return {
    completed: plan.dryRun ? 0 : done.size,
    total: plan.discovery.records.length,
    resumed,
    state: errors.length ? 'failed' : plan.dryRun ? 'dry-run' : 'completed',
    checkpoint: {
      runId: plan.runId,
      completedSourceIds: [...done].sort(),
      sourceChecksum: plan.discovery.sourceChecksum,
      frameworkVersion: IMPORT_FRAMEWORK_VERSION,
    },
    deterministicIds,
    warnings,
    errors,
    redirects,
    unsupportedFields: plan.mapping.unmappedSourceFields,
  }
}
export type MediaManifestEntry = {
  id: string
  originalChecksum: string
  derivativeChecksums: readonly string[]
  encryptedBlobChecksum: string | null
  /** Base64 object bytes. Present only for executable site exports. */
  objectData?: string
  mimeType?: string
}
export type PortableRecord = { collection: string; id: string; data: Record<string, unknown> }
/**
 * CE05-01 (owner ruling, Dec 12, 2026): personal data travels BY
 * DEFAULT — form submissions and contacts are part of the portable
 * site unless the owner explicitly unchecks them at export. Form
 * definitions and their schemas always travel (a site's forms are
 * its own structure, not personal data). The counts are stated in
 * the manifest itself, so the export report, the archive and the
 * import report all say exactly what crossed — and what was left
 * behind by choice — instead of implying completeness.
 */
export type PortablePersonalDataReport = {
  included: boolean
  exported: Readonly<{
    'form-definitions': number
    'form-schemas': number
    'form-submissions': number
    contacts: number
  }>
  excludedByChoice: Readonly<{
    'form-submissions': number
    contacts: number
  }>
}
export type PortableManifest = {
  format: 'renegade-portable-export'
  version: number
  createdAt: string
  records: readonly PortableRecord[]
  media: readonly MediaManifestEntry[]
  checksums: Record<string, string>
  exclusions: readonly string[]
  transferNotes: readonly string[]
  /** CE05-01: present on archives produced by the site exporter. */
  personalData?: PortablePersonalDataReport
}
/**
 * Secret-material key guard. Keys are normalized before matching —
 * camelCase boundaries are split (`clientSecret` -> client/secret,
 * `apiKey` -> api/key) and separators are unified — so the same names
 * are caught in snake_case, camelCase and PascalCase alike, including
 * the bare key `credentials`. Legitimate content fields survive:
 * plural design-token names (`brandTokens`, `maxInputTokens`) are not
 * the segment `token`, and a token *reference* (`tokenHash`,
 * `tokenPrefix`) names a digest/prefix, not usable material.
 */
const forbiddenPortableSegments = new Set([
  'secret',
  'secrets',
  'password',
  'passwords',
  'passwd',
  'credential',
  'credentials',
  'oauth',
])
const portableKeySegments = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
const isForbiddenPortableKey = (key: string): boolean => {
  const segments = portableKeySegments(key),
    joined = segments.join('_')
  if (/(^|_)(private_key|recovery_key|seed_phrase|card_number)(_|$)/.test(joined)) return true
  if (segments.some((segment) => forbiddenPortableSegments.has(segment))) return true
  // API-key spellings: `apiKey`, `apikey`, `api_key`.
  if (segments.includes('apikey') || (segments.includes('api') && segments.includes('key')))
    return true
  const tokenIndex = segments.indexOf('token')
  if (tokenIndex >= 0) {
    const next = segments[tokenIndex + 1]
    if (next !== 'hash' && next !== 'prefix') return true
  }
  return false
}
const containsForbiddenPortableMaterial = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(containsForbiddenPortableMaterial)
  if (!value || typeof value !== 'object') return false
  return Object.entries(value as Record<string, unknown>).some(
    ([key, nested]) => isForbiddenPortableKey(key) || containsForbiddenPortableMaterial(nested),
  )
}
export function createPortableManifest(
  input: Omit<
    PortableManifest,
    'format' | 'version' | 'checksums' | 'exclusions' | 'transferNotes'
  >,
): PortableManifest {
  for (const record of input.records)
    if (containsForbiddenPortableMaterial(record.data))
      throw new Error(
        `Portable export refuses secret material in ${record.collection}/${record.id}.`,
      )
  const checksums = Object.fromEntries(
    input.records.map((record) => [`${record.collection}/${record.id}`, checksum(record.data)]),
  )
  for (const media of input.media) checksums[`media/${media.id}`] = checksum(media)
  return {
    ...input,
    format: 'renegade-portable-export',
    version: PORTABILITY_FORMAT_VERSION,
    checksums,
    exclusions: [
      'OAuth tokens',
      'passkey private material',
      'message private/recovery keys unless separately member-encrypted',
      'wallet private keys',
      'raw payment credentials',
      'provider secrets',
    ],
    transferNotes: [
      'Processor billing mandates and external fulfillment accounts may not transfer automatically.',
      'Optional Neo4j/graph projections are rebuildable and are not canonical.',
      'Canonical Events and Timelines transfer.',
    ],
  }
}
/**
 * Verify decoded portable media bytes against the checksum recorded
 * for them (the manifest entry's `originalChecksum`, falling back to
 * the media record's own `checksum`). Checksums may carry the
 * `sha256:` prefix or be bare hex. Throws on mismatch — or when no
 * usable checksum was recorded — so a corrupt or swapped payload can
 * never be stored silently. Returns the computed `sha256:` digest.
 */
export function verifyPortableMediaBytes(
  entry: Pick<MediaManifestEntry, 'id' | 'originalChecksum'>,
  bytes: Uint8Array,
  recordChecksum?: unknown,
): string {
  const computed = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  const normalize = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const hex = value
      .trim()
      .toLowerCase()
      .replace(/^sha256:/, '')
    return /^[a-f0-9]{64}$/.test(hex) ? hex : null
  }
  const expected = [normalize(entry.originalChecksum), normalize(recordChecksum)].filter(
    (candidate): candidate is string => candidate !== null,
  )
  if (!expected.length)
    throw new Error(`Media payload for media-assets/${entry.id} has no checksum to verify against.`)
  if (!expected.includes(computed.slice('sha256:'.length)))
    throw new Error(
      `Media payload checksum mismatch for media-assets/${entry.id}: expected ${expected
        .map((hex) => `sha256:${hex}`)
        .join(' or ')}, computed ${computed}.`,
    )
  return computed
}
export function validatePortableManifest(manifest: PortableManifest): void {
  if (
    manifest.format !== 'renegade-portable-export' ||
    manifest.version !== PORTABILITY_FORMAT_VERSION
  )
    throw new Error('Unsupported portable manifest version.')
  for (const record of manifest.records)
    if (manifest.checksums[`${record.collection}/${record.id}`] !== checksum(record.data))
      throw new Error(`Checksum mismatch for ${record.collection}/${record.id}.`)
  for (const media of manifest.media)
    if (manifest.checksums[`media/${media.id}`] !== checksum(media))
      throw new Error(`Checksum mismatch for media/${media.id}.`)
}

/** AES-256-GCM portable archive envelope; encryption keys are supplied out of band. */
export type PortableArchive = Readonly<{
  format: 'renegade-portable-archive'
  version: number
  cipher: 'aes-256-gcm'
  salt: string
  iv: string
  ciphertext: string
  tag: string
  checksum: string
}>
export function createPortableArchive(
  manifest: PortableManifest,
  encryptionKey: Uint8Array,
): PortableArchive {
  validatePortableManifest(manifest)
  if (encryptionKey.byteLength !== 32)
    throw new Error('Portable archive encryption key must be exactly 32 bytes.')
  const salt = randomBytes(16),
    iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(manifest), 'utf8'),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  return {
    format: 'renegade-portable-archive',
    version: PORTABILITY_FORMAT_VERSION,
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: tag.toString('base64'),
    checksum: checksum(ciphertext.toString('base64')),
  }
}
export function restorePortableArchive(
  archive: PortableArchive,
  encryptionKey: Uint8Array,
): PortableManifest {
  if (
    archive.format !== 'renegade-portable-archive' ||
    archive.version !== PORTABILITY_FORMAT_VERSION ||
    archive.cipher !== 'aes-256-gcm'
  )
    throw new Error('Unsupported portable archive version.')
  if (encryptionKey.byteLength !== 32 || checksum(archive.ciphertext) !== archive.checksum)
    throw new Error('Portable archive integrity validation failed.')
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey,
      Buffer.from(archive.iv, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(archive.tag, 'base64'))
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(archive.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    const manifest = JSON.parse(plaintext) as PortableManifest
    validatePortableManifest(manifest)
    return manifest
  } catch {
    throw new Error('Portable archive cannot be decrypted or validated.')
  }
}
export type TemplateInventory = {
  files: readonly string[]
  assets: readonly string[]
  recognizableRegions: readonly string[]
  unconvertibleCode: readonly string[]
}
export type TemplateConversionReport = {
  inventory: TemplateInventory
  componentCandidates: readonly {
    region: string
    component: string | null
    confidence: 'high' | 'medium' | 'low'
  }[]
  importedAssets: readonly string[]
  redirects: readonly RedirectOutput[]
  requiresVisualReview: true
  requiresEditorReview: true
}
export function createTemplateConversionReport(
  inventory: TemplateInventory,
  redirects: readonly RedirectOutput[] = [],
): TemplateConversionReport {
  return {
    inventory,
    componentCandidates: inventory.recognizableRegions.map((region) => ({
      region,
      component: region.toLowerCase().includes('hero') ? 'core.hero' : null,
      confidence: region.toLowerCase().includes('hero') ? 'medium' : 'low',
    })),
    importedAssets: inventory.assets,
    redirects,
    requiresVisualReview: true,
    requiresEditorReview: true,
  }
}
