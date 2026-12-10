import { describe, expect, it } from 'vitest'
import { createPortableManifest } from '../../src/modules/portability/contracts'
import {
  assertPortableSiteBoundary,
  importPortableManifest,
  portableIdentityMap,
  preflightPortableManifest,
  type PortableStore,
} from '../../src/modules/portability/workflow'

describe('executable portable import', () => {
  const manifest = createPortableManifest({
    createdAt: '2026-08-29T00:00:00Z',
    records: [
      { collection: 'sites', id: 'site-1', data: { name: 'Fixture', slug: 'fixture' } },
      {
        collection: 'media-assets',
        id: 'media-1',
        data: { title: 'Image', storageLocation: 'local://fixture.jpg' },
      },
      {
        collection: 'taxonomy-redirects',
        id: 'redirect-1',
        data: { fromPath: '/old', toPath: '/new' },
      },
    ],
    media: [],
  })
  const records = new Map<string, Record<string, unknown>>(),
    media: string[] = []
  const store: PortableStore = {
    read: async (collection, id) => records.get(`${collection}/${id}`) ?? null,
    write: async (collection, id, data) => {
      const key = `${collection}/${id}`,
        exists = records.has(key)
      records.set(key, data)
      return exists ? 'updated' : 'created'
    },
    reconcileMedia: async (record) => {
      media.push(record.id)
    },
    repairRelationships: async () => 2,
  }
  it('dry-runs without writes, then resumes duplicate-safely with media and redirects', async () => {
    const dry = await importPortableManifest(manifest, store, { runId: 'dry' })
    expect(dry.dryRun).toBe(true)
    expect(records.size).toBe(0)
    expect(dry.redirects).toBe(1)
    const first = await importPortableManifest(manifest, store, { runId: 'one', dryRun: false })
    const resumed = await importPortableManifest(manifest, store, {
      runId: 'one',
      dryRun: false,
      checkpoint: first.checkpoint,
    })
    expect(first.created).toBe(3)
    expect(first.mediaReconciled).toBe(1)
    expect(first.relationshipRepairs).toBe(2)
    expect(resumed.skipped).toBe(3)
    expect(records.size).toBe(3)
    expect(media).toEqual(['media-1'])
    expect(portableIdentityMap(manifest)['sites/site-1']).toBe(
      portableIdentityMap(manifest)['sites/site-1'],
    )
  })
  it('never lets a dry-run checkpoint claim unwritten records complete', async () => {
    const freshManifest = createPortableManifest({
      createdAt: '2026-08-29T00:00:00Z',
      records: [
        { collection: 'sites', id: 'site-9', data: { name: 'Fresh', slug: 'fresh' } },
        { collection: 'content', id: 'content-9', data: { title: 'Post' } },
      ],
      media: [],
    })
    const written = new Map<string, Record<string, unknown>>()
    const freshStore: PortableStore = {
      read: async (collection, id) => written.get(`${collection}/${id}`) ?? null,
      write: async (collection, id, data) => {
        const key = `${collection}/${id}`,
          exists = written.has(key)
        written.set(key, data)
        return exists ? 'updated' : 'created'
      },
    }
    const dry = await importPortableManifest(freshManifest, freshStore, {
      runId: 'dry-9',
      dryRun: true,
    })
    expect(written.size).toBe(0)
    expect(dry.checkpoint.completedSourceIds).toEqual([])
    // Resuming an --apply run from the dry-run checkpoint must write
    // everything: nothing was ever written, so nothing may be skipped.
    const applied = await importPortableManifest(freshManifest, freshStore, {
      runId: 'dry-9',
      dryRun: false,
      checkpoint: dry.checkpoint,
    })
    expect(applied.skipped).toBe(0)
    expect(applied.created).toBe(2)
    expect(written.size).toBe(2)
  })
  it('reports unsupported records and rejects mismatched resume checkpoints', async () => {
    const invalid = createPortableManifest({
      createdAt: '2026-08-29T00:00:00Z',
      records: [{ collection: 'private-sessions', id: 'x', data: {} }],
      media: [],
    })
    expect(
      (await importPortableManifest(invalid, store, { runId: 'bad', dryRun: false })).failedRows[0]
        ?.message,
    ).toBe('Unsupported collection.')
    await expect(
      importPortableManifest(manifest, store, {
        runId: 'bad',
        checkpoint: {
          runId: 'bad',
          sourceChecksum: 'sha256:nope',
          frameworkVersion: 1,
          completedSourceIds: [],
          failedRows: [],
        },
      }),
    ).rejects.toThrow('different portable')
  })

  it('writes records in portable dependency order regardless of manifest order', async () => {
    const ordered = createPortableManifest({
      createdAt: '2026-08-29T00:00:00Z',
      records: [
        { collection: 'content', id: 'content-1', data: { title: 'Post' } },
        { collection: 'categories', id: 'category-1', data: { name: 'News' } },
        { collection: 'publications', id: 'publication-1', data: { name: 'Daily' } },
        { collection: 'authors', id: 'author-1', data: { displayName: 'Riley' } },
      ],
      media: [],
    })
    const writeOrder: string[] = []
    const orderStore: PortableStore = {
      read: async () => null,
      write: async (collection, id) => {
        writeOrder.push(`${collection}/${id}`)
        return 'created'
      },
    }
    const report = await importPortableManifest(ordered, orderStore, {
      runId: 'order',
      dryRun: false,
    })
    expect(report.failedRows).toEqual([])
    expect(writeOrder).toEqual([
      'authors/author-1',
      'publications/publication-1',
      'categories/category-1',
      'content/content-1',
    ])
  })

  it('retries a failed row once after the main pass before reporting it', async () => {
    const flaky = createPortableManifest({
      createdAt: '2026-08-29T00:00:00Z',
      records: [
        { collection: 'categories', id: 'child', data: { name: 'Child', parent: 'parent' } },
        { collection: 'categories', id: 'parent', data: { name: 'Parent' } },
        { collection: 'tags', id: 'tag-1', data: { name: 'Doomed' } },
      ],
      media: [],
    })
    const written = new Set<string>()
    const flakyStore: PortableStore = {
      read: async () => null,
      write: async (collection, id, data) => {
        if (collection === 'tags') throw new Error('permanent failure')
        if (id === 'child' && !written.has('categories/parent'))
          throw new Error('parent does not exist yet')
        written.add(`${collection}/${id}`)
        void data
        return 'created'
      },
    }
    const report = await importPortableManifest(flaky, flakyStore, {
      runId: 'retry',
      dryRun: false,
    })
    expect(written.has('categories/child')).toBe(true)
    expect(report.created).toBe(2)
    expect(report.failedRows).toEqual([
      { sourceId: 'tags/tag-1', collection: 'tags', message: 'permanent failure' },
    ])
  })

  it('rejects an archive that crosses the selected tenant boundary', () => {
    const crossTenant = createPortableManifest({
      createdAt: '2026-08-30T00:00:00Z',
      records: [
        { collection: 'sites', id: 'site-1', data: { name: 'One' } },
        { collection: 'content', id: 'content-1', data: { site: 'site-2', title: 'Leaked' } },
      ],
      media: [],
    })
    expect(() => assertPortableSiteBoundary(crossTenant, 'site-1')).toThrow('tenant boundary')
  })
})

describe('HARD-06 F6-6/F6-7 collision policy, stale preflight, and import report', () => {
  const collidingManifest = () =>
    createPortableManifest({
      createdAt: '2026-12-09T00:00:00Z',
      records: [
        {
          collection: 'publications',
          id: 'pub-1',
          data: { site: 'site-1', slug: 'daily', name: 'Incoming' },
        },
        {
          collection: 'content',
          id: 'post-1',
          data: { site: 'site-1', publication: 'pub-1', slug: 'hello' },
        },
        { collection: 'authors', id: 'author-1', data: { displayName: 'Riley', slug: 'riley' } },
      ],
      media: [],
    })
  const collidingStore = () => {
    const written = new Map<string, Record<string, unknown>>()
    const existing = new Map<string, Record<string, unknown>>([
      // Same id, different content: an identity collision (would-update).
      ['publications/pub-1', { site: 'site-1', slug: 'daily', name: 'Old' }],
    ])
    const store: PortableStore = {
      read: async (collection, id) =>
        written.get(`${collection}/${id}`) ?? existing.get(`${collection}/${id}`) ?? null,
      list: async (collection) =>
        [...existing.entries()]
          .filter(([key]) => key.startsWith(`${collection}/`))
          .map(([key, data]) => ({ id: key.slice(collection.length + 1), data })),
      write: async (collection, id, data) => {
        const key = `${collection}/${id}`,
          exists = written.has(key) || existing.has(key)
        written.set(key, data)
        return exists ? 'updated' : 'created'
      },
    }
    return { store, written, existing }
  }

  it('(b) default abort policy: an identity collision stops the run before any write', async () => {
    const { store, written } = collidingStore()
    const report = await importPortableManifest(collidingManifest(), store, {
      runId: 'abort',
      dryRun: false,
    })
    expect(written.size).toBe(0)
    expect(report.created).toBe(0)
    expect(report.updated).toBe(0)
    const collider = report.failedRows.find((row) => row.sourceId === 'publications/pub-1')
    expect(collider?.message).toContain('identity-collision')
    // Even the non-colliding author record is not written under abort.
    expect(report.failedRows.map((row) => row.sourceId).sort()).toEqual([
      'authors/author-1',
      'content/post-1',
      'publications/pub-1',
    ])
  })

  it('(c) skip policy: colliders and dependents are blocked, the rest is written', async () => {
    const { store, written, existing } = collidingStore()
    const report = await importPortableManifest(collidingManifest(), store, {
      runId: 'skip',
      dryRun: false,
      onCollision: 'skip',
    })
    expect(written.has('authors/author-1')).toBe(true)
    expect(written.has('publications/pub-1')).toBe(false)
    expect(written.has('content/post-1')).toBe(false)
    expect(existing.get('publications/pub-1')?.name).toBe('Old')
    expect(report.created).toBe(1)
    expect(report.failedRows.map((row) => row.sourceId).sort()).toEqual([
      'content/post-1',
      'publications/pub-1',
    ])
    expect(report.failedRows.find((row) => row.sourceId === 'content/post-1')?.message).toContain(
      'blocked-by-collision: publications/pub-1',
    )
  })

  it('(d) identity-identical records are no-op skips and the run succeeds', async () => {
    const { store, written } = collidingStore()
    const manifest = createPortableManifest({
      createdAt: '2026-12-09T00:00:00Z',
      records: [
        {
          collection: 'publications',
          id: 'pub-1',
          data: { site: 'site-1', slug: 'daily', name: 'Old' },
        },
        { collection: 'authors', id: 'author-1', data: { displayName: 'Riley', slug: 'riley' } },
      ],
      media: [],
    })
    const report = await importPortableManifest(manifest, store, {
      runId: 'identical',
      dryRun: false,
    })
    expect(report.failedRows).toEqual([])
    expect(report.skipped).toBe(1)
    expect(report.created).toBe(1)
    expect(written.has('publications/pub-1')).toBe(false)
    expect(written.has('authors/author-1')).toBe(true)
  })

  it('(a) refuses before any write when the target moved after the preflight fingerprint', async () => {
    const rows: Array<{ id: string; data: Record<string, unknown> }> = [
      { id: 'pub-0', data: { site: 'site-1', slug: 'other' } },
    ]
    let writes = 0
    const store: PortableStore = {
      read: async () => null,
      list: async () => rows,
      write: async () => {
        writes++
        return 'created'
      },
    }
    const manifest = createPortableManifest({
      createdAt: '2026-12-09T00:00:00Z',
      records: [
        { collection: 'publications', id: 'pub-9', data: { site: 'site-1', slug: 'fresh' } },
      ],
      media: [],
    })
    const preflight = await preflightPortableManifest(manifest, store)
    expect(preflight.targetFingerprint).toMatch(/^sha256:/)
    // Target state changes after the operator's preflight report.
    rows.push({ id: 'pub-x', data: { site: 'site-1', slug: 'taken-later' } })
    await expect(
      importPortableManifest(manifest, store, {
        runId: 'stale',
        dryRun: false,
        expectPreflight: preflight.targetFingerprint,
      }),
    ).rejects.toThrow('Preflight is stale: target state changed since the report was produced.')
    expect(writes).toBe(0)
    // A fingerprint taken from the CURRENT target state executes fine.
    const fresh = await preflightPortableManifest(manifest, store)
    const report = await importPortableManifest(manifest, store, {
      runId: 'fresh',
      dryRun: false,
      expectPreflight: fresh.targetFingerprint,
    })
    expect(report.created).toBe(1)
    expect(writes).toBe(1)
  })

  it('(F6-7) the report carries the full source->written id map and per-record source checksums', async () => {
    const manifest = createPortableManifest({
      createdAt: '2026-12-09T00:00:00Z',
      records: [
        { collection: 'authors', id: 'author-1', data: { displayName: 'Riley', slug: 'riley' } },
        { collection: 'tags', id: 'tag-1', data: { name: 'News' } },
      ],
      media: [],
    })
    const store: PortableStore = {
      read: async () => null,
      write: async () => 'created',
      // Adapter-assigned ids, like the Payload CLI store.
      writtenId: (_collection, id) => `written-${id}`,
    }
    const report = await importPortableManifest(manifest, store, {
      runId: 'report',
      dryRun: false,
    })
    expect(report.idMap).toEqual({
      'authors/author-1': 'written-author-1',
      'tags/tag-1': 'written-tag-1',
    })
    expect(Object.keys(report.sourceChecksums).sort()).toEqual(['authors/author-1', 'tags/tag-1'])
    for (const value of Object.values(report.sourceChecksums))
      expect(value).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(report.sourceChecksums['authors/author-1']).toBe(manifest.checksums['authors/author-1'])
  })
})
