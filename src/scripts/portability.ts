import { exportPortableSite } from '../modules/portability/site-export'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getPayload } from 'payload'
import config from '../payload.config'
import {
  createPortableArchive,
  createPortableManifest,
  restorePortableArchive,
  verifyPortableMediaBytes,
  type PortableArchive,
} from '../modules/portability/contracts'
import {
  importPortableManifest,
  preflightPortableManifest,
  assertPortableSiteBoundary,
  type PortabilityCheckpoint,
  type PortableStore,
} from '../modules/portability/workflow'
import { mediaStorage } from '../modules/media/storage'
import { loadConfig } from '../modules/core/config'

const args = process.argv.slice(2)
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const has = (name: string) => args.includes(name)
const command = args[0],
  file = value('--file'),
  key = value('--key'),
  siteId = value(command === 'export' ? '--site-id' : '--target-site-id')
if (!['export', 'import', 'preflight'].includes(command ?? '') || !file || !key)
  throw new Error(
    'Usage: portability <export|import|preflight> --file <archive.json> --key <64-hex-character-key> [--apply] [--checkpoint <file>] [--on-collision <abort|skip>] [--expect-preflight <fingerprint>] [--exclude-personal-data]',
  )
const onCollision = value('--on-collision')
if (onCollision !== undefined && onCollision !== 'abort' && onCollision !== 'skip')
  throw new Error('--on-collision must be abort or skip.')
if (!/^[a-fA-F0-9]{64}$/.test(key))
  throw new Error('--key must be a separately-held 32-byte hex key.')
if (!siteId)
  throw new Error(
    command === 'export'
      ? 'Portable export requires --site-id to enforce a tenant boundary.'
      : 'Portable import requires --target-site-id to enforce a tenant boundary.',
  )
const encryptionKey = Buffer.from(key, 'hex'),
  payload = await getPayload({ config }),
  storage = mediaStorage(loadConfig())
const portabilityPayload = payload as unknown as {
  findByID: (args: Record<string, unknown>) => Promise<unknown>
  update: (args: Record<string, unknown>) => Promise<unknown>
  create: (args: Record<string, unknown>) => Promise<unknown>
}
if (command === 'export') {
  // CE05-01 (owner ruling, Dec 12, 2026): personal data (form
  // submissions + contacts) travels BY DEFAULT. --exclude-personal-data
  // is the owner's explicit uncheck; the report below states the exact
  // counts either way.
  const manifest = await exportPortableSite(payload, siteId, {
    includePersonalData: !has('--exclude-personal-data'),
  })
  await writeFile(
    path.resolve(file),
    `${JSON.stringify(createPortableArchive(manifest, encryptionKey), null, 2)}\n`,
    { mode: 0o600 },
  )
  console.log(
    JSON.stringify(
      {
        state: 'completed',
        records: manifest.records.length,
        file: path.resolve(file),
        personalData: manifest.personalData ?? null,
      },
      null,
      2,
    ),
  )
} else {
  const manifest = restorePortableArchive(
    JSON.parse(await readFile(path.resolve(file), 'utf8')) as PortableArchive,
    encryptionKey,
  )
  const sourceSite = manifest.records.find((record) => record.collection === 'sites')
  if (!sourceSite) throw new Error('Portable archive has no source site.')
  assertPortableSiteBoundary(manifest, sourceSite.id)
  const targetSite = await portabilityPayload
    .findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!targetSite) throw new Error(`Target site was not found: ${siteId}`)
  const remapped = createPortableManifest({
    createdAt: manifest.createdAt,
    records: manifest.records
      .filter((record) => record.collection !== 'sites')
      .map((record) => ({
        ...record,
        data: { ...record.data, ...(record.data.site === sourceSite.id ? { site: siteId } : {}) },
      })),
    media: manifest.media,
  })
  const checkpointFile = path.resolve(value('--checkpoint') ?? `${file}.checkpoint.json`)
  const checkpoint = has('--resume')
    ? (JSON.parse(await readFile(checkpointFile, 'utf8')) as PortabilityCheckpoint)
    : undefined
  // Payload's Postgres adapter assigns record ids itself — a supplied id in
  // create data is not honored — so imported rows live under NEW ids. The
  // store therefore tracks source-id -> actual-id for every row it writes
  // and rewrites reference values in later records through that map before
  // they are written (a foreign key to a source id can never resolve). The
  // source site id is pre-seeded to the target site so every field that
  // references the site is remapped uniformly, not just top-level `site`.
  const idMap = new Map<string, string>([[sourceSite.id, siteId]])
  const repairedSources = new Set<string>()
  // The article family and its revisions reference each other circularly
  // (family.currentRevision -> revision, revision.article -> family), so the
  // family's revision pointers are written as null and restored by
  // repairRelationships once the revision rows exist.
  const deferredPointers = new Map<string, Record<string, unknown>>()
  const uuidToken = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
  const remapReferences = (input: unknown, ownerKey: string): unknown => {
    if (typeof input === 'string') {
      const mapped = idMap.get(input)
      if (mapped && mapped !== input) {
        repairedSources.add(ownerKey)
        return mapped
      }
      // Composite keys embed a record id inside a larger string (the article
      // family key is `content:<content-id>`); rewrite known id tokens too.
      if (input.length >= 36 && uuidToken.test(input)) {
        uuidToken.lastIndex = 0
        return input.replace(uuidToken, (token) => {
          const replacement = idMap.get(token)
          if (replacement && replacement !== token) {
            repairedSources.add(ownerKey)
            return replacement
          }
          return token
        })
      }
      return input
    }
    if (Array.isArray(input)) return input.map((item) => remapReferences(item, ownerKey))
    if (input && typeof input === 'object')
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>).map(([field, item]) => [
          field,
          remapReferences(item, ownerKey),
        ]),
      )
    return input
  }
  // A relationship value can only cross the installation boundary when
  // its target collection is part of this archive: the target
  // installation has no rows for the source's users, media-blobs or any
  // other collection the archive does not carry, so writing the source
  // id verbatim fails the foreign key and loses the whole record.
  // Sever those references (the archive's own records — sites, media,
  // content, referenced members — are remapped through idMap instead).
  const manifestCollections = new Set(manifest.records.map((record) => record.collection))
  const foreignReferenceFields = new Map<string, string[]>()
  const severForeignReferences = (collection: string, data: Record<string, unknown>) => {
    let fields = foreignReferenceFields.get(collection)
    if (!fields) {
      const config = (
        payload.collections as unknown as Record<
          string,
          { config?: { flattenedFields?: Array<Record<string, unknown>> } }
        >
      )[collection]?.config
      fields = (config?.flattenedFields ?? [])
        .filter(
          (field) =>
            (field.type === 'relationship' || field.type === 'upload') &&
            typeof field.relationTo === 'string' &&
            !manifestCollections.has(field.relationTo as string),
        )
        .map((field) => String(field.name))
      foreignReferenceFields.set(collection, fields)
    }
    if (!fields.length) return data
    const out = { ...data }
    for (const name of fields) {
      const value = out[name]
      if (typeof value === 'string') out[name] = null
      else if (Array.isArray(value)) out[name] = value.filter((item) => typeof item !== 'string')
    }
    return out
  }
  // RC2-DEBT-26: a reference can also be unresolvable when its target
  // collection IS in the archive but the specific record is not — the
  // member's profile a space points at, or a revision's creator (a users
  // record, which is never portable). Those source ids survived the
  // remap untouched and reached the database as empty strings in UUID
  // columns, failing the whole record. After remapping, a relationship
  // value is resolvable only when it is an id this import has written
  // (idMap) or a source id of a record this archive carries (a later
  // retry resolves those once their row lands). Anything else is severed
  // to null where the field allows it; a required field keeps its value
  // and fails loudly, as before.
  const manifestSourceIds = new Map<string, Set<string>>()
  for (const record of manifest.records) {
    const set = manifestSourceIds.get(record.collection) ?? new Set<string>()
    set.add(record.id)
    manifestSourceIds.set(record.collection, set)
  }
  const relationshipFields = new Map<
    string,
    Array<{ name: string; relationTo: string; required: boolean }>
  >()
  const severUnresolvableReferences = (collection: string, data: Record<string, unknown>) => {
    let fields = relationshipFields.get(collection)
    if (!fields) {
      const config = (
        payload.collections as unknown as Record<
          string,
          { config?: { flattenedFields?: Array<Record<string, unknown>> } }
        >
      )[collection]?.config
      fields = (config?.flattenedFields ?? [])
        .filter(
          (field) =>
            (field.type === 'relationship' || field.type === 'upload') &&
            typeof field.relationTo === 'string',
        )
        .map((field) => ({
          name: String(field.name),
          relationTo: String(field.relationTo),
          required: field.required === true,
        }))
      relationshipFields.set(collection, fields)
    }
    if (!fields.length) return data
    const writtenIds = new Set(idMap.values())
    const severValue = (field: { relationTo: string; required: boolean }, value: unknown) => {
      if (typeof value !== 'string' || !value) return value
      if (writtenIds.has(value)) return value
      if (manifestSourceIds.get(field.relationTo)?.has(value)) return value
      return field.required ? value : null
    }
    const out = { ...data }
    for (const field of fields) {
      const value = out[field.name]
      if (Array.isArray(value)) {
        out[field.name] = value
          .map((item) => severValue(field, item))
          .filter((item) => item !== null)
      } else if (value !== undefined && value !== null) {
        out[field.name] = severValue(field, value)
      }
    }
    return out
  }
  const findImported = async (collection: string, sourceRecordId: string) =>
    (await portabilityPayload
      .findByID({
        collection,
        id: idMap.get(sourceRecordId) ?? sourceRecordId,
        depth: 0,
        overrideAccess: true,
      })
      .catch(() => null)) as (Record<string, unknown> & { id: unknown }) | null
  const payloadStore: PortableStore = {
    // HARD-06 F6-7: the id a source record was written under, from
    // this store's own source->actual id map, so the import report
    // can state the full remap explicitly.
    writtenId: (_collection, id) => idMap.get(id),
    read: async (collection, id) =>
      collection === 'site-settings' ? null : ((await findImported(collection, id)) as never),
    write: async (collection, id, data) => {
      if (collection === 'site-settings') {
        await payload.updateGlobal({ slug: 'site-settings', data, overrideAccess: true })
        return 'updated'
      }
      let existing = await findImported(collection, id)
      if (existing && existing.site != null && String(existing.site) !== siteId)
        throw new Error(`ID conflict: ${collection}/${id} belongs to another site.`)
      if (collection === 'media-assets') {
        const media = manifest.media.find((entry) => entry.id === id)
        if (!media?.objectData) throw new Error(`Media payload is missing for media-assets/${id}.`)
        const originalLocation = String(data.storageLocation ?? '')
        const filename = originalLocation.split('/').pop()
        if (!filename) throw new Error(`Media storage location is invalid for media-assets/${id}.`)
        const location = `${siteId}/${filename}`
        const mediaBytes = Buffer.from(media.objectData, 'base64')
        // Verify the decoded bytes against the recorded checksum
        // before anything is stored: a mismatch fails this record
        // loudly and leaves no object behind. CE05-02: the verified
        // digest is written onto the restored record, so a restored
        // asset carries a real checksum of its own (the digest the
        // verifier just proved), never a missing one.
        const verifiedChecksum = verifyPortableMediaBytes(media, mediaBytes, data.checksum)
        await storage.put(location, mediaBytes, media.mimeType ?? 'application/octet-stream')
        data = {
          ...data,
          storageLocation: location,
          storageProvider: storage.provider,
          checksum: verifiedChecksum,
        }
      }
      const remappedData = severUnresolvableReferences(
        collection,
        remapReferences(severForeignReferences(collection, data), `${collection}/${id}`) as Record<
          string,
          unknown
        >,
      )
      if ((collection === 'albums' || collection === 'creator-projects') && data.portfolioDraft) {
        const pointers = Object.fromEntries(
          ['portfolioDraft', 'portfolioPublished', 'visibility']
            .filter((field) => data[field] !== undefined)
            .map((field) => [field, data[field]]),
        )
        deferredPointers.set(`${collection}/${id}`, pointers)
        delete remappedData.portfolioDraft
        delete remappedData.portfolioPublished
        if (collection === 'albums') remappedData.visibility = 'private'
      }
      if (collection === 'form-definitions') {
        // A definition and its schema point at each other
        // (definition.activeSchema <-> schema.form) — the same
        // circular pair the article family carries. The schema
        // pointer is written as null and restored by
        // repairRelationships once the schema row exists.
        const pointers: Record<string, unknown> = {}
        if (typeof remappedData.activeSchema === 'string') {
          pointers.activeSchema = remappedData.activeSchema
          remappedData.activeSchema = null
        }
        if (Object.keys(pointers).length) deferredPointers.set(`${collection}/${id}`, pointers)
      }
      if (collection === 'article-family-content') {
        const pointers: Record<string, unknown> = {}
        for (const field of ['currentRevision', 'latestPublishedRevision']) {
          if (typeof remappedData[field] === 'string') {
            pointers[field] = remappedData[field]
            remappedData[field] = null
          }
        }
        if (Object.keys(pointers).length) deferredPointers.set(`${collection}/${id}`, pointers)
      }
      if (!existing && collection === 'revision-records') {
        // The auto-provisioned article family already owns a revision at
        // each sequence (unique on article+sequence); the exported revision
        // adopts that row instead of colliding with it.
        const articleRef = remappedData.article
        const sequence = remappedData.sequence
        if (typeof articleRef === 'string' && typeof sequence === 'number') {
          const found = await payload.find({
            collection: 'revision-records',
            where: {
              article: { equals: articleRef },
              sequence: { equals: sequence },
            },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
          existing = (found.docs[0] as unknown as typeof existing) ?? null
        }
      }
      if (!existing && collection === 'article-family-content') {
        // Creating a published content record auto-provisions its article
        // family (unique on the content relation). The exported family row
        // must adopt that provisioned row, not collide with it.
        const contentRef = remappedData.content
        if (typeof contentRef === 'string') {
          const found = await payload.find({
            collection: 'article-family-content',
            where: { content: { equals: contentRef } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
          existing = (found.docs[0] as unknown as typeof existing) ?? null
        }
      }
      if (existing) {
        const updatedDoc = (await portabilityPayload.update({
          collection,
          id: String(existing.id),
          data: remappedData,
          overrideAccess: true,
        })) as { id: unknown }
        idMap.set(id, String(updatedDoc.id))
        return 'updated'
      }
      const createdDoc = (await portabilityPayload.create({
        collection,
        // The id is passed for collections whose adapter honors it; where
        // the adapter assigns its own id, idMap records the actual one.
        data: { id, ...remappedData },
        overrideAccess: true,
      })) as { id: unknown }
      idMap.set(id, String(createdDoc.id))
      return 'created'
    },
    reconcileMedia: async () => undefined,
    repairRelationships: async () => {
      for (const [ownerKey, pointers] of deferredPointers) {
        const separator = ownerKey.indexOf('/')
        const collection = ownerKey.slice(0, separator),
          sourceRecordId = ownerKey.slice(separator + 1),
          actualId = idMap.get(sourceRecordId)
        if (!actualId) continue
        await portabilityPayload.update({
          collection,
          id: actualId,
          data: remapReferences(pointers, ownerKey) as Record<string, unknown>,
          overrideAccess: true,
        })
        repairedSources.add(ownerKey)
      }
      return repairedSources.size
    },
    // RC4-02 (A04) preflight probe: existing target rows for one
    // collection, site-scoped where the collection carries a site.
    // Read-only; used to classify collisions before any write.
    list: async (collection) => {
      if (collection === 'site-settings') return []
      const collectionConfig = (
        payload.collections as unknown as Record<
          string,
          { config?: { flattenedFields?: Array<Record<string, unknown>> } }
        >
      )[collection]?.config
      if (!collectionConfig) return []
      const hasSite = (collectionConfig.flattenedFields ?? []).some(
        (field) => field.name === 'site',
      )
      const found = await payload.find({
        collection: collection as never,
        ...(hasSite ? { where: { site: { equals: siteId } } } : {}),
        depth: 0,
        pagination: false,
        limit: 0,
        overrideAccess: true,
      })
      return found.docs.map((doc) => {
        const data = doc as unknown as Record<string, unknown> & { id: unknown }
        return { id: String(data.id), data }
      })
    },
  }
  if (command === 'preflight') {
    // Dry-run report only: classify collisions against the target site
    // and write nothing (no checkpoint either).
    const preflight = await preflightPortableManifest(remapped, payloadStore)
    console.log(
      JSON.stringify(
        { state: 'preflight', targetSiteId: siteId, dryRun: true, preflight },
        null,
        2,
      ),
    )
  } else {
    // A live (or --apply-less dry-run) import runs the same preflight
    // inside importPortableManifest and attaches its findings to the
    // report printed below.
    const report = await importPortableManifest(remapped, payloadStore, {
      dryRun: !has('--apply'),
      checkpoint,
      runId: value('--run-id') ?? `portable-${manifest.createdAt}`,
      // HARD-06 F6-6: collision policy for the apply path (default
      // abort — a colliding record is never silently overwritten),
      // and the optional stale-preflight guard: --expect-preflight
      // carries the targetFingerprint of the preflight report the
      // operator decided from; execution refuses before any write
      // when the target state has moved since.
      onCollision: onCollision === 'skip' ? 'skip' : 'abort',
      ...(value('--expect-preflight') ? { expectPreflight: value('--expect-preflight') } : {}),
    })
    // Only an --apply run persists a checkpoint: a dry run wrote
    // nothing, so its checkpoint must never become a resumable file
    // that claims unwritten records are complete. The dry-run report
    // itself is still printed in full below.
    if (has('--apply')) {
      await writeFile(checkpointFile, `${JSON.stringify(report.checkpoint, null, 2)}\n`, {
        mode: 0o600,
      })
    }
    console.log(
      JSON.stringify(
        {
          ...report,
          // CE05-01: the archive's own personal-data statement rides
          // into the import report — what the export carried and what
          // it left behind by the owner's choice — next to the
          // report's per-collection restored counts.
          personalData: manifest.personalData ?? null,
          ...(has('--apply') ? { checkpointFile } : {}),
        },
        null,
        2,
      ),
    )
    if (report.failedRows.length || report.validationErrors.length) process.exitCode = 1
  }
}

await payload.db.destroy?.()
// One-shot operator CLI: Payload initialization leaves background handles
// (pool/queue timers) that otherwise keep the process alive after the work
// is done. Exit explicitly, preserving the failure exit code set above —
// the same pattern as src/scripts/semantic-url-backfill.ts.
process.exit(process.exitCode ?? 0)
