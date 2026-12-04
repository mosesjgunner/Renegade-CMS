/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-2 — DAM folder hierarchy over albums (#13).
 *
 * Albums were the DAM's only grouping entity and were flat: assets
 * link to them through the media-assets `collections` relationship.
 * The `parent` relationship on albums (migration
 * 20261204_140000_rc406_media_folders) turns them into folders:
 *
 *   createFolder — an album (kind 'album') with an optional parent.
 *     The parent must belong to the same site; a cross-site parent is
 *     refused. parent === null is exactly the old flat behaviour.
 *   moveFolder — reparent a folder. Refused when the target is the
 *     folder itself or one of its descendants (cycle), and when the
 *     target belongs to another site.
 *   listFolderTree — the site-scoped tree with a direct asset count
 *     per folder (assets whose `collections` include the folder).
 *   deleteFolder — refuses while the folder has child folders or
 *     assigned assets (including its own gallery `items`): the caller
 *     must empty it first. Media is NEVER cascade-deleted.
 *
 * All operations are permission-checked like other DAM writes/reads:
 * content.edit for mutations, content.read for the tree, always in
 * the folder's site scope (assertMediaPermission).
 */
import type { Payload } from 'payload'

import { assertMediaPermission, MediaWorkflowError } from './workflow'

type Doc = Record<string, any>

const relationId = (value: unknown): string =>
  typeof value === 'string' ? value : String((value as Doc | null)?.id ?? '')

export type MediaFolderNode = {
  id: string
  title: string
  slug: string
  siteId: string
  parentId: string | null
  assetCount: number
  children: MediaFolderNode[]
}

const slugify = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'folder'

async function loadFolder(payload: Payload, folderId: string): Promise<Doc> {
  const folder = (await payload
    .findByID({ collection: 'albums', id: folderId, depth: 0, overrideAccess: true } as never)
    .catch(() => null)) as Doc | null
  if (!folder) throw new MediaWorkflowError('Media folder not found.', 404)
  return folder
}

function assertFolderSite(folder: Doc, siteId: string) {
  if (relationId(folder.site) !== siteId)
    throw new MediaWorkflowError('Cross-site media folder access is not allowed.', 403)
}

async function uniqueFolderSlug(payload: Payload, siteId: string, title: string) {
  const base = slugify(title)
  let candidate = base
  for (let attempt = 2; attempt < 100; attempt++) {
    const existing = await payload.find({
      collection: 'albums',
      where: { and: [{ site: { equals: siteId } }, { slug: { equals: candidate } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    } as never)
    if (!existing.docs.length) return candidate
    candidate = `${base}-${attempt}`
  }
  throw new MediaWorkflowError('Could not allocate a unique folder slug.', 409)
}

export async function createFolder(
  payload: Payload,
  user: Doc | null | undefined,
  input: { siteId: string; title: string; parentId?: string | null; publicationId?: string | null },
): Promise<MediaFolderNode> {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.edit')
  const title = (input.title ?? '').trim()
  if (!title) throw new MediaWorkflowError('A folder title is required.')
  if (title.length > 200) throw new MediaWorkflowError('Folder title is too long.')
  let parentId: string | null = null
  if (input.parentId) {
    const parent = await loadFolder(payload, input.parentId)
    if (relationId(parent.site) !== input.siteId)
      throw new MediaWorkflowError('A folder parent must belong to the same site.', 403)
    parentId = String(parent.id)
  }
  const slug = await uniqueFolderSlug(payload, input.siteId, title)
  const created = (await payload.create({
    collection: 'albums',
    data: {
      site: input.siteId,
      ...(input.publicationId ? { publication: input.publicationId } : {}),
      parent: parentId,
      kind: 'album',
      title,
      slug,
      visibility: 'public',
    },
    overrideAccess: true,
  } as never)) as Doc
  return {
    id: String(created.id),
    title: String(created.title ?? title),
    slug: String(created.slug ?? slug),
    siteId: input.siteId,
    parentId,
    assetCount: 0,
    children: [],
  }
}

export async function moveFolder(
  payload: Payload,
  user: Doc | null | undefined,
  input: { siteId: string; folderId: string; newParentId?: string | null },
): Promise<MediaFolderNode> {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.edit')
  const folder = await loadFolder(payload, input.folderId)
  assertFolderSite(folder, input.siteId)
  const newParentId = input.newParentId ? String(input.newParentId) : null
  if (newParentId) {
    if (newParentId === input.folderId)
      throw new MediaWorkflowError('A folder cannot be moved under itself.', 409)
    const parent = await loadFolder(payload, newParentId)
    if (relationId(parent.site) !== input.siteId)
      throw new MediaWorkflowError('A folder parent must belong to the same site.', 403)
    // Cycle check: walk the target's ancestor chain; meeting the
    // folder being moved means the target is the folder itself or one
    // of its descendants.
    const visited = new Set<string>()
    let cursor: Doc | null = parent
    while (cursor) {
      const cursorId = String(cursor.id)
      if (cursorId === input.folderId)
        throw new MediaWorkflowError(
          'A folder cannot be moved under itself or one of its descendants.',
          409,
        )
      if (visited.has(cursorId)) break // pre-existing loop in stored data; stop walking
      visited.add(cursorId)
      const nextId = relationId(cursor.parent)
      cursor = nextId
        ? ((await payload
            .findByID({ collection: 'albums', id: nextId, depth: 0, overrideAccess: true } as never)
            .catch(() => null)) as Doc | null)
        : null
    }
  }
  const updated = (await payload.update({
    collection: 'albums',
    id: input.folderId,
    data: { parent: newParentId },
    overrideAccess: true,
  } as never)) as Doc
  const tree = await listFolderTree(payload, user, { siteId: input.siteId })
  const findNode = (nodes: MediaFolderNode[]): MediaFolderNode | undefined => {
    for (const node of nodes) {
      if (node.id === input.folderId) return node
      const nested = findNode(node.children)
      if (nested) return nested
    }
    return undefined
  }
  return (
    findNode(tree) ?? {
      id: String(updated.id),
      title: String(updated.title ?? ''),
      slug: String(updated.slug ?? ''),
      siteId: input.siteId,
      parentId: newParentId,
      assetCount: 0,
      children: [],
    }
  )
}

export async function listFolderTree(
  payload: Payload,
  user: Doc | null | undefined,
  input: { siteId: string },
): Promise<MediaFolderNode[]> {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.read')
  const folders: Doc[] = []
  for (let page = 1; page <= 50; page++) {
    const result = await payload.find({
      collection: 'albums',
      where: { site: { equals: input.siteId } },
      limit: 200,
      page,
      depth: 0,
      sort: 'title',
      overrideAccess: true,
    } as never)
    folders.push(...(result.docs as unknown as Doc[]))
    if (!result.hasNextPage) break
  }
  const folderIds = new Set(folders.map((folder) => String(folder.id)))
  const assetCounts = new Map<string, number>()
  for (let page = 1; page <= 25; page++) {
    const assets = await payload.find({
      collection: 'media-assets',
      where: { site: { equals: input.siteId } },
      limit: 200,
      page,
      depth: 0,
      overrideAccess: true,
    } as never)
    for (const asset of assets.docs as unknown as Doc[]) {
      const collections = Array.isArray(asset.collections) ? asset.collections : []
      for (const entry of collections) {
        const folderId = relationId(entry)
        if (folderIds.has(folderId)) assetCounts.set(folderId, (assetCounts.get(folderId) ?? 0) + 1)
      }
    }
    if (!assets.hasNextPage) break
  }
  const nodes = new Map<string, MediaFolderNode>()
  for (const folder of folders) {
    const folderId = String(folder.id)
    nodes.set(folderId, {
      id: folderId,
      title: String(folder.title ?? ''),
      slug: String(folder.slug ?? ''),
      siteId: input.siteId,
      parentId: relationId(folder.parent) || null,
      assetCount: assetCounts.get(folderId) ?? 0,
      children: [],
    })
  }
  const roots: MediaFolderNode[] = []
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

export async function deleteFolder(
  payload: Payload,
  user: Doc | null | undefined,
  input: { siteId: string; folderId: string },
): Promise<{ deleted: true; id: string }> {
  await assertMediaPermission(payload, user, { kind: 'site', siteId: input.siteId }, 'content.edit')
  const folder = await loadFolder(payload, input.folderId)
  assertFolderSite(folder, input.siteId)
  const children = await payload.find({
    collection: 'albums',
    where: { parent: { equals: input.folderId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  if (children.docs.length)
    throw new MediaWorkflowError(
      'Folder is not empty: move or delete its child folders before deleting it.',
      409,
    )
  const assigned = await payload.find({
    collection: 'media-assets',
    where: { collections: { equals: input.folderId } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const ownItems = Array.isArray(folder.items) ? folder.items.length : 0
  if (assigned.docs.length || ownItems > 0)
    throw new MediaWorkflowError(
      'Folder is not empty: unassign its media before deleting it. Media is never cascade-deleted.',
      409,
    )
  await payload.delete({ collection: 'albums', id: input.folderId, overrideAccess: true } as never)
  return { deleted: true, id: input.folderId }
}
