import type { Payload } from 'payload'

import { validatePublicPath } from './semantic-url'

/**
 * Semantic-path availability assertion — a leaf module (V1-PERF-02, R4).
 *
 * Extracted verbatim from `semantic-url-service.ts` so that
 * `src/modules/editorial/hierarchy.ts` can assert record paths without
 * importing the whole semantic-url service (which closes the
 * editorial/public hierarchy import cycle through discovery/hierarchy).
 * This module depends only on `./semantic-url` (a leaf) and the Payload
 * type; `semantic-url-service.ts` re-exports both functions so existing
 * callers are unchanged.
 */

export async function assertSemanticPathAvailable(input: {
  payload: Payload
  collection: string
  id?: string
  siteId: string
  path: string
}): Promise<void> {
  const path = validatePublicPath(input.path)
  if (!input.siteId) throw new Error('A site is required before assigning a public path.')
  const collections = [
    'content',
    'events',
    'timelines',
    'albums',
    'creator-projects',
    'books',
    'products',
    'discussions',
    'forums',
    'podcast-shows',
    'podcast-episodes',
    'videos',
    'topics',
    'categories',
    'sections',
  ]
  const collision = await Promise.all(
    collections.map(async (collection) => {
      try {
        const result = await input.payload.find({
          collection,
          where: { and: [{ site: { equals: input.siteId } }, { canonicalPath: { equals: path } }] },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        } as never)
        const row = result.docs[0] as unknown as { id?: unknown } | undefined
        return row && !(collection === input.collection && String(row.id) === input.id)
          ? collection
          : null
      } catch {
        return null
      }
    }),
  ).then((values) => values.find(Boolean))
  if (collision) throw new Error(`The path ${path} is already used by ${collision}.`)
  const [layout, redirect, form] = await Promise.all([
    input.payload
      .find({
        collection: 'page-layouts',
        where: { and: [{ site: { equals: input.siteId } }, { path: { equals: path } }] },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      .then((result) => result.docs.length > 0)
      .catch(() => false),
    input.payload
      .find({
        collection: 'public-redirects',
        where: {
          and: [
            { site: { equals: input.siteId } },
            { fromPath: { equals: path } },
            { enabled: { equals: true } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      .then((result) => result.docs.length > 0)
      .catch(() => false),
    input.payload
      .find({
        collection: 'form-definitions',
        where: { and: [{ site: { equals: input.siteId } }, { publicPath: { equals: path } }] },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      } as never)
      .then((result) => result.docs.length > 0)
      .catch(() => false),
  ])
  if (layout) throw new Error(`The path ${path} is already used by a page layout.`)
  if (redirect) throw new Error(`The path ${path} is reserved by an existing redirect.`)
  if (form) throw new Error(`The path ${path} is already used by a public form.`)
}

export async function assertRecordSemanticPath(input: {
  payload: Payload
  collection: string
  data?: Record<string, unknown> | null
  originalDoc?: Record<string, unknown> | null
}): Promise<void> {
  const relationId = (value: unknown) =>
    typeof value === 'string'
      ? value
      : value && typeof value === 'object' && 'id' in value
        ? String((value as { id: unknown }).id)
        : ''
  const siteId = relationId(input.data?.site ?? input.originalDoc?.site)
  const path = String(input.data?.canonicalPath ?? input.originalDoc?.canonicalPath ?? '')
  if (!siteId || !path) return
  await assertSemanticPathAvailable({
    payload: input.payload,
    collection: input.collection,
    id: String(input.originalDoc?.id ?? ''),
    siteId,
    path,
  })
}
