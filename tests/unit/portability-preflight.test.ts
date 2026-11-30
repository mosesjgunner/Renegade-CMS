import { describe, expect, it } from 'vitest'
import {
  createPortableManifest,
  type PortableManifest,
} from '../../src/modules/portability/contracts'
import {
  importPortableManifest,
  preflightPortableManifest,
  type PortableStore,
} from '../../src/modules/portability/workflow'

/**
 * RC4-02 (audit A04) preflight classifier against a fake store whose
 * existing rows and write failures mimic the real Postgres constraints:
 * a colliding slug write throws the raw duplicate-key text, and a write
 * whose publication never landed throws the raw foreign-key text. The
 * preflight must name both before/without those raw strings surfacing.
 */
type Row = { id: string; data: Record<string, unknown> }
const makeStore = (existing: Record<string, Row[]>) => {
  const rows = new Map<string, Row[]>(
    Object.entries(existing).map(([collection, entries]) => [
      collection,
      entries.map((entry) => ({ id: entry.id, data: { ...entry.data } })),
    ]),
  )
  const writes: string[] = []
  const store: PortableStore = {
    read: async (collection, id) =>
      rows.get(collection)?.find((row) => row.id === id)?.data ?? null,
    list: async (collection) => rows.get(collection) ?? [],
    write: async (collection, id, data) => {
      writes.push(`${collection}/${id}`)
      if (collection === 'publications') {
        const clash = (rows.get(collection) ?? []).some(
          (row) => row.id !== id && row.data.slug === data.slug && row.data.site === data.site,
        )
        if (clash)
          throw new Error(
            'duplicate key value violates unique constraint "publications_site_slug_idx"',
          )
      }
      // Any record pointing at a publication that does not exist on the
      // target (the colliding source publication never landed) fails its
      // foreign key, exactly as Postgres would report it.
      if (
        typeof data.publication === 'string' &&
        !(rows.get('publications') ?? []).some((row) => row.id === data.publication)
      )
        throw new Error(
          `insert or update on table "${collection}" violates foreign key constraint "${collection}_publication_fk"`,
        )
      const collectionRows = rows.get(collection) ?? []
      const found = collectionRows.find((row) => row.id === id)
      if (found) {
        found.data = data
        return 'updated'
      }
      collectionRows.push({ id, data })
      rows.set(collection, collectionRows)
      return 'created'
    },
  }
  return { store, rows, writes }
}
const manifestOf = (records: PortableManifest['records']) =>
  createPortableManifest({ createdAt: '2026-11-29T00:00:00Z', records, media: [] })

describe('portability preflight classifier', () => {
  it('names a publication slug collision and its dependent cascade before any write', async () => {
    const { store, writes } = makeStore({
      publications: [{ id: 'pub-existing', data: { site: 'site-1', slug: 'daily', name: 'Old' } }],
    })
    const manifest = manifestOf([
      { collection: 'publications', id: 'pub-in', data: { site: 'site-1', slug: 'daily' } },
      {
        collection: 'content',
        id: 'post-1',
        data: { site: 'site-1', publication: 'pub-in', slug: 'hello' },
      },
      {
        collection: 'article-family-content',
        id: 'family-1',
        data: { content: 'post-1', articleKey: 'content:post-1' },
      },
    ])
    const report = await preflightPortableManifest(manifest, store)
    expect(writes).toEqual([])
    const finding = report.findings.find((entry) => entry.class === 'slug-collision')
    expect(finding).toMatchObject({
      collection: 'publications',
      sourceId: 'publications/pub-in',
      heldBy: 'pub-existing',
      options: ['skip', 'rename', 'overwrite'],
    })
    expect(finding?.key).toContain('slug="daily"')
    expect(finding?.dependents).toEqual(['article-family-content/family-1', 'content/post-1'])
    expect(report.blockedBy['content/post-1']).toContain(
      'blocked-by-collision: publications/pub-in',
    )
    expect(report.blockedBy['article-family-content/family-1']).toContain('slug="daily"')
  })

  it('classifies identity collisions: different content would-update, identical would-skip', async () => {
    const { store } = makeStore({
      members: [
        { id: 'member-1', data: { email: 'a@example.test', displayName: 'Old Name' } },
        { id: 'member-2', data: { email: 'b@example.test', displayName: 'Same' } },
      ],
    })
    const manifest = manifestOf([
      {
        collection: 'members',
        id: 'member-1',
        data: { email: 'a@example.test', displayName: 'New Name' },
      },
      {
        collection: 'members',
        id: 'member-2',
        data: { email: 'b@example.test', displayName: 'Same' },
      },
    ])
    const report = await preflightPortableManifest(manifest, store)
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        sourceId: 'members/member-1',
        class: 'identity-collision',
        options: ['skip', 'overwrite'],
      }),
    )
    expect(report.findings).toContainEqual(
      expect.objectContaining({ sourceId: 'members/member-2', class: 'identity-identical' }),
    )
    // Identical rows are a no-op, never a cascade root.
    expect(report.collisions['members/member-2']).toBeUndefined()
  })

  it('classifies unique-key collisions beyond slug: member email and source url', async () => {
    const { store } = makeStore({
      members: [{ id: 'member-9', data: { email: 'taken@example.test' } }],
      sources: [{ id: 'source-9', data: { url: 'https://example.test/a' } }],
    })
    const manifest = manifestOf([
      { collection: 'members', id: 'member-in', data: { email: 'taken@example.test' } },
      { collection: 'sources', id: 'source-in', data: { url: 'https://example.test/a' } },
    ])
    const report = await preflightPortableManifest(manifest, store)
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        sourceId: 'members/member-in',
        class: 'unique-key-collision',
        heldBy: 'member-9',
        options: ['skip', 'overwrite'],
      }),
    )
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        sourceId: 'sources/source-in',
        class: 'unique-key-collision',
        heldBy: 'source-9',
      }),
    )
  })

  it('flags intra-manifest collisions: two incoming records claiming one slug or identity', async () => {
    const { store } = makeStore({})
    const manifest = manifestOf([
      {
        collection: 'tags',
        id: 'tag-1',
        data: { site: 'site-1', publication: 'pub-1', slug: 'x' },
      },
      {
        collection: 'tags',
        id: 'tag-2',
        data: { site: 'site-1', publication: 'pub-1', slug: 'x' },
      },
      {
        collection: 'tags',
        id: 'tag-1',
        data: { site: 'site-1', publication: 'pub-1', slug: 'y' },
      },
    ])
    const report = await preflightPortableManifest(manifest, store)
    const intra = report.findings.filter((entry) => entry.class === 'intra-manifest-collision')
    expect(intra).toContainEqual(
      expect.objectContaining({ sourceId: 'tags/tag-2', heldBy: 'tags/tag-1' }),
    )
    expect(intra.some((entry) => entry.key.startsWith('id='))).toBe(true)
  })

  it('does not flag records whose keys are free, nor media checksums (not unique on media-assets)', async () => {
    const { store } = makeStore({
      publications: [{ id: 'pub-1', data: { site: 'site-1', slug: 'other' } }],
      'media-assets': [{ id: 'media-1', data: { site: 'site-1', checksum: 'sha256:same' } }],
    })
    const manifest = manifestOf([
      { collection: 'publications', id: 'pub-2', data: { site: 'site-1', slug: 'fresh' } },
      {
        collection: 'media-assets',
        id: 'media-2',
        data: { site: 'site-1', checksum: 'sha256:same' },
      },
    ])
    const report = await preflightPortableManifest(manifest, store)
    expect(report.findings).toEqual([])
    expect(report.blockedBy).toEqual({})
  })
})

describe('live import collision surfacing (behaviour unchanged, names instead of raw DB errors)', () => {
  it('still fails the colliding publication and its dependents, but every failure is a named finding', async () => {
    const { store, rows } = makeStore({
      publications: [{ id: 'pub-existing', data: { site: 'site-1', slug: 'daily', name: 'Old' } }],
    })
    const manifest = manifestOf([
      { collection: 'publications', id: 'pub-in', data: { site: 'site-1', slug: 'daily' } },
      {
        collection: 'content',
        id: 'post-1',
        data: { site: 'site-1', publication: 'pub-in', slug: 'hello' },
      },
      {
        collection: 'tags',
        id: 'tag-1',
        data: { site: 'site-1', publication: 'pub-in', slug: 't' },
      },
    ])
    const report = await importPortableManifest(manifest, store, {
      runId: 'live-collision',
      dryRun: false,
    })
    // Attached preflight names the root collision.
    expect(report.preflight.collisions['publications/pub-in']).toContain('slug-collision')
    // Written set is exactly today's behaviour: the colliding publication
    // failed (existing row untouched), its dependents failed, nothing was
    // created from this manifest.
    expect(rows.get('publications')).toHaveLength(1)
    expect(rows.get('publications')?.[0]?.data.name).toBe('Old')
    expect(report.created).toBe(0)
    expect(report.failedRows.map((row) => row.sourceId).sort()).toEqual([
      'content/post-1',
      'publications/pub-in',
      'tags/tag-1',
    ])
    const allMessages = report.failedRows.map((row) => row.message).join('\n')
    expect(allMessages).not.toMatch(/duplicate key|violates unique constraint|foreign key/i)
    expect(
      report.failedRows.find((row) => row.sourceId === 'publications/pub-in')?.message,
    ).toContain('slug-collision: publications/pub-in')
    expect(report.failedRows.find((row) => row.sourceId === 'content/post-1')?.message).toContain(
      'blocked-by-collision: publications/pub-in',
    )
    expect(report.failedRows.find((row) => row.sourceId === 'tags/tag-1')?.message).toContain(
      'blocked-by-collision: publications/pub-in',
    )
  })

  it('keeps non-collision failures verbatim and writes unrelated records', async () => {
    const { store, rows } = makeStore({})
    const manifest = manifestOf([
      { collection: 'authors', id: 'author-1', data: { displayName: 'Riley', slug: 'riley' } },
    ])
    const report = await importPortableManifest(manifest, store, {
      runId: 'clean',
      dryRun: false,
    })
    expect(report.failedRows).toEqual([])
    expect(report.created).toBe(1)
    expect(rows.get('authors')).toHaveLength(1)
    expect(report.preflight.findings).toEqual([])
  })
})
