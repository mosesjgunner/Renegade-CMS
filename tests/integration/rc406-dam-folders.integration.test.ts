/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-2 — DAM folders (#13) + database-backed library search:
 *
 * Folders: create root/child → tree readback with asset counts → move
 * → cycle refused (under itself / under a descendant) → cross-site
 * parent refused → delete of a non-empty folder refused (children and
 * assigned assets) → delete of an emptied folder succeeds, and the
 * asset that was assigned to it is NOT cascade-deleted.
 *
 * Search: 210 assets are created directly (one ready blob, direct
 * payload.create — the cheapest valid path) in a fresh site, with the
 * needle asset created FIRST so it sorts beyond the old 200-asset
 * in-memory page. listScopedMediaLibrary must find it by q and by
 * kind filter (and by mime filter) — the regression proof for the
 * DB-backed rewrite.
 */
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import {
  createFolder,
  deleteFolder,
  listFolderTree,
  moveFolder,
} from '../../src/modules/media/folders'
import { listScopedMediaLibrary, uploadMedia } from '../../src/modules/media/workflow'
import sharp from 'sharp'

let payload: Payload
let appConfig: AppConfig
let site: any
let user: any
let scope: { kind: 'site'; siteId: string }
let suffix: string

const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: any[] }
  return result.docs[0]
}

const flatten = (nodes: any[]): any[] => nodes.flatMap((node) => [node, ...flatten(node.children)])

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  appConfig = loadConfig()
  suffix = randomUUID().slice(0, 8)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
  const member = await findOne('members', { email: { equals: 'river@example.test' } })
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
  scope = { kind: 'site', siteId: String(site.id) }
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('RC4-06 DAM folders over albums', () => {
  it('create → tree with asset counts → move → cycle/cross-site refused → guarded delete', async () => {
    const root = await createFolder(payload, user, {
      siteId: String(site.id),
      title: `RC406 Root ${suffix}`,
    })
    const child = await createFolder(payload, user, {
      siteId: String(site.id),
      title: `RC406 Child ${suffix}`,
      parentId: root.id,
    })
    const grandchild = await createFolder(payload, user, {
      siteId: String(site.id),
      title: `RC406 Grandchild ${suffix}`,
      parentId: child.id,
    })
    expect(child.parentId).toBe(root.id)
    expect(grandchild.parentId).toBe(child.id)

    // Assign a real uploaded asset to the child folder.
    const png = new Uint8Array(
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
      })
        .png()
        .toBuffer(),
    )
    const asset: any = await uploadMedia(payload, appConfig, {
      user,
      scope,
      title: `RC406 Folder Asset ${suffix}`,
      originalFilename: `folder-asset-${suffix}.png`,
      bytes: png,
    })
    await payload.update({
      collection: 'media-assets',
      id: asset.id,
      data: { collections: [child.id] },
      overrideAccess: true,
    } as never)

    // Tree readback: root → child (assetCount 1) → grandchild.
    let tree = await listFolderTree(payload, user, { siteId: String(site.id) })
    let flat = flatten(tree)
    const rootNode = flat.find((node) => node.id === root.id)
    const childNode = flat.find((node) => node.id === child.id)
    const grandchildNode = flat.find((node) => node.id === grandchild.id)
    expect(rootNode).toBeTruthy()
    expect(childNode).toBeTruthy()
    expect(grandchildNode).toBeTruthy()
    expect(rootNode.children.map((node: any) => node.id)).toContain(child.id)
    expect(childNode.children.map((node: any) => node.id)).toContain(grandchild.id)
    expect(childNode.assetCount).toBe(1)
    expect(rootNode.assetCount).toBe(0)

    // The asset itself lists the folder under its `collections`.
    const listed: any = await payload.findByID({
      collection: 'media-assets',
      id: asset.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect((listed.collections as any[]).map((entry) => String(entry.id ?? entry))).toContain(
      child.id,
    )

    // Move the child (with its subtree) to the top level, then back.
    const moved = await moveFolder(payload, user, {
      siteId: String(site.id),
      folderId: child.id,
      newParentId: null,
    })
    expect(moved.parentId).toBeNull()
    tree = await listFolderTree(payload, user, { siteId: String(site.id) })
    flat = flatten(tree)
    expect(flat.find((node) => node.id === child.id)?.children.map((n: any) => n.id)).toContain(
      grandchild.id,
    )
    await moveFolder(payload, user, {
      siteId: String(site.id),
      folderId: child.id,
      newParentId: root.id,
    })

    // Cycles are refused: under itself, and under its own descendant.
    await expect(
      moveFolder(payload, user, {
        siteId: String(site.id),
        folderId: root.id,
        newParentId: root.id,
      }),
    ).rejects.toThrow(/itself|descendant/)
    await expect(
      moveFolder(payload, user, {
        siteId: String(site.id),
        folderId: root.id,
        newParentId: grandchild.id,
      }),
    ).rejects.toThrow(/itself|descendant/)

    // Cross-site parents are refused (create + move).
    const foreignSite = await payload.create({
      collection: 'sites',
      data: {
        name: 'RC406 foreign folder site',
        slug: `rc406-foreign-${suffix}`,
        lifecycle: 'active',
      },
      overrideAccess: true,
    } as never)
    const foreignFolder = await payload.create({
      collection: 'albums',
      data: {
        site: foreignSite.id,
        kind: 'album',
        title: `RC406 Foreign ${suffix}`,
        slug: `rc406-foreign-${suffix}`,
        visibility: 'public',
        moderationState: 'clear',
        exifPolicy: 'strip',
        originalDownloadPolicy: 'allowed',
        commentsPolicy: 'open',
        retentionMode: 'permanent',
        retentionHold: 'none',
      },
      overrideAccess: true,
    } as never)
    await expect(
      createFolder(payload, user, {
        siteId: String(site.id),
        title: `RC406 Cross ${suffix}`,
        parentId: String(foreignFolder.id),
      }),
    ).rejects.toThrow(/same site/)
    await expect(
      moveFolder(payload, user, {
        siteId: String(site.id),
        folderId: child.id,
        newParentId: String(foreignFolder.id),
      }),
    ).rejects.toThrow(/same site/)

    // Delete guards: root has a child folder; child has an assigned asset.
    await expect(
      deleteFolder(payload, user, { siteId: String(site.id), folderId: root.id }),
    ).rejects.toThrow(/not empty/)
    await expect(
      deleteFolder(payload, user, { siteId: String(site.id), folderId: child.id }),
    ).rejects.toThrow(/not empty/)

    // Empty the tree leaf-first; deletion then succeeds and the media
    // asset survives (no cascade).
    await deleteFolder(payload, user, { siteId: String(site.id), folderId: grandchild.id })
    await payload.update({
      collection: 'media-assets',
      id: asset.id,
      data: { collections: [] },
      overrideAccess: true,
    } as never)
    await deleteFolder(payload, user, { siteId: String(site.id), folderId: child.id })
    await deleteFolder(payload, user, { siteId: String(site.id), folderId: root.id })
    const surviving: any = await payload.findByID({
      collection: 'media-assets',
      id: asset.id,
      depth: 0,
      overrideAccess: true,
    } as never)
    expect(surviving).toBeTruthy()
    tree = await listFolderTree(payload, user, { siteId: String(site.id) })
    expect(flatten(tree).some((node) => node.id === root.id)).toBe(false)
  })
})

describe('RC4-06 database-backed library search (past the old 200 cap)', () => {
  it('finds an asset older than the first 200 by q, by kind and by mime', async () => {
    // The seeded demo site: the plain-object owner user is grant-scoped
    // to it, and 210 fresh assets of this run alone exceed the old cap.
    const siteId = String(site.id)
    // Suffix-tinted so the blob checksum (unique per site) differs per run.
    const tint = parseInt(suffix.slice(0, 6), 16)
    const blobBytes = new Uint8Array(
      await sharp({
        create: {
          width: 4,
          height: 4,
          channels: 3,
          background: { r: tint & 0xff, g: (tint >> 8) & 0xff, b: (tint >> 16) & 0xff },
        },
      })
        .png()
        .toBuffer(),
    )
    const checksum = `sha256:${createHash('sha256').update(blobBytes).digest('hex')}`
    const storageKey = `${siteId}/rc406-search-${suffix}/blob.png`
    const blob: any = await payload.create({
      collection: 'media-blobs',
      data: {
        site: siteId,
        publication: null,
        space: null,
        checksum,
        storageKey,
        storageProvider: 'local',
        mimeType: 'image/png',
        sizeBytes: blobBytes.byteLength,
        state: 'ready',
      },
      overrideAccess: true,
    } as never)

    const createAsset = (data: Record<string, unknown>) =>
      payload.create({
        collection: 'media-assets',
        data: {
          site: siteId,
          storageProvider: 'local',
          storageLocation: storageKey,
          originalBlob: blob.id,
          sizeBytes: blobBytes.byteLength,
          checksum,
          processingState: 'ready',
          publicPolicy: 'private',
          ...data,
        },
        overrideAccess: true,
      } as never)

    // The needle is created FIRST: under the old implementation it
    // sorted past the single 200-asset page and search missed it.
    const needle: any = await createAsset({
      title: `RC406 Needle ${suffix}`,
      kind: 'document',
      originalFilename: `needle-${suffix}.pdf`,
      mimeType: 'application/pdf',
    })
    for (let batch = 0; batch < 209; batch += 50) {
      await Promise.all(
        Array.from({ length: Math.min(50, 209 - batch) }, (_, offset) =>
          createAsset({
            title: `RC406 Filler ${suffix} ${batch + offset}`,
            kind: 'image',
            originalFilename: `filler-${suffix}-${batch + offset}.png`,
            mimeType: 'image/png',
          }),
        ),
      )
    }

    const byQuery = await listScopedMediaLibrary(payload, user, {
      siteId,
      q: `needle ${suffix}`,
    })
    expect(byQuery.map((item) => item.id)).toContain(String(needle.id))

    const byKind = await listScopedMediaLibrary(payload, user, { siteId, kind: 'document' })
    expect(byKind.map((item) => item.id)).toContain(String(needle.id))
    expect(byKind.every((item) => item.kind === 'document')).toBe(true)

    const byMime = await listScopedMediaLibrary(payload, user, {
      siteId,
      mimeType: 'application/pdf',
    })
    expect(byMime.map((item) => item.id)).toContain(String(needle.id))

    const byMimePrefix = await listScopedMediaLibrary(payload, user, {
      siteId,
      mimeType: 'application/',
    })
    expect(byMimePrefix.map((item) => item.id)).toContain(String(needle.id))

    const all = await listScopedMediaLibrary(payload, user, { siteId })
    expect(all.length).toBeGreaterThanOrEqual(210)
    expect(all.map((item) => item.id)).toContain(String(needle.id))
  }, 180_000)
})
