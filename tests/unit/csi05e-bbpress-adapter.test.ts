import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IMPORT_ADAPTERS } from '../../src/modules/portability/contracts'
import {
  BBPRESS_ADAPTER,
  MIGRATION_ADAPTERS,
  migrationAdapterForProject,
  resolveMigrationAdapter,
} from '../../src/modules/portability/migration/adapters'
import {
  BBPRESS_BUNDLE_KIND,
  convertBbPressExport,
  inspectBbPressExport,
} from '../../src/modules/portability/migration/bbpress'
import { validateMigrationMapping } from '../../src/modules/portability/migration/normalize'
import { MigrationInputError } from '../../src/modules/portability/migration/parse'

const exportText = readFileSync(
  new URL('../fixtures/csi05e/bbpress-export.json', import.meta.url),
  'utf8',
)

describe('CSI-05E bbPress adapter registration (the 05B seam, unchanged)', () => {
  it('registers after the generic and Facebook adapters, under the existing framework key', () => {
    expect(MIGRATION_ADAPTERS.map((adapter) => adapter.key)).toEqual([
      'json-csv',
      'facebook-groups',
      'bbpress',
      'discourse',
      'phpbb',
      'ghost',
    ])
    expect(BBPRESS_ADAPTER.frameworkKey).toBe('bbpress-export')
    expect(resolveMigrationAdapter('bbpress')).toBe(BBPRESS_ADAPTER)
    expect(migrationAdapterForProject('bbpress').sourceSystem).toBe('bbpress')
    const framework = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'bbpress-export')
    expect(framework?.status).toBe('implemented-contract')
    expect(framework?.limitations.join(' ')).toContain('NOT a WordPress migration')
    expect(framework?.limitations.join(' ')).toContain('NOT subscribed')
  })

  it("the bbPress adapter's default mappings pass the intake gate's own validation", () => {
    for (const [kind, mappings] of Object.entries(BBPRESS_ADAPTER.defaultMappings))
      expect(() => validateMigrationMapping(kind as never, mappings as never), kind).not.toThrow()
  })

  it('the adapter accepts the bundle kind only — a stray CSV is not an export', () => {
    expect(() =>
      BBPRESS_ADAPTER.preConvert({
        format: 'csv',
        recordKind: 'member',
        rows: [{ id: 'u1' }],
        sourceText: 'id\nu1\n',
      }),
    ).toThrowError(/structured export/)
    expect(BBPRESS_ADAPTER.bundleKinds).toEqual([BBPRESS_BUNDLE_KIND])
  })
})

describe('CSI-05E bbPress pre-conversion (M03 reconciliation)', () => {
  const conversion = convertBbPressExport(exportText)
  const byKind = new Map(conversion.datasets.map((dataset) => [dataset.kind, dataset.rows]))

  it('accounts for every source record: converted + rejected + duplicate + unresolved = source', () => {
    const converted = [...byKind.values()].reduce((sum, rows) => sum + rows.length, 0)
    expect(conversion.sourceRecords).toBe(23)
    // The welcome post is generated (05B precedent), never a source record.
    expect(conversion.generated).toBe(1)
    // 16 source records converted; the 17th dataset row is the welcome post.
    expect(converted).toBe(17)
    expect(conversion.rejected).toHaveLength(3)
    expect(conversion.duplicates).toHaveLength(1)
    expect(conversion.unresolved).toHaveLength(3)
    expect(
      converted -
        conversion.generated +
        conversion.rejected.length +
        conversion.duplicates.length +
        conversion.unresolved.length,
    ).toBe(conversion.sourceRecords)
  })

  it('maps the installation to a forum-section and forums to forums, nested forums keeping their parent', () => {
    expect(byKind.get('forum-section')).toEqual([
      expect.objectContaining({ id: 'hill-country-bakers-wp', name: 'Hill Country Bakers Forums' }),
    ])
    const forums = byKind.get('forum') ?? []
    expect(forums.map((row) => row.id)).toEqual(['forum:11', 'forum:12', 'forum:13', 'forum:14'])
    expect(forums.find((row) => row.id === 'forum:13')).toMatchObject({
      parent: 'forum:11',
      section: 'hill-country-bakers-wp',
    })
  })

  it("carries each topic's own content as its body and keeps replies flat under their topic", () => {
    const topics = byKind.get('topic') ?? []
    expect(topics.map((row) => row.id)).toEqual([
      'topic:201',
      'topic:202',
      'topic:203',
      'topic:206',
    ])
    expect(topics.find((row) => row.id === 'topic:201')).toMatchObject({
      forum: 'forum:11',
      author: 'user:101',
    })
    expect(String(topics.find((row) => row.id === 'topic:201')?.body)).toContain(
      'Pin your starter questions here',
    )
    const replies = byKind.get('reply') ?? []
    expect(replies.map((row) => row.id)).toEqual(['reply:301', 'reply:302', 'reply:303'])
    // bbPress replies are flat: no parent is invented for any reply.
    for (const reply of replies) expect(reply).not.toHaveProperty('parent')
    // The closed, sticky topic imports; stickiness is reported, not recreated.
    expect(conversion.warnings.join(' ')).toContain('sticky at the source')
  })

  it('rejects spam records and the no-email candidate — each named', () => {
    const rejectedBy = new Map(conversion.rejected.map((issue) => [issue.externalId, issue]))
    expect(rejectedBy.get('topic:204')?.message).toContain('marked as spam at the source')
    expect(rejectedBy.get('reply:305')?.message).toContain('marked as spam at the source')
    expect(rejectedBy.get('user:104')?.message).toContain('no email address')
    const allRows = [...byKind.values()].flat()
    expect(allRows.map((row) => row.id)).not.toContain('topic:204')
    expect(allRows.map((row) => row.id)).not.toContain('reply:305')
  })

  it('leaves replies of unimported topics and unsupplied-forum topics unresolved instead of inventing homes', () => {
    const unresolvedIds = conversion.unresolved.map((issue) => issue.externalId)
    expect(unresolvedIds).toContain('topic:205')
    expect(unresolvedIds).toContain('reply:304') // its topic was rejected as spam
    expect(unresolvedIds).toContain('reply:306') // its topic is absent from the export
  })

  it('narrows visibility only: private forum caps at members, hidden forum lands private (M08)', () => {
    expect(conversion.accessClassByExternalId?.['topic:201']).toBe('public')
    expect(conversion.accessClassByExternalId?.['topic:202']).toBe('members')
    expect(conversion.accessClassByExternalId?.['topic:203']).toBe('private')
    expect(conversion.accessClassByExternalId?.['reply:303']).toBe('members')
  })

  it('stages users as invitation candidates only: only explicit opt-in counts as consent (M10/M11)', () => {
    const members = byKind.get('member') ?? []
    expect(members.map((row) => row.id)).toEqual(['user:101', 'user:102', 'user:105'])
    // Only Bob's record carries explicit opt-in evidence (a date);
    // everyone else supplies no consent value at all, so
    // normalization stores unknown = NOT subscribed.
    expect(members.find((row) => row.id === 'user:102')).toMatchObject({ optin: '2025-01-15' })
    for (const row of members.filter((member) => member.id !== 'user:102'))
      expect(row).not.toHaveProperty('optin')
    expect(conversion.duplicates.map((issue) => issue.externalId)).toEqual(['user:103'])
    expect(byKind.get('suppression')).toHaveLength(1)
    // WordPress roles are reported, never imported as privileges (§5),
    // and plugin/historical fields are warnings, never fabricated actions.
    expect(conversion.warnings.join(' ')).toContain('WordPress roles')
    expect(conversion.warnings.join(' ')).toContain('"bbp_forum_topic_count"')
    expect(conversion.warnings.join(' ')).toContain('"like_count"')
    expect(conversion.authorNames?.['user:101']).toBe('Alice Able')
  })

  it('stages exactly one generated welcome post, counted as generated and never as source', () => {
    const posts = byKind.get('post') ?? []
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({
      id: 'welcome-hill-country-bakers-wp',
      title: 'Welcome to Hill Country Bakers Forums',
    })
  })

  it('raises manual handoff tasks, including the plain not-a-WordPress-migration scope task', () => {
    expect(conversion.manualTasks.map((task) => task.kind)).toEqual([
      'bbpress-announcement',
      'bbpress-media-transfer',
      'bbpress-wordpress-scope',
    ])
    expect(conversion.manualTasks[0].copy).toContain('Hill Country Bakers Forums is moving')
    expect(conversion.manualTasks[0].detail).toContain('never as a provider-verified delivery')
    expect(conversion.manualTasks[2].detail).toContain('NOT a WordPress migration')
  })

  it('inventories the export at upload time without serving content back', () => {
    const inventory = inspectBbPressExport(exportText)
    expect(inventory.rowCount).toBe(23)
    expect(inventory.headers).toContain('forums')
    expect(inventory.headers).toContain('topics')
    expect(inventory.headers).toContain('users')
  })
})

describe('CSI-05E bbPress refusals (fail safely, §5/§6)', () => {
  const parsed = () => JSON.parse(exportText) as Record<string, unknown>

  it('refuses unknown formats and versions instead of guessing a schema', () => {
    expect(() => convertBbPressExport('{"format":"wxr","version":1}')).toThrowError(
      /Unsupported export format/,
    )
    expect(() => convertBbPressExport('{"format":"wxr","version":1}')).toThrowError(
      /not a WordPress migration/,
    )
    const v2 = parsed()
    v2.version = 2
    expect(() => convertBbPressExport(JSON.stringify(v2))).toThrowError(/version/)
    expect(() => convertBbPressExport('not json')).toThrowError(MigrationInputError)
  })

  it('refuses the file outright when credential material appears anywhere in it (§5)', () => {
    const poisoned = parsed()
    const users = poisoned.users as Record<string, unknown>[]
    users[0] = { ...users[0], session_cookie: 'should-never-cross' }
    expect(() => convertBbPressExport(JSON.stringify(poisoned))).toThrowError(/secret material/)
    expect(() => convertBbPressExport(JSON.stringify(poisoned))).toThrowError(/session_cookie/)
  })

  it('refuses an export that does not identify the source community', () => {
    const anonymous = parsed()
    delete anonymous.site
    expect(() => convertBbPressExport(JSON.stringify(anonymous))).toThrowError(/site\.title/)
  })
})
