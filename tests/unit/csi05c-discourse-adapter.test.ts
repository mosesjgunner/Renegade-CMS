import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IMPORT_ADAPTERS } from '../../src/modules/portability/contracts'
import {
  DISCOURSE_ADAPTER,
  MIGRATION_ADAPTERS,
  migrationAdapterForProject,
  resolveMigrationAdapter,
} from '../../src/modules/portability/migration/adapters'
import { validateMigrationMapping } from '../../src/modules/portability/migration/normalize'
import {
  DISCOURSE_BUNDLE_KIND,
  convertDiscourseExport,
  inspectDiscourseExport,
} from '../../src/modules/portability/migration/discourse'
import { MigrationInputError } from '../../src/modules/portability/migration/parse'

const exportText = readFileSync(
  new URL('../fixtures/csi05c/discourse-export.json', import.meta.url),
  'utf8',
)

describe('CSI-05C Discourse adapter registration (the 05B seam, unchanged)', () => {
  it('registers after the generic and Facebook adapters, under the existing framework key', () => {
    expect(MIGRATION_ADAPTERS.map((adapter) => adapter.key)).toEqual([
      'json-csv',
      'facebook-groups',
      'bbpress',
      'discourse',
      'phpbb',
      'ghost',
    ])
    expect(DISCOURSE_ADAPTER.frameworkKey).toBe('discourse-export')
    expect(resolveMigrationAdapter('discourse')).toBe(DISCOURSE_ADAPTER)
    expect(migrationAdapterForProject('discourse').sourceSystem).toBe('discourse')
    const framework = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'discourse-export')
    expect(framework?.status).toBe('implemented-contract')
    expect(framework?.limitations.join(' ')).toContain('private messages are excluded')
    expect(framework?.limitations.join(' ')).toContain('NOT subscribed')
  })

  it("the Discourse adapter's default mappings pass the intake gate's own validation", () => {
    for (const [kind, mappings] of Object.entries(DISCOURSE_ADAPTER.defaultMappings))
      expect(() => validateMigrationMapping(kind as never, mappings as never), kind).not.toThrow()
  })

  it('the adapter accepts the bundle kind only — a stray CSV is not an export', () => {
    expect(() =>
      DISCOURSE_ADAPTER.preConvert({
        format: 'csv',
        recordKind: 'member',
        rows: [{ id: 'u1' }],
        sourceText: 'id\nu1\n',
      }),
    ).toThrowError(/structured export/)
    expect(DISCOURSE_ADAPTER.bundleKinds).toEqual([DISCOURSE_BUNDLE_KIND])
  })
})

describe('CSI-05C Discourse pre-conversion (M03 reconciliation)', () => {
  const conversion = convertDiscourseExport(exportText)
  const byKind = new Map(conversion.datasets.map((dataset) => [dataset.kind, dataset.rows]))

  it('accounts for every source record: converted + merged + rejected + duplicate + unresolved = source', () => {
    const converted = [...byKind.values()].reduce((sum, rows) => sum + rows.length, 0)
    expect(conversion.sourceRecords).toBe(29)
    expect(conversion.generated).toBe(0)
    expect(converted).toBe(14)
    // 3 opening posts (301, 304, 306) ride with their topics: merged,
    // named in the conversion warnings, never double-counted.
    expect(conversion.warnings.join(' ')).toContain('3 opening post(s) ride with their topics')
    expect(conversion.rejected).toHaveLength(6)
    expect(conversion.duplicates).toHaveLength(1)
    expect(conversion.unresolved).toHaveLength(5)
    expect(
      converted +
        3 +
        conversion.rejected.length +
        conversion.duplicates.length +
        conversion.unresolved.length,
    ).toBe(conversion.sourceRecords)
  })

  it('maps the instance to a forum-section and categories to forums, subcategories keeping their parent', () => {
    expect(byKind.get('forum-section')).toEqual([
      expect.objectContaining({ id: 'hill-country-bakers', name: 'Hill Country Bakers' }),
    ])
    const forums = byKind.get('forum') ?? []
    expect(forums.map((row) => row.id)).toEqual(['category:11', 'category:12', 'category:13'])
    expect(forums.find((row) => row.id === 'category:13')).toMatchObject({
      parent: 'category:11',
      section: 'hill-country-bakers',
    })
    // The generic post kind is unused by design: Discourse has no
    // standalone posts — opening posts ride with topics, the rest
    // are replies.
    expect(byKind.has('post')).toBe(false)
  })

  it("carries each topic's opening post as the topic body and threads replies", () => {
    const topics = byKind.get('topic') ?? []
    expect(topics.map((row) => row.id)).toEqual(['topic:201', 'topic:202', 'topic:203'])
    expect(topics.find((row) => row.id === 'topic:201')).toMatchObject({
      forum: 'category:11',
      author: 'user:101',
    })
    expect(String(topics.find((row) => row.id === 'topic:201')?.body)).toContain(
      'Pin your starter questions here',
    )
    const replies = byKind.get('reply') ?? []
    expect(replies.map((row) => row.id)).toEqual(['post:302', 'post:303', 'post:305'])
    expect(replies.find((row) => row.id === 'post:303')).toMatchObject({
      topic: 'topic:201',
      parent: 'post:302',
    })
  })

  it('excludes private messages, whispers, small actions and deleted records — each named (charter §6)', () => {
    const rejectedBy = new Map(conversion.rejected.map((issue) => [issue.externalId, issue]))
    expect(rejectedBy.get('topic:204')?.message).toContain('private message')
    expect(rejectedBy.get('topic:204')?.message).toContain('Private communications are excluded')
    expect(rejectedBy.get('topic:205')?.message).toContain('deleted at the source')
    expect(rejectedBy.get('post:308')?.message).toContain('whisper')
    expect(rejectedBy.get('post:309')?.message).toContain('small action')
    expect(rejectedBy.get('post:310')?.message).toContain('deleted at the source')
    const allRows = [...byKind.values()].flat()
    expect(allRows.map((row) => row.id)).not.toContain('topic:204')
    expect(allRows.map((row) => row.id)).not.toContain('post:308')
  })

  it('leaves orphan replies, unsupplied-category topics and uploads unresolved instead of inventing homes', () => {
    const unresolvedIds = conversion.unresolved.map((issue) => issue.externalId)
    expect(unresolvedIds).toContain('topic:206')
    expect(unresolvedIds).toContain('post:307') // its topic is an excluded private message
    expect(unresolvedIds).toContain('post:311') // its topic is absent from the export
    expect(unresolvedIds).toContain('upload:401')
    expect(unresolvedIds).toContain('upload:402')
    const uploadIssue = conversion.unresolved.find((issue) => issue.externalId === 'upload:401')
    expect(uploadIssue?.message).toContain('winning-loaf.jpg')
    expect(uploadIssue?.message).toContain('never fetches remote media')
  })

  it('narrows visibility only: restricted category caps at members, unlisted and hidden land private (M08)', () => {
    expect(conversion.accessClassByExternalId?.['topic:201']).toBe('public')
    expect(conversion.accessClassByExternalId?.['topic:202']).toBe('members')
    expect(conversion.accessClassByExternalId?.['topic:203']).toBe('private')
    expect(conversion.accessClassByExternalId?.['post:302']).toBe('public')
    expect(conversion.accessClassByExternalId?.['post:305']).toBe('private')
  })

  it('stages users as invitation candidates only: no consent supplied, duplicates and no-email named (M10/M11)', () => {
    const members = byKind.get('member') ?? []
    expect(members.map((row) => row.id)).toEqual(['user:101', 'user:102', 'user:105'])
    // No consent field is ever synthesized for a Discourse user:
    // normalization will store unknown = NOT subscribed.
    for (const row of members) expect(row).not.toHaveProperty('optin')
    expect(conversion.duplicates.map((issue) => issue.externalId)).toEqual(['user:103'])
    expect(conversion.rejected.map((issue) => issue.externalId)).toContain('user:104')
    expect(byKind.get('suppression')).toHaveLength(1)
    // Staff flags are reported, never imported as privileges (§5),
    // and historical metadata is a warning, never a fabricated action.
    expect(conversion.warnings.join(' ')).toContain('staff flags')
    expect(conversion.warnings.join(' ')).toContain('"trust_level"')
    expect(conversion.warnings.join(' ')).toContain('"like_count"')
    expect(conversion.authorNames?.['user:101']).toBe('Alice Able')
  })

  it('raises manual handoff tasks for steps with no supported automated path', () => {
    expect(conversion.manualTasks.map((task) => task.kind)).toEqual([
      'discourse-announcement',
      'discourse-media-transfer',
    ])
    expect(conversion.manualTasks[0].copy).toContain('Hill Country Bakers is moving')
    expect(conversion.manualTasks[0].detail).toContain('never as a provider-verified delivery')
    expect(conversion.manualTasks[1].detail).toContain('never fetches remote media')
  })

  it('inventories the export at upload time without serving content back', () => {
    const inventory = inspectDiscourseExport(exportText)
    expect(inventory.rowCount).toBe(29)
    expect(inventory.headers).toContain('categories')
    expect(inventory.headers).toContain('topics')
    expect(inventory.headers).toContain('users')
  })
})

describe('CSI-05C Discourse refusals (fail safely, §5/§6)', () => {
  const parsed = () => JSON.parse(exportText) as Record<string, unknown>

  it('refuses unknown formats and versions instead of guessing a schema', () => {
    expect(() => convertDiscourseExport('{"format":"discourse-backup","version":1}')).toThrowError(
      /Unsupported export format/,
    )
    const v2 = parsed()
    v2.version = 2
    expect(() => convertDiscourseExport(JSON.stringify(v2))).toThrowError(/version/)
    expect(() => convertDiscourseExport('not json')).toThrowError(MigrationInputError)
  })

  it('refuses the file outright when credential material appears anywhere in it (§5)', () => {
    const poisoned = parsed()
    const users = poisoned.users as Record<string, unknown>[]
    users[0] = { ...users[0], password_hash: 'should-never-cross' }
    expect(() => convertDiscourseExport(JSON.stringify(poisoned))).toThrowError(/secret material/)
    expect(() => convertDiscourseExport(JSON.stringify(poisoned))).toThrowError(/password_hash/)
  })

  it('refuses an export that does not identify the source community', () => {
    const anonymous = parsed()
    delete anonymous.site
    expect(() => convertDiscourseExport(JSON.stringify(anonymous))).toThrowError(/site\.title/)
  })
})
