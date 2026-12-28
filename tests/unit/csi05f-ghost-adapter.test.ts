import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IMPORT_ADAPTERS } from '../../src/modules/portability/contracts'
import {
  GHOST_ADAPTER,
  MIGRATION_ADAPTERS,
  resolveMigrationAdapter,
} from '../../src/modules/portability/migration/adapters'
import {
  GHOST_BUNDLE_KIND,
  GHOST_MEMBERS_DECLARED,
  convertGhostExport,
  ghostRegisterDeclaresMembers,
  inspectGhostExport,
} from '../../src/modules/portability/migration/ghost'
import {
  normalizeRows,
  validateMigrationMapping,
} from '../../src/modules/portability/migration/normalize'
import { MigrationInputError } from '../../src/modules/portability/migration/parse'

const exportText = readFileSync(
  new URL('../fixtures/csi05f/ghost-export.json', import.meta.url),
  'utf8',
)

describe('CSI-05F Ghost adapter registration + register expansion', () => {
  it('registers through the CSI-05B interface, cross-checking under ghost-export', () => {
    expect(resolveMigrationAdapter('ghost')).toBe(GHOST_ADAPTER)
    expect(MIGRATION_ADAPTERS).toContain(GHOST_ADAPTER)
    expect(GHOST_ADAPTER.frameworkKey).toBe('ghost-export')
    expect(GHOST_ADAPTER.bundleKinds).toEqual([GHOST_BUNDLE_KIND])
    expect(GHOST_ADAPTER.supportedKinds).toEqual(['member', 'post'])
    const framework = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'ghost-export')
    expect(framework?.status).toBe('implemented-contract')
  })

  it('the register expansion is explicit: the live register declares members, and the adapter verdict follows it', () => {
    const framework = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'ghost-export')
    // The expansion act itself: members are declared in preserves,
    // named as invitation candidates only.
    expect(framework?.preserves.join(' ')).toContain('members')
    expect(framework?.preserves.join(' ')).toContain('invitation candidates only')
    expect(framework?.limitations.join(' ')).toContain('zero accounts are created')
    expect(GHOST_MEMBERS_DECLARED).toBe(true)
    // The gate is a real check on the declaration, not a constant:
    // an entry without members declared does not authorize touching them.
    expect(ghostRegisterDeclaresMembers({ preserves: ['posts', 'tags', 'authors'] })).toBe(false)
    expect(ghostRegisterDeclaresMembers({ preserves: ['posts', 'members'] })).toBe(true)
    expect(ghostRegisterDeclaresMembers(undefined)).toBe(false)
  })

  it("the adapter's default mappings pass the intake gate's own validation (incl. the tags list mapping)", () => {
    for (const [kind, mappings] of Object.entries(GHOST_ADAPTER.defaultMappings))
      expect(() => validateMigrationMapping(kind as never, mappings as never), kind).not.toThrow()
  })

  it('the adapter accepts the bundle kind only — a stray CSV is not an export', () => {
    expect(() =>
      GHOST_ADAPTER.preConvert({
        format: 'csv',
        recordKind: 'member',
        rows: [{ id: 'u1' }],
        sourceText: 'id\nu1\n',
      }),
    ).toThrowError(/native Ghost export/)
  })
})

describe('CSI-05F Ghost pre-conversion (M03 reconciliation)', () => {
  const conversion = convertGhostExport(exportText)
  const byKind = new Map(conversion.datasets.map((dataset) => [dataset.kind, dataset.rows]))

  it('accounts for every source record: converted + rejected + duplicate + unresolved + attribution + preserved tags = source', () => {
    // 17 source records = 5 posts + 4 tags + 3 users (authors) + 5 members.
    expect(conversion.sourceRecords).toBe(17)
    expect(conversion.generated).toBe(0)
    const convertedRows = [...byKind.values()].reduce((sum, rows) => sum + rows.length, 0)
    expect(convertedRows).toBe(7) // 4 posts/pages + 3 members
    expect(conversion.rejected).toHaveLength(2) // the Ghost draft + the member with no email
    expect(conversion.duplicates).toHaveLength(1) // the second member sharing an email
    expect(conversion.unresolved).toHaveLength(3) // 2 tags with nowhere to land + 1 author with no imported post
    // Authors are attribution, tags are preserved on posts: both are
    // named tallies in the report, never silent drops.
    expect(conversion.warnings.join(' ')).toContain('2 author(s) are carried as attribution')
    expect(conversion.warnings.join(' ')).toContain('2 tag(s) are preserved')
    const attributedAuthors = 2
    const preservedTags = 2
    expect(
      convertedRows +
        conversion.rejected.length +
        conversion.duplicates.length +
        conversion.unresolved.length +
        attributedAuthors +
        preservedTags,
    ).toBe(conversion.sourceRecords)
  })

  it('maps posts AND pages to articles, preserving slugs and source URLs', () => {
    const posts = byKind.get('post') ?? []
    expect(posts.map((row) => row.id)).toEqual([
      'post:post-1',
      'post:post-2',
      'post:post-3',
      'post:post-5',
    ])
    expect(posts.find((row) => row.id === 'post:post-2')?.title).toBe('About this bakery') // the page
    const first = posts.find((row) => row.id === 'post:post-1')
    expect(first?.slug).toBe('sourdough-for-beginners')
    expect(first?.url).toBe('/sourdough-for-beginners')
    expect(first?.excerpt).toBe('Your first loaf, step by step.')
    expect(first?.author).toBe('user:user-1')
  })

  it('preserves tags on their posts — declared, never silently dropped', () => {
    const posts = byKind.get('post') ?? []
    expect(posts.find((row) => row.id === 'post:post-1')?.tags).toEqual(['Sourdough', 'Recipes'])
    expect(posts.find((row) => row.id === 'post:post-2')?.tags).toEqual(['Recipes'])
    expect(posts.find((row) => row.id === 'post:post-3')?.tags).toEqual([])
    // Tags that cannot land are named unresolved, with reasons.
    const unresolvedIds = conversion.unresolved.map((issue) => issue.externalId)
    expect(unresolvedIds).toContain('tag:tag-3') // attached to nothing
    expect(unresolvedIds).toContain('tag:tag-4') // attached only to the rejected draft
    expect(
      conversion.unresolved.find((issue) => issue.externalId === 'tag:tag-3')?.message,
    ).toContain('not silently dropped')
  })

  it('authors are attribution only, resolved by name; extra authors are named, not dropped', () => {
    expect(conversion.authorNames).toMatchObject({
      'user:user-1': 'Ada Author',
      'user:user-2': 'Ben Second',
      'user:user-3': 'Uma Unused',
    })
    // Ben Second is post-1's second author: named in a warning.
    expect(conversion.warnings.join(' ')).toContain('Ben Second')
    // Uma Unused wrote nothing imported: unresolved, and no account.
    expect(conversion.unresolved.map((issue) => issue.externalId)).toContain('user:user-3')
    // The unknown author of post-5 is named in a warning, never invented.
    expect(conversion.warnings.join(' ')).toContain('user:user-9')
    // No author became a member dataset: members are Ghost members only.
    expect(byKind.get('member')?.map((row) => row.id)).toEqual([
      'member:mem-1',
      'member:mem-2',
      'member:mem-5',
    ])
  })

  it('members are candidates only, and only explicit opt-in counts as consent evidence', () => {
    const members = byKind.get('member') ?? []
    expect(members.find((row) => row.id === 'member:mem-1')?.optin).toBe('subscribed')
    expect(members.find((row) => row.id === 'member:mem-2')?.optin).toBe('unsubscribed')
    // No subscribed flag in the export -> no opt-in value at all (unknown downstream).
    expect(members.find((row) => row.id === 'member:mem-5')?.optin).toBeUndefined()
    expect(conversion.rejected.map((issue) => issue.externalId)).toContain('member:mem-3')
    expect(conversion.duplicates.map((issue) => issue.externalId)).toEqual(['member:mem-4'])
  })

  it('visibility only narrows: public stays public, members stays members, paid caps at private (M08)', () => {
    expect(conversion.accessClassByExternalId?.['post:post-1']).toBe('public')
    expect(conversion.accessClassByExternalId?.['post:post-2']).toBe('members')
    expect(conversion.accessClassByExternalId?.['post:post-3']).toBe('private')
    expect(conversion.accessClassByExternalId?.['post:post-5']).toBe('public')
  })

  it('a Ghost draft does not cross — rejected and named with the reason', () => {
    const draft = conversion.rejected.find((issue) => issue.externalId === 'post:post-4')
    expect(draft?.code).toBe('migration.ghost_post_rejected')
    expect(draft?.message).toContain('status "draft"')
  })

  it('raises manual handoff tasks for steps with no supported automated path', () => {
    expect(conversion.manualTasks.map((task) => task.kind)).toEqual([
      'ghost-announcement',
      'ghost-media-transfer',
      'ghost-theme-settings',
    ])
    const announcement = conversion.manualTasks[0]
    expect(announcement.copy).toContain('moving to our own home')
    expect(announcement.detail).toContain('never as a provider-verified delivery')
    expect(conversion.manualTasks[1].detail).toContain(
      '1 imported post(s) reference a feature image',
    )
    // Unclaimed export sections are named, never silently dropped.
    expect(conversion.warnings.join(' ')).toContain('"settings"')
    expect(conversion.warnings.join(' ')).toContain('"members_stripe_customers"')
  })

  it('inventories the export at upload time without serving content back', () => {
    const inventory = inspectGhostExport(exportText)
    expect(inventory.rowCount).toBe(17)
    expect(inventory.headers).toContain('posts')
    expect(inventory.headers).toContain('members')
    expect(inventory.warnings.join(' ')).toContain('"settings"')
  })

  it('normalization carries the tags list and consent classification through the gate unchanged', () => {
    const posts = normalizeRows({
      kind: 'post',
      rows: byKind.get('post') ?? [],
      mappings: GHOST_ADAPTER.defaultMappings.post!,
      sourceSystem: 'ghost',
      sourceInstance: 'fixture',
      authorNames: new Map(Object.entries(conversion.authorNames ?? {})),
    })
    expect(posts.invalid).toEqual([])
    const first = posts.envelopes.find((envelope) => envelope.externalId === 'post:post-1')
    expect(first?.fields.tags).toEqual(['Sourdough', 'Recipes'])
    expect(first?.authorDisplayName).toBe('Ada Author')
    const members = normalizeRows({
      kind: 'member',
      rows: byKind.get('member') ?? [],
      mappings: GHOST_ADAPTER.defaultMappings.member!,
      sourceSystem: 'ghost',
      sourceInstance: 'fixture',
    })
    const states = new Map(
      members.envelopes.map((envelope) => [envelope.externalId, envelope.fields.consentState]),
    )
    expect(states.get('member:mem-1')).toBe('subscribed')
    expect(states.get('member:mem-2')).toBe('unsubscribed')
    expect(states.get('member:mem-5')).toBe('unknown')
  })
})

describe('CSI-05F Ghost refusals (fail safely, §5/§6)', () => {
  const parsed = () => JSON.parse(exportText) as Record<string, unknown>
  const dataOf = (root: Record<string, unknown>) =>
    (root.db as Record<string, unknown>[])[0].data as Record<string, unknown>

  it('refuses shapes that are not a native Ghost export instead of guessing', () => {
    expect(() => convertGhostExport('{"format":"something-else","version":1}')).toThrowError(
      /native Ghost export/,
    )
    expect(() => convertGhostExport('not json')).toThrowError(MigrationInputError)
    const noPosts = parsed()
    delete dataOf(noPosts).posts
    expect(() => convertGhostExport(JSON.stringify(noPosts))).toThrowError(/no posts table/)
  })

  it('refuses the file outright when credential material appears anywhere in it', () => {
    const withApiKeys = parsed()
    dataOf(withApiKeys).api_keys = [{ id: 'key-1', secret_key: 'never-cross' }]
    expect(() => convertGhostExport(JSON.stringify(withApiKeys))).toThrowError(/secret material/)
    const withSession = parsed()
    const posts = dataOf(withSession).posts as Record<string, unknown>[]
    posts[0] = { ...posts[0], session_token: 'abc123' }
    expect(() => convertGhostExport(JSON.stringify(withSession))).toThrowError(/secret material/)
  })
})
