import type { PortableManifest, PortableRecord } from './contracts'
import { checksum } from './contracts'
import type { PortableStore } from './workflow'

/**
 * RC4-02 (audit A04) import-collision preflight.
 *
 * Read-only analysis of a portable manifest against a target store: every
 * collision is named BEFORE any write, and the records that would cascade
 * off a collision (the dependent set) are named with it. This module is
 * policy-neutral machinery: it detects and reports, it never decides.
 * Whether a collision is skipped, renamed or overwritten by default is
 * owner call #3 (UNDECIDED); the `options` on each finding only record
 * which resolutions the store/importer could support for that class.
 *
 * The unique-key table below is derived from the Payload collections in
 * src/collections/ (field-level `unique: true` and collection `indexes`
 * with `unique: true`), restricted to the portable collections:
 *
 * - sites: slug globally unique (Sites.ts).
 * - members: email globally unique (Identity.ts).
 * - profiles: handle globally unique; member relationship unique.
 * - spaces: (site, profile) and (site, canonicalPath) unique.
 * - authors: slug globally unique; member relationship unique.
 * - publications: (site, slug) unique.
 * - relationships: pairKey globally unique (derived from the pair).
 * - page-layouts: (site, path) unique.
 * - sections: (site, publication, slug) unique.
 * - categories: (site, publication, parent, slug) unique.
 * - tags: (site, publication, slug) unique (simpleTaxonomy).
 * - taxonomy-redirects: fromPath globally unique.
 * - public-redirects: (site, fromPath) unique.
 * - content: (publication, slug) unique; (site, canonicalPath) is a
 *   NON-unique index, so canonicalPath alone cannot collide at the DB.
 * - article-family-content: content relationship unique; articleKey
 *   globally unique (derived `content:<id>`).
 * - revision-records: (article, sequence) unique.
 * - events: (publication, slug) and (site, canonicalPath) unique.
 * - timelines: (publication, slug) and (site, canonicalPath) unique.
 * - timeline-memberships: membershipKey globally unique (derived
 *   `<timeline>:<event>`).
 * - sources: url globally unique.
 * - albums: (publication, slug) and (site, canonicalPath) unique.
 * - media-usages: usageKey globally unique (derived).
 * - forums: (site, parent, slug) unique.
 * - discussions: (site, canonicalPath) unique.
 * - discussion-posts: (discussion, permalink) unique.
 * - calendar-entries: canonicalPath globally unique.
 * - products: (site, slug) and (site, canonicalPath) unique.
 * - creator-projects: (site, canonicalPath) unique.
 * - form-definitions: publicPath globally unique (Audience.ts).
 * - form-schemas: (form, version) unique index (Audience.ts).
 *
 * Checked and deliberately NOT in the table (no DB unique constraint):
 * - contacts: email is a plain index, not unique (Audience.ts).
 * - form-submissions: idempotencyKey is a plain index, not unique.
 *
 * Checked and deliberately NOT in the table (no DB unique constraint):
 * - brands: no unique field or index.
 * - forum-sections: slug is validated but carries no unique index
 *   (only its child `forums` collection is slug-scoped).
 * - media-assets: checksum is NOT unique on media-assets (the
 *   (site, checksum) unique index lives on media-blobs, which is not a
 *   portable collection), and storageLocation is not unique either.
 * - product-variants / product-categories / inventory-items: named in
 *   PORTABLE_COLLECTIONS but not registered Payload collections
 *   (site-export omits unregistered collections), so they have no schema
 *   constraints to collide with.
 * - site-settings: a global singleton, not a collection.
 */
export type PortableUniqueKey = {
  /** Fields whose combined values form one unique constraint. */
  fields: readonly string[]
  /** True when the constraint includes a slug field (rename is meaningful). */
  slug: boolean
}
const key = (fields: readonly string[], slug = false): PortableUniqueKey => ({ fields, slug })
export const PORTABLE_UNIQUE_KEYS: Readonly<Record<string, readonly PortableUniqueKey[]>> = {
  sites: [key(['slug'], true)],
  members: [key(['email'])],
  profiles: [key(['handle'], true), key(['member'])],
  spaces: [key(['site', 'profile']), key(['site', 'canonicalPath'])],
  authors: [key(['slug'], true), key(['member'])],
  publications: [key(['site', 'slug'], true)],
  relationships: [key(['pairKey'])],
  'page-layouts': [key(['site', 'path'])],
  sections: [key(['site', 'publication', 'slug'], true)],
  categories: [key(['site', 'publication', 'parent', 'slug'], true)],
  tags: [key(['site', 'publication', 'slug'], true)],
  'taxonomy-redirects': [key(['fromPath'])],
  'public-redirects': [key(['site', 'fromPath'])],
  content: [key(['publication', 'slug'], true)],
  'article-family-content': [key(['content']), key(['articleKey'])],
  'revision-records': [key(['article', 'sequence'])],
  events: [key(['publication', 'slug'], true), key(['site', 'canonicalPath'])],
  timelines: [key(['publication', 'slug'], true), key(['site', 'canonicalPath'])],
  'timeline-memberships': [key(['membershipKey'])],
  sources: [key(['url'])],
  albums: [key(['publication', 'slug'], true), key(['site', 'canonicalPath'])],
  'media-usages': [key(['usageKey'])],
  forums: [key(['site', 'parent', 'slug'], true)],
  discussions: [key(['site', 'canonicalPath'])],
  'discussion-posts': [key(['discussion', 'permalink'])],
  'calendar-entries': [key(['canonicalPath'])],
  products: [key(['site', 'slug'], true), key(['site', 'canonicalPath'])],
  'creator-projects': [key(['site', 'canonicalPath'])],
  'form-definitions': [key(['publicPath'], true)],
  'form-schemas': [key(['form', 'version'])],
}

export type CollisionClass =
  | 'slug-collision'
  | 'unique-key-collision'
  | 'identity-collision'
  | 'identity-identical'
  | 'intra-manifest-collision'
export type CollisionOption = 'skip' | 'rename' | 'overwrite'
export type PortableCollisionFinding = {
  /** Portable collection of the incoming record. */
  collection: string
  /** `<collection>/<source id>` of the incoming record. */
  sourceId: string
  class: CollisionClass
  /** Human-readable key, e.g. `slug="news" site="site-1"`. */
  key: string
  /** Id of the existing record holding the key (target id), the incoming
   * record's own source key for intra-manifest collisions, or null. */
  heldBy: string | null
  /** Source keys of manifest records that depend on this record and are
   * therefore exposed to its collision (the cascade set). */
  dependents: readonly string[]
  /** Resolutions the store/importer could support for this class. Data
   * only — no policy is enacted here. */
  options: readonly CollisionOption[]
  /** Named, operator-readable description of the collision. */
  message: string
}
export type PortablePreflightReport = {
  findings: readonly PortableCollisionFinding[]
  /** Cascade set: source key -> named blocked-by message for every
   * manifest record whose dependency carries a root collision. */
  blockedBy: Readonly<Record<string, string>>
  /** Root collision records: source key -> their finding message. */
  collisions: Readonly<Record<string, string>>
  /**
   * HARD-06 F6-6: fingerprint of the target state this preflight
   * observed — sha256 over the sorted `collection/id/checksum(data)`
   * entries for every target row the list/read probes returned. An
   * `--apply` run that is handed this fingerprint via
   * `--expect-preflight` recomputes it and refuses before any write
   * when the target moved since the report was produced.
   */
  targetFingerprint: string
}

const sourceKey = (record: PortableRecord) => `${record.collection}/${record.id}`
/** Relationship values arrive as raw ids or (from Payload depth>0) objects. */
const scalar = (value: unknown): string | null => {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (value && typeof value === 'object' && 'id' in value)
    return scalar((value as { id: unknown }).id)
  return null
}
const keyTuple = (
  data: Record<string, unknown>,
  fields: readonly string[],
  translate: (value: string) => string,
): string | null => {
  const parts: string[] = []
  for (const field of fields) {
    const value = scalar(data[field])
    // Postgres unique indexes treat NULL as distinct: a record missing a
    // key field cannot collide on that constraint.
    if (value === null || value === '') return null
    parts.push(`${field}=${JSON.stringify(translate(value))}`)
  }
  return parts.join(' ')
}
/** Every string in a record's data that names another manifest record is a
 * dependency edge (references are stored as raw source ids in a manifest). */
const dependencyEdges = (manifest: PortableManifest): Map<string, Set<string>> => {
  const byId = new Map<string, string>()
  for (const record of manifest.records) byId.set(record.id, sourceKey(record))
  const edges = new Map<string, Set<string>>()
  const visit = (record: PortableRecord, value: unknown, owner: string) => {
    if (typeof value === 'string') {
      const target = byId.get(value)
      if (target && target !== owner) {
        const set = edges.get(owner) ?? new Set<string>()
        set.add(target)
        edges.set(owner, set)
      }
      return
    }
    if (Array.isArray(value)) for (const item of value) visit(record, item, owner)
    else if (value && typeof value === 'object')
      for (const item of Object.values(value)) visit(record, item, owner)
  }
  for (const record of manifest.records) visit(record, record.data, sourceKey(record))
  return edges
}
const transitiveDependents = (root: string, edges: Map<string, Set<string>>): string[] => {
  // Reverse the edges: dependents of X are records that (transitively)
  // hold an edge TO X.
  const reverse = new Map<string, Set<string>>()
  for (const [from, targets] of edges)
    for (const target of targets) {
      const set = reverse.get(target) ?? new Set<string>()
      set.add(from)
      reverse.set(target, set)
    }
  const found = new Set<string>()
  const queue = [root]
  while (queue.length) {
    const current = queue.pop() as string
    for (const dependent of reverse.get(current) ?? []) {
      if (dependent === root || found.has(dependent)) continue
      found.add(dependent)
      queue.push(dependent)
    }
  }
  return [...found].sort()
}
const optionsFor = (collisionClass: CollisionClass, slug: boolean): readonly CollisionOption[] => {
  switch (collisionClass) {
    case 'slug-collision':
      return ['skip', 'rename', 'overwrite']
    case 'identity-collision':
      return ['skip', 'overwrite']
    case 'identity-identical':
      return ['skip']
    case 'intra-manifest-collision':
      return slug ? ['skip', 'rename'] : ['skip']
    case 'unique-key-collision':
      return ['skip', 'overwrite']
  }
}

/**
 * Read-only preflight: probes the target store (never writes) and classifies
 * every collision the importers can actually hit. Stores without the
 * optional `list` probe still get identity classification via `read`;
 * unique-key classification requires `list`.
 */
export async function preflightPortableManifest(
  manifest: PortableManifest,
  store: PortableStore,
): Promise<PortablePreflightReport> {
  const findings: PortableCollisionFinding[] = []
  const records = [...manifest.records]
  // F6-6 target fingerprint inputs: every target row the probes below
  // observe, as `collection/id/checksum(data)`. Collected from both
  // the list probe (whole collections) and the identity read probe
  // (rows that already carry a manifest record's id).
  const fingerprintEntries = new Set<string>()
  const noteTargetRow = (collection: string, id: string, data: Record<string, unknown>) =>
    fingerprintEntries.add(`${collection}/${id}/${checksum(data)}`)
  // Existing target state, listed once per collection that needs it.
  const existingByCollection = new Map<
    string,
    Array<{ id: string; data: Record<string, unknown> }>
  >()
  for (const collection of new Set(records.map((record) => record.collection))) {
    if (!store.list) break
    try {
      const listed = [...(await store.list(collection))]
      existingByCollection.set(collection, listed)
      for (const row of listed) noteTargetRow(collection, row.id, row.data)
    } catch {
      // A failed probe must never change import behaviour: the collection
      // is simply left unclassified for unique keys.
      existingByCollection.set(collection, [])
    }
  }
  // Scope translation: when a scope field references a manifest record that
  // itself collides, the existing holder's id is what the target rows carry
  // (e.g. a content record scoped by a colliding publication must be
  // compared against rows scoped by the EXISTING publication's id).
  const heldBySourceKey = new Map<string, string>()
  const bySourceId = new Map(manifest.records.map((record) => [record.id, sourceKey(record)]))
  const translate = (value: string): string => {
    const owner = bySourceId.get(value)
    return (owner && heldBySourceKey.get(owner)) || value
  }
  const addFinding = (
    finding: Omit<PortableCollisionFinding, 'dependents' | 'message'> & { detail: string },
  ) => {
    const existing = findings.find(
      (candidate) =>
        candidate.sourceId === finding.sourceId &&
        candidate.class === finding.class &&
        candidate.key === finding.key,
    )
    if (existing) return existing
    const created: PortableCollisionFinding = {
      collection: finding.collection,
      sourceId: finding.sourceId,
      class: finding.class,
      key: finding.key,
      heldBy: finding.heldBy,
      dependents: [],
      options: finding.options,
      message: finding.detail,
    }
    findings.push(created)
    return created
  }
  // Passes: scope translation can reveal a child collision only after its
  // parent's collision is known, and same-collection parents (categories)
  // can arrive in any order, so iterate until stable (bounded).
  for (let pass = 0; pass < 4; pass++) {
    const before = findings.length
    for (const record of records) {
      const specs = PORTABLE_UNIQUE_KEYS[record.collection] ?? []
      const existing = existingByCollection.get(record.collection) ?? []
      for (const spec of specs) {
        const tuple = keyTuple(record.data, spec.fields, translate)
        if (!tuple) continue
        const holder = existing.find(
          (candidate) =>
            candidate.id !== record.id &&
            keyTuple(candidate.data, spec.fields, (value) => value) === tuple,
        )
        if (holder) {
          heldBySourceKey.set(sourceKey(record), holder.id)
          const collisionClass = spec.slug ? 'slug-collision' : 'unique-key-collision'
          addFinding({
            collection: record.collection,
            sourceId: sourceKey(record),
            class: collisionClass,
            key: tuple,
            heldBy: holder.id,
            options: optionsFor(collisionClass, spec.slug),
            detail:
              `${collisionClass}: ${sourceKey(record)} ${tuple} ` +
              `is already held by existing ${record.collection}/${holder.id}`,
          })
        }
      }
    }
    if (findings.length === before) break
  }
  // Intra-manifest collisions: two incoming records claiming one key (or
  // one identity). The later record in manifest order is the collider.
  const claimed = new Map<string, PortableRecord>()
  for (const record of records) {
    const identityClaim = `${record.collection}/id=${JSON.stringify(record.id)}`
    const priorIdentity = claimed.get(identityClaim)
    if (priorIdentity && priorIdentity !== record) {
      addFinding({
        collection: record.collection,
        sourceId: sourceKey(record),
        class: 'intra-manifest-collision',
        key: `id=${JSON.stringify(record.id)}`,
        heldBy: sourceKey(priorIdentity),
        options: optionsFor('intra-manifest-collision', false),
        detail:
          `intra-manifest-collision: ${sourceKey(record)} duplicates the identity of ` +
          `${sourceKey(priorIdentity)} inside the same manifest`,
      })
    } else claimed.set(identityClaim, record)
    for (const spec of PORTABLE_UNIQUE_KEYS[record.collection] ?? []) {
      const tuple = keyTuple(record.data, spec.fields, (value) => value)
      if (!tuple) continue
      const claimKey = `${record.collection}/${tuple}`
      const prior = claimed.get(claimKey)
      if (prior && prior !== record) {
        addFinding({
          collection: record.collection,
          sourceId: sourceKey(record),
          class: 'intra-manifest-collision',
          key: tuple,
          heldBy: sourceKey(prior),
          options: optionsFor('intra-manifest-collision', spec.slug),
          detail:
            `intra-manifest-collision: ${sourceKey(record)} and ${sourceKey(prior)} ` +
            `both claim ${tuple} in ${record.collection}`,
        })
      } else claimed.set(claimKey, record)
    }
  }
  // Identity: the target id already exists. Identical content is a
  // would-skip/no-op; different content is a would-update collision.
  for (const record of records) {
    let existing: Record<string, unknown> | null = null
    try {
      existing = await store.read(record.collection, record.id)
    } catch {
      existing = null
    }
    if (!existing) continue
    noteTargetRow(record.collection, record.id, existing)
    const subset = Object.fromEntries(
      Object.keys(record.data).map((field) => [field, existing?.[field]]),
    )
    const identical = checksum(subset) === checksum(record.data)
    const collisionClass = identical ? 'identity-identical' : 'identity-collision'
    addFinding({
      collection: record.collection,
      sourceId: sourceKey(record),
      class: collisionClass,
      key: `id=${JSON.stringify(record.id)}`,
      heldBy: record.id,
      options: optionsFor(collisionClass, false),
      detail: identical
        ? `identity-identical: ${sourceKey(record)} already exists on the target with identical content (would-skip)`
        : `identity-collision: ${sourceKey(record)} already exists on the target with different content (would-update)`,
    })
  }
  // Cascade set: every record that transitively depends on a record with a
  // root collision (identity-identical is a no-op, not a collision).
  const edges = dependencyEdges(manifest)
  const rootFindings = findings.filter((finding) => finding.class !== 'identity-identical')
  const blockedBy: Record<string, string> = {}
  const collisions: Record<string, string> = {}
  for (const finding of rootFindings) {
    collisions[finding.sourceId] = finding.message
    const dependents = transitiveDependents(finding.sourceId, edges).filter(
      (dependent) => !rootFindings.some((root) => root.sourceId === dependent),
    )
    ;(finding as { dependents: readonly string[] }).dependents = dependents
    for (const dependent of dependents) {
      if (!blockedBy[dependent])
        blockedBy[dependent] =
          `blocked-by-collision: ${finding.sourceId} ${finding.key} ` +
          `is already held by existing ${finding.collection}/${finding.heldBy ?? 'unknown'}`
    }
  }
  return {
    findings,
    blockedBy,
    collisions,
    targetFingerprint: checksum([...fingerprintEntries].sort()),
  }
}
