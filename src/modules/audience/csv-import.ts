import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload, type PayloadRequest } from 'payload'
import { transactionPayload } from '../core/transaction-payload'
import { audienceDigest, normalizeEmailAddress } from './contracts'
import {
  MAX_CONTACT_IMPORT_BYTES,
  MAX_CONTACTS_PER_IMPORT,
  type ContactImportResult,
} from './csv-import-contract'

export class ContactImportInputError extends Error {}

export async function readContactImport(request: Request): Promise<unknown> {
  const stream = request.body?.getReader()
  if (!stream) throw new ContactImportInputError('Choose contacts to save.')
  const buffer = new Uint8Array(MAX_CONTACT_IMPORT_BYTES)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await stream.read()
      if (done) break
      if (length + value.byteLength > buffer.length) {
        await stream.cancel().catch(() => undefined)
        throw new ContactImportInputError('Contact batch is too large.')
      }
      buffer.set(value, length)
      length += value.byteLength
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)))
  } catch (cause) {
    if (cause instanceof ContactImportInputError) throw cause
    throw new ContactImportInputError('Invalid contact batch.')
  } finally {
    stream.releaseLock()
  }
}

/** The caller must authorize site scope. This only writes CRM leads, never subscribers or consent. */
export async function saveImportedContacts(
  payload: Payload,
  input: {
    siteId: string
    user: NonNullable<PayloadRequest['user']>
    headers: Headers
    addresses: unknown
  },
): Promise<ContactImportResult> {
  const { siteId, user, headers, addresses } = input
  if (
    !Array.isArray(addresses) ||
    addresses.length < 1 ||
    addresses.length > MAX_CONTACTS_PER_IMPORT
  )
    throw new ContactImportInputError(`Choose 1–${MAX_CONTACTS_PER_IMPORT} contacts to save.`)

  const byHash = new Map<string, string>()
  try {
    for (const value of addresses) {
      if (typeof value !== 'string') throw new Error()
      const email = normalizeEmailAddress(value)
      byHash.set(audienceDigest(email), email)
    }
  } catch {
    throw new ContactImportInputError('A contact has an invalid email address. Nothing was saved.')
  }

  const req = await createLocalReq({ user, req: { headers } }, payload)
  const transactionId = await payload.db.beginTransaction()
  if (transactionId == null) throw new Error('Contact imports require transactional storage.')
  req.transactionID = transactionId

  try {
    // Serialize CSV saves for one site so concurrent replays cannot insert the same lead twice.
    const adapter = payload.db as unknown as {
      sessions: Record<string, { db: { execute(statement: unknown): Promise<unknown> } }>
    }
    await adapter.sessions[transactionId].db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${'crm-csv-import:' + siteId}, 0))`,
    )
    const db = transactionPayload(payload, req)
    const where = { site: { equals: siteId }, emailHash: { in: [...byHash.keys()] } }
    const contacts = await db.find({
      collection: 'contacts',
      where,
      pagination: false,
      depth: 0,
      select: { emailHash: true },
      overrideAccess: false,
    })
    const suppressions = await db.find({
      collection: 'suppressions',
      where,
      pagination: false,
      depth: 0,
      select: { emailHash: true },
      overrideAccess: false,
    })
    const existingHashes = new Set(contacts.docs.map((contact) => contact.emailHash))
    const suppressedHashes = new Set(suppressions.docs.map((suppression) => suppression.emailHash))
    const result = {
      created: 0,
      existing: 0,
      suppressed: 0,
      duplicates: addresses.length - byHash.size,
    }
    for (const [emailHash, email] of byHash) {
      if (suppressedHashes.has(emailHash)) result.suppressed++
      else if (existingHashes.has(emailHash)) result.existing++
      else {
        await db.create({
          collection: 'contacts',
          data: {
            site: siteId,
            email,
            emailHash,
            displayName: email,
            status: 'lead',
            retentionMode: 'permanent',
            retentionHold: 'none',
          },
          overrideAccess: false,
        })
        result.created++
      }
    }
    await payload.db.commitTransaction(transactionId)
    return result
  } catch (cause) {
    await payload.db.rollbackTransaction(transactionId)
    throw cause
  }
}
