import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IMPORT_ADAPTERS } from '../../src/modules/portability/contracts'
import {
  MIGRATION_ADAPTERS,
  PHPBB_ADAPTER,
  migrationAdapterForProject,
  resolveMigrationAdapter,
} from '../../src/modules/portability/migration/adapters'
import { validateMigrationMapping } from '../../src/modules/portability/migration/normalize'
import {
  PHPBB_BUNDLE_KIND,
  convertPhpbbExport,
  inspectPhpbbExport,
} from '../../src/modules/portability/migration/phpbb'
import { MigrationInputError } from '../../src/modules/portability/migration/parse'

const exportText = readFileSync(
  new URL('../fixtures/csi05d/phpbb-export.json', import.meta.url),
  'utf8',
)

describe('CSI-05D phpBB adapter registration (the 05B seam, unchanged)', () => {
  it('registers after the generic and Facebook adapters, under the existing framework key', () => {
    expect(MIGRATION_ADAPTERS.map((adapter) => adapter.key)).toEqual([
      'json-csv',
      'facebook-groups',
      'bbpress',
      'discourse',
      'phpbb',
      'ghost',
    ])
    expect(PHPBB_ADAPTER.frameworkKey).toBe('phpbb-export')
    expect(resolveMigrationAdapter('phpbb')).toBe(PHPBB_ADAPTER)
    expect(migrationAdapterForProject('phpbb').sourceSystem).toBe('phpbb')
    const framework = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'phpbb-export')
    expect(framework?.status).toBe('implemented-contract')
    expect(framework?.limitations.join(' ')).toContain('database dump')
    expect(framework?.limitations.join(' ')).toContain('NOT subscribed')
  })

  it("the phpBB adapter's default mappings pass the intake gate's own validation", () => {
    for (const [kind, mappings] of Object.entries(PHPBB_ADAPTER.defaultMappings))
      expect(() => validateMigrationMapping(kind as never, mappings as never), kind).not.toThrow()
  })

  it('the adapter accepts the bundle kind only — a stray CSV is not an export', () => {
    expect(() =>
      PHPBB_ADAPTER.preConvert({
        format: 'csv',
        recordKind: 'member',
        rows: [{ id: 'u1' }],
        sourceText: 'id\nu1\n',
      }),
    ).toThrowError(/structured export/)
    expect(PHPBB_ADAPTER.bundleKinds).toEqual([PHPBB_BUNDLE_KIND])
  })
})

describe('CSI-05D phpBB pre-conversion (M03 reconciliation)', () => {
  const conversion = convertPhpbbExport(exportText)
  const byKind = new Map(conversion.datasets.map((dataset) => [dataset.kind, dataset.rows]))

  it('accounts for every source record: converted + merged + rejected + duplicate + unresolved = source', () => {
    const converted = [...byKind.values()].reduce((sum, rows) => sum + rows.length, 0)
    expect(conversion.sourceRecords).toBe(32)
    expect(conversion.generated).toBe(0)
    expect(converted).toBe(18)
    // 4 first posts (301, 304, 306, 310) ride with their topics:
    // merged, named in the conversion warnings, never double-counted.
    expect(conversion.warnings.join(' ')).toContain('4 first post(s) ride with their topics')
    expect(conversion.rejected).toHaveLength(4)
    expect(conversion.duplicates).toHaveLength(1)
    expect(conversion.unresolved).toHaveLength(5)
    expect(
      converted +
        4 +
        conversion.rejected.length +
        conversion.duplicates.length +
        conversion.unresolved.length,
    ).toBe(conversion.sourceRecords)
  })

  it('maps categories to forum-sections and forums to forums, subforums keeping their parent', () => {
    expect((byKind.get('forum-section') ?? []).map((row) => row.id)).toEqual([
      'category:11',
      'category:12',
    ])
    const forums = byKind.get('forum') ?? []
    expect(forums.map((row) => row.id)).toEqual([
      'forum:21',
      'forum:22',
      'forum:23',
      'forum:24',
      'forum:25',
    ])
    expect(forums.find((row) => row.id === 'forum:24')).toMatchObject({
      parent: 'forum:21',
      section: 'category:11',
    })
    expect(forums.find((row) => row.id === 'forum:25')).toMatchObject({
      section: 'category:12',
    })
    // The generic post kind is unused by design: phpBB has no
    // standalone posts — first posts ride with topics, the rest
    // are replies.
    expect(byKind.has('post')).toBe(false)
  })

  it("carries each topic's first post as the topic body and threads replies where recorded", () => {
    const topics = byKind.get('topic') ?? []
    expect(topics.map((row) => row.id)).toEqual([
      'topic:201',
      'topic:202',
      'topic:203',
      'topic:206',
    ])
    expect(topics.find((row) => row.id === 'topic:201')).toMatchObject({
      forum: 'forum:21',
      author: 'user:101',
    })
    expect(String(topics.find((row) => row.id === 'topic:201')?.body)).toContain(
      'Pin your tomato questions here',
    )
    expect(String(topics.find((row) => row.id === 'topic:206')?.body)).toContain(
      'My pile hit 65 degrees',
    )
    const replies = byKind.get('reply') ?? []
    expect(replies.map((row) => row.id)).toEqual(['post:302', 'post:303', 'post:305'])
    expect(replies.find((row) => row.id === 'post:303')).toMatchObject({
      topic: 'topic:201',
      parent: 'post:302',
    })
  })

  it('rejects deleted records and bot accounts — each named', () => {
    const rejectedBy = new Map(conversion.rejected.map((issue) => [issue.externalId, issue]))
    expect(rejectedBy.get('topic:205')?.message).toContain('deleted at the source')
    expect(rejectedBy.get('post:309')?.message).toContain('deleted at the source')
    expect(rejectedBy.get('user:106')?.message).toContain('bot/ignore account')
    expect(rejectedBy.get('user:104')?.message).toContain('no email address')
    const allRows = [...byKind.values()].flat()
    expect(allRows.map((row) => row.id)).not.toContain('topic:205')
    expect(allRows.map((row) => row.id)).not.toContain('user:106')
  })

  it('leaves orphan replies, unsupplied-forum topics and attachments unresolved instead of inventing homes', () => {
    const unresolvedIds = conversion.unresolved.map((issue) => issue.externalId)
    expect(unresolvedIds).toContain('topic:204')
    expect(unresolvedIds).toContain('post:307') // its topic names an unsupplied forum
    expect(unresolvedIds).toContain('post:308') // its topic is absent from the export
    expect(unresolvedIds).toContain('attachment:401')
    expect(unresolvedIds).toContain('attachment:402')
    const issue = conversion.unresolved.find((item) => item.externalId === 'attachment:401')
    expect(issue?.message).toContain('prize-tomato.jpg')
    expect(issue?.message).toContain('never fetches remote media')
  })

  it('narrows visibility only: restricted forum caps at members, unapproved lands private (M08)', () => {
    expect(conversion.accessClassByExternalId?.['topic:201']).toBe('public')
    expect(conversion.accessClassByExternalId?.['topic:202']).toBe('members')
    expect(conversion.accessClassByExternalId?.['topic:203']).toBe('private')
    expect(conversion.accessClassByExternalId?.['post:302']).toBe('public')
    expect(conversion.accessClassByExternalId?.['post:305']).toBe('private')
  })

  it('stages users as invitation candidates only: explicit opt-in counts, unknown is NOT subscribed (M10/M11)', () => {
    const members = byKind.get('member') ?? []
    expect(members.map((row) => row.id)).toEqual(['user:101', 'user:102', 'user:105'])
    // Only Alice recorded an explicit opt-in (an ISO date); Bob and
    // Carol carry no consent field at all — never assumed.
    expect(members.find((row) => row.id === 'user:101')).toMatchObject({
      optin: '2025-11-15T00:00:00Z',
    })
    expect(members.find((row) => row.id === 'user:102')).not.toHaveProperty('optin')
    expect(members.find((row) => row.id === 'user:105')).not.toHaveProperty('optin')
    expect(conversion.duplicates.map((issue) => issue.externalId)).toEqual(['user:103'])
    expect(byKind.get('suppression')).toHaveLength(1)
    // Staff standing is reported, never imported as a privilege (§5).
    expect(conversion.warnings.join(' ')).toContain('staff standing')
    expect(conversion.authorNames?.['user:101']).toBe('Alice Able')
  })

  it('raises manual handoff tasks for steps with no supported automated path', () => {
    expect(conversion.manualTasks.map((task) => task.kind)).toEqual([
      'phpbb-announcement',
      'phpbb-media-transfer',
    ])
    expect(conversion.manualTasks[0].copy).toContain('Hill Country Gardeners is moving')
    expect(conversion.manualTasks[0].detail).toContain('never as a provider-verified delivery')
    expect(conversion.manualTasks[1].detail).toContain('never fetches remote media')
  })

  it('inventories the export at upload time without serving content back', () => {
    const inventory = inspectPhpbbExport(exportText)
    expect(inventory.rowCount).toBe(32)
    expect(inventory.headers).toContain('categories')
    expect(inventory.headers).toContain('forums')
    expect(inventory.headers).toContain('users')
  })
})

describe('CSI-05D phpBB refusals (fail safely, §5/§6)', () => {
  const parsed = () => JSON.parse(exportText) as Record<string, unknown>

  it('refuses unknown formats and versions instead of guessing a schema', () => {
    expect(() => convertPhpbbExport('{"format":"phpbb-backup","version":1}')).toThrowError(
      /Unsupported export format/,
    )
    const v2 = parsed()
    v2.version = 2
    expect(() => convertPhpbbExport(JSON.stringify(v2))).toThrowError(/version/)
    expect(() => convertPhpbbExport('not json')).toThrowError(MigrationInputError)
  })

  it('refuses the file outright when credential material appears anywhere in it (§5)', () => {
    const poisoned = parsed()
    const users = poisoned.users as Record<string, unknown>[]
    users[0] = { ...users[0], user_password: 'should-never-cross' }
    expect(() => convertPhpbbExport(JSON.stringify(poisoned))).toThrowError(/secret material/)
    expect(() => convertPhpbbExport(JSON.stringify(poisoned))).toThrowError(/user_password/)
    const sessioned = parsed()
    sessioned.board = {
      ...(sessioned.board as Record<string, unknown>),
      session_cookie: 'should-never-cross',
    }
    expect(() => convertPhpbbExport(JSON.stringify(sessioned))).toThrowError(/secret material/)
    expect(() => convertPhpbbExport(JSON.stringify(sessioned))).toThrowError(/session_cookie/)
  })

  it('refuses an export that does not identify the source board', () => {
    const anonymous = parsed()
    delete anonymous.board
    expect(() => convertPhpbbExport(JSON.stringify(anonymous))).toThrowError(/board\.name/)
  })
})
