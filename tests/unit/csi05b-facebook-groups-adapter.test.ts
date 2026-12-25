import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IMPORT_ADAPTERS } from '../../src/modules/portability/contracts'
import {
  FACEBOOK_GROUPS_ADAPTER,
  GENERIC_MIGRATION_ADAPTER,
  MIGRATION_ADAPTERS,
  migrationAdapterForProject,
  resolveMigrationAdapter,
} from '../../src/modules/portability/migration/adapters'
import { validateMigrationMapping } from '../../src/modules/portability/migration/normalize'
import {
  FACEBOOK_GROUP_BUNDLE_KIND,
  convertFacebookGroupBundle,
  inspectFacebookGroupBundle,
} from '../../src/modules/portability/migration/facebook-groups'
import { MigrationInputError } from '../../src/modules/portability/migration/parse'

const bundleText = readFileSync(
  new URL('../fixtures/csi05b/facebook-group-bundle.json', import.meta.url),
  'utf8',
)

describe('CSI-05B adapter registry (the plug-in interface)', () => {
  it('registers the generic CSV/JSON adapter first, with no behavior change to its conversion', () => {
    expect(MIGRATION_ADAPTERS[0]).toBe(GENERIC_MIGRATION_ADAPTER)
    expect(GENERIC_MIGRATION_ADAPTER.key).toBe('json-csv')
    expect(GENERIC_MIGRATION_ADAPTER.frameworkKey).toBe('json-csv')
    const rows = [{ id: 'u1', email: 'a@example.test' }]
    const conversion = GENERIC_MIGRATION_ADAPTER.preConvert({
      format: 'csv',
      recordKind: 'member',
      rows,
      sourceText: 'id,email\nu1,a@example.test\n',
    })
    expect(conversion.datasets).toEqual([{ kind: 'member', rows }])
    expect(conversion.sourceRecords).toBe(1)
    expect(conversion.rejected).toEqual([])
    expect(conversion.manualTasks).toEqual([])
    expect(conversion.generated).toBe(0)
  })

  it('every registered adapter cross-checks under a framework key that exists', () => {
    const frameworkKeys = new Set(IMPORT_ADAPTERS.map((adapter) => adapter.key))
    for (const adapter of MIGRATION_ADAPTERS)
      expect(frameworkKeys.has(adapter.frameworkKey)).toBe(true)
    const facebook = IMPORT_ADAPTERS.find((adapter) => adapter.key === 'facebook-groups')
    expect(facebook?.status).toBe('implemented-contract')
    expect(facebook?.limitations.join(' ')).toContain('no member extraction')
  })

  it('resolves projects by register key; free-text source systems keep 05A behavior', () => {
    expect(resolveMigrationAdapter('facebook-groups')).toBe(FACEBOOK_GROUPS_ADAPTER)
    expect(resolveMigrationAdapter('json-csv')).toBe(GENERIC_MIGRATION_ADAPTER)
    expect(resolveMigrationAdapter('generic-export')).toBeNull()
    expect(migrationAdapterForProject('facebook-groups').sourceSystem).toBe('facebook-groups')
    const legacy = migrationAdapterForProject('generic-export')
    expect(legacy.adapter).toBe(GENERIC_MIGRATION_ADAPTER)
    expect(legacy.sourceSystem).toBe('generic-export')
  })

  it("the Facebook adapter's default mappings pass the intake gate's own validation", () => {
    for (const [kind, mappings] of Object.entries(FACEBOOK_GROUPS_ADAPTER.defaultMappings))
      expect(() => validateMigrationMapping(kind as never, mappings as never), kind).not.toThrow()
  })
})

describe('CSI-05B Facebook Groups pre-conversion (M03 reconciliation)', () => {
  const conversion = convertFacebookGroupBundle(bundleText)
  const byKind = new Map(conversion.datasets.map((dataset) => [dataset.kind, dataset.rows]))

  it('accounts for every source record: converted + rejected + duplicate + unresolved = source', () => {
    const convertedFromSource =
      [...byKind.values()].reduce((sum, rows) => sum + rows.length, 0) - conversion.generated
    expect(conversion.sourceRecords).toBe(16)
    expect(conversion.generated).toBe(1) // the welcome post is generated, never counted as source
    expect(convertedFromSource).toBe(11)
    expect(conversion.rejected).toHaveLength(3)
    expect(conversion.duplicates).toHaveLength(1)
    expect(conversion.unresolved).toHaveLength(1)
    expect(
      convertedFromSource +
        conversion.rejected.length +
        conversion.duplicates.length +
        conversion.unresolved.length,
    ).toBe(conversion.sourceRecords)
  })

  it('recreates the group structure and Space layout from supplied material', () => {
    expect(byKind.get('forum-section')).toHaveLength(1)
    expect(byKind.get('forum-section')?.[0]).toMatchObject({
      id: 'fb-group-hill-country-bakers',
      name: 'Hill Country Bakers',
    })
    expect(String(byKind.get('forum-section')?.[0].description)).toContain('Group rules:')
    expect(byKind.get('forum')?.map((row) => row.id)).toEqual([
      'space-announcements',
      'space-recipes',
    ])
    // The welcome/landing post is generated from the group's own words.
    const welcome = byKind
      .get('post')
      ?.find((row) => row.id === 'welcome-fb-group-hill-country-bakers')
    expect(welcome?.title).toBe('Welcome to Hill Country Bakers')
  })

  it("imports only the organizer's own posts and consented member contributions", () => {
    const postIds = byKind.get('post')?.map((row) => row.id)
    expect(postIds).toContain('fb-post-1')
    expect(postIds).toContain('fb-post-2')
    expect(postIds).toContain('fb-post-4') // contributed with recorded consent
    expect(postIds).not.toContain('fb-post-3') // a member's post, no consent on file
    expect(postIds).not.toContain('fb-post-5') // contributed but consent missing
    const rejectedIds = conversion.rejected.map((issue) => issue.externalId)
    expect(rejectedIds).toContain('fb-post-3')
    expect(rejectedIds).toContain('fb-post-5')
    // A post without a title derives one from its first line.
    expect(byKind.get('post')?.find((row) => row.id === 'fb-post-2')?.title).toBe(
      'Starter clinic notes',
    )
  })

  it('caps visibility at the group level — supplied material can never widen (M08)', () => {
    // The group is members-visible: a "public" post inside it was
    // only ever visible to members, so it lands as members, and a
    // private post stays private.
    expect(conversion.accessClassByExternalId?.['fb-post-1']).toBe('members')
    expect(conversion.accessClassByExternalId?.['fb-post-2']).toBe('private')
    expect(conversion.accessClassByExternalId?.['fb-topic-1']).toBe('members')
    expect(conversion.rightsByExternalId?.['fb-post-1']).toBe('owned')
    expect(conversion.rightsByExternalId?.['fb-post-4']).toBe('licensed')
  })

  it('leaves records it cannot place unresolved instead of inventing a home', () => {
    expect(conversion.unresolved.map((issue) => issue.externalId)).toEqual(['fb-topic-2'])
    expect(byKind.get('topic')?.map((row) => row.id)).toEqual(['fb-topic-1'])
    expect(byKind.get('reply')?.map((row) => row.id)).toEqual(['fb-reply-1'])
  })

  it('stages invitation candidates only — no email, no candidate; duplicates named', () => {
    expect(byKind.get('member')?.map((row) => row.id)).toEqual(['cand-1', 'cand-2'])
    expect(conversion.rejected.map((issue) => issue.externalId)).toContain('cand-3')
    expect(conversion.duplicates.map((issue) => issue.externalId)).toEqual(['cand-4'])
    expect(byKind.get('suppression')).toHaveLength(1)
  })

  it('raises manual handoff tasks for steps with no supported automated path (M12)', () => {
    expect(conversion.manualTasks.map((task) => task.kind)).toEqual([
      'facebook-group-announcement',
      'facebook-group-description-link',
    ])
    const announcement = conversion.manualTasks[0]
    expect(announcement.copy).toContain('Hill Country Bakers is moving')
    expect(announcement.detail).toContain('never as a provider-verified delivery')
    // Non-portable fields and unknown sections are reported, not silently dropped.
    expect(conversion.warnings.join(' ')).toContain('"likes"')
    expect(conversion.warnings.join(' ')).toContain('"albums"')
  })

  it('inventories the bundle at upload time without serving content back', () => {
    const inventory = inspectFacebookGroupBundle(bundleText)
    expect(inventory.rowCount).toBe(16)
    expect(inventory.headers).toContain('posts')
    expect(inventory.headers).toContain('invitationCandidates')
  })
})

describe('CSI-05B Facebook Groups refusals (fail safely, §5/§6)', () => {
  const bundle = () => JSON.parse(bundleText) as Record<string, unknown>

  it('refuses unknown formats and versions instead of guessing a schema', () => {
    expect(() =>
      convertFacebookGroupBundle('{"format":"something-else","version":1}'),
    ).toThrowError(/Unsupported bundle format/)
    const v2 = bundle()
    v2.version = 2
    expect(() => convertFacebookGroupBundle(JSON.stringify(v2))).toThrowError(/version/)
    expect(() => convertFacebookGroupBundle('not json')).toThrowError(MigrationInputError)
  })

  it('refuses the file outright when secret material appears anywhere in it', () => {
    const poisoned = bundle()
    const posts = poisoned.posts as Record<string, unknown>[]
    posts[0] = { ...posts[0], session_cookie: 'abc123' }
    expect(() => convertFacebookGroupBundle(JSON.stringify(poisoned))).toThrowError(
      /secret material/,
    )
  })

  it('refuses a bundle that does not identify the supplying organizer', () => {
    const anonymous = bundle()
    delete anonymous.suppliedBy
    expect(() => convertFacebookGroupBundle(JSON.stringify(anonymous))).toThrowError(/suppliedBy/)
  })

  it('the adapter accepts the bundle kind only — a stray CSV is not a bundle', () => {
    expect(() =>
      FACEBOOK_GROUPS_ADAPTER.preConvert({
        format: 'csv',
        recordKind: 'member',
        rows: [{ id: 'u1' }],
        sourceText: 'id\nu1\n',
      }),
    ).toThrowError(/supplied bundle/)
    expect(FACEBOOK_GROUPS_ADAPTER.bundleKinds).toEqual([FACEBOOK_GROUP_BUNDLE_KIND])
  })
})
