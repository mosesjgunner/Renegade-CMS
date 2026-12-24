import { createHash } from 'node:crypto'
import type { Payload, Where } from 'payload'
import {
  createPortableManifest,
  type PortablePersonalDataReport,
  type PortableRecord,
} from './contracts'
import { PORTABLE_COLLECTIONS } from './workflow'
import { loadConfig } from '../core/config'
import { mediaStorage } from '../media/storage'
import { mediaStorageKey } from '../media/workflow'
import { stockTransferIssue } from '../media/stock-media-contract'

/**
 * CE05-01 (owner ruling, Dec 12, 2026): personal data travels BY
 * DEFAULT. `form-submissions` and `contacts` are exported with the
 * site unless the owner explicitly opts out (`includePersonalData:
 * false` — the CLI's `--exclude-personal-data` uncheck). Form
 * definitions and schemas always travel: they are the site's own
 * structure. Either way the manifest states the exact counts, so
 * nothing is silent in either direction.
 */
const PERSONAL_DATA_COLLECTIONS = ['form-submissions', 'contacts'] as const

/** Content portability: direct site records and referenced publishing history.
 * Global identities and unrelated tenants are never exported by scanning them.
 */
export async function exportPortableSite(
  payload: Payload,
  siteId: string,
  options: { includePersonalData?: boolean } = {},
) {
  const includePersonalData = options.includePersonalData ?? true
  const records: PortableRecord[] = []
  const add = (collection: string, docs: unknown[]) => {
    for (const doc of docs) {
      const { id, createdAt, updatedAt, ...data } = doc as Record<string, unknown>
      records.push({
        collection,
        id: String(id),
        data: {
          ...data,
          _portableTimestamps: { createdAt, updatedAt },
        },
      })
    }
  }
  add('sites', [
    await payload.findByID({ collection: 'sites', id: siteId, depth: 0, overrideAccess: true }),
  ])
  const omitted: string[] = []
  const related: Record<string, string> = {
    'article-family-content': 'content.site',
    'revision-records': 'article.content.site',
    'media-usages': 'asset.site',
    // Form schemas carry no site field of their own; they belong to a
    // site through their form definition.
    'form-schemas': 'form.site',
  }
  const findDocs = async (collection: string, where: Where) =>
    (
      await payload.find({
        collection: collection as never,
        where,
        depth: 0,
        pagination: false,
        limit: 0,
        overrideAccess: true,
      })
    ).docs
  const query = async (collection: string, where: Where) => {
    add(collection, await findDocs(collection, where))
  }
  const excludedByChoice: Record<(typeof PERSONAL_DATA_COLLECTIONS)[number], number> = {
    'form-submissions': 0,
    contacts: 0,
  }
  for (const collection of PORTABLE_COLLECTIONS) {
    if (collection === 'sites') continue
    const config = payload.collections[collection as keyof typeof payload.collections]?.config
    if (!config) {
      omitted.push(collection)
      continue
    }
    const hasSite = config.flattenedFields.some((field) => 'name' in field && field.name === 'site')
    const sitePath = hasSite ? 'site' : related[collection]
    if (!sitePath) {
      omitted.push(collection)
      continue
    }
    if (
      !includePersonalData &&
      (PERSONAL_DATA_COLLECTIONS as readonly string[]).includes(collection)
    ) {
      // The owner's uncheck: count exactly what is being left behind
      // (through the same read the export itself would have used) and
      // carry none of it.
      excludedByChoice[collection as (typeof PERSONAL_DATA_COLLECTIONS)[number]] = (
        await findDocs(collection, { [sitePath]: { equals: siteId } })
      ).length
      continue
    }
    await query(collection, { [sitePath]: { equals: siteId } })
  }
  const authorIds = new Set(
    records
      .filter((record) => record.collection === 'content')
      .flatMap((record) => (record.data.authors as { author: string }[] | undefined) ?? [])
      .map((row) => row.author),
  )
  if (authorIds.size) await query('authors', { id: { in: [...authorIds] } })
  // Owner references point at member records, which carry no site field
  // and are therefore never reached by the site scan above. They are
  // pulled by reference exactly like authors: a media or content record
  // whose owner member is missing from the archive can never be
  // restored into another installation (the owner foreign key has no
  // target there), so the referenced owners are part of the site bundle.
  const ownerIds = new Set(
    records
      .map((record) => record.data.owner)
      .filter((owner): owner is string => typeof owner === 'string' && owner.length > 0),
  )
  if (ownerIds.size) await query('members', { id: { in: [...ownerIds] } })
  // Spaces point at that member's profile (RC2-DEBT-01: the profile is
  // the canonical record; a space carries no member field of its own),
  // and neither profiles nor members carry a site field — the site scan
  // never reaches them, and the owner pull above only covers members
  // some record owns. A space whose profile is missing from the archive
  // can never import (RC2-DEBT-26: the whole member-space-post chain
  // failed on the unresolvable profile reference), so pull the profiles
  // by reference and then the members those profiles point at, exactly
  // like authors and owners.
  const spaceRecords = records.filter((record) => record.collection === 'spaces')
  const spaceProfileIds = new Set(
    spaceRecords
      .map((record) => record.data.profile)
      .filter((profile): profile is string => typeof profile === 'string' && profile.length > 0),
  )
  if (spaceProfileIds.size) await query('profiles', { id: { in: [...spaceProfileIds] } })
  const spaceMemberIds = new Set(
    records
      .filter((record) => record.collection === 'profiles' && spaceProfileIds.has(record.id))
      .map((record) => record.data.member)
      .filter((member): member is string => typeof member === 'string' && member.length > 0),
  )
  const exportedMemberIds = new Set(
    records.filter((record) => record.collection === 'members').map((record) => record.id),
  )
  const missingSpaceMembers = [...spaceMemberIds].filter((id) => !exportedMemberIds.has(id))
  if (missingSpaceMembers.length) await query('members', { id: { in: missingSpaceMembers } })
  // A transferable site archive cannot include restricted stock originals. Fail
  // before any blob is read rather than creating a broken or unlawful archive.
  for (const record of records.filter((entry) => entry.collection === 'media-assets')) {
    const issue = stockTransferIssue(record.data)
    if (issue) throw new Error(`Media asset ${record.id}: ${issue}`)
  }
  const storage = mediaStorage(loadConfig())
  const media = await Promise.all(
    records
      .filter((record) => record.collection === 'media-assets')
      .map(async (record) => {
        const key = await mediaStorageKey(payload, record.data)
        const bytes = key ? await storage.get(key) : undefined
        if (!bytes) throw new Error(`Original media bytes missing: media-assets/${record.id}`)
        // CE05-02: assets installed before the installer recorded a
        // checksum carry none on their record; the manifest must
        // still name the bytes' real checksum (computed here, from
        // the bytes themselves) or import byte-verification has
        // nothing truthful to verify against.
        const recorded = typeof record.data.checksum === 'string' ? record.data.checksum : ''
        const originalChecksum = /^[a-f0-9]{64}$/i.test(recorded.replace(/^sha256:/, ''))
          ? recorded
          : `sha256:${createHash('sha256').update(bytes).digest('hex')}`
        return {
          id: record.id,
          originalChecksum,
          derivativeChecksums: [],
          encryptedBlobChecksum: null,
          objectData: Buffer.from(bytes).toString('base64'),
          mimeType: String(record.data.mimeType),
        }
      }),
  )
  const countOf = (collection: string) =>
    records.filter((record) => record.collection === collection).length
  const personalData: PortablePersonalDataReport = {
    included: includePersonalData,
    exported: {
      'form-definitions': countOf('form-definitions'),
      'form-schemas': countOf('form-schemas'),
      'form-submissions': countOf('form-submissions'),
      contacts: countOf('contacts'),
    },
    excludedByChoice,
  }
  const manifest = createPortableManifest({
    createdAt: new Date().toISOString(),
    records,
    media,
    personalData,
  })
  return {
    ...manifest,
    transferNotes: [
      ...manifest.transferNotes,
      'Content export includes original media bytes; derivative objects must be regenerated.',
      includePersonalData
        ? `Personal data included (owner ruling, Dec 12 2026 — travels by default): ${personalData.exported['form-submissions']} form submissions and ${personalData.exported.contacts} contacts travel with this archive; ${personalData.exported['form-definitions']} form definitions and ${personalData.exported['form-schemas']} form schemas always travel.`
        : `Personal data excluded at export by the owner's choice: ${excludedByChoice['form-submissions']} form submissions and ${excludedByChoice.contacts} contacts were left behind and are NOT in this archive; ${personalData.exported['form-definitions']} form definitions and ${personalData.exported['form-schemas']} form schemas travel.`,
      `Global, unregistered or unsupported collections omitted: ${omitted.filter((name) => name !== 'authors' && !(name === 'members' && ownerIds.size)).join(', ')}.`,
      'This archive is content portability, not a complete installation backup.',
    ],
  }
}
