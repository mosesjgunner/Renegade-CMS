/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
import {
  inProcessExtensionLock,
  type ExtensionRecord,
  type ExtensionRecordStore,
} from './lifecycle'

/** Maps a lifecycle record onto the extension-records collection shape. */
export function extensionRecordToDoc(record: ExtensionRecord): Record<string, unknown> {
  return {
    key: record.manifest.key,
    manifest: record.manifest,
    source: record.source,
    state: record.state,
    diagnostics: [...record.diagnostics],
    permissionsReviewed: [...record.permissionsReviewed],
    grantedPermissions: [...record.grantedPermissions],
    candidateDigest: record.candidateDigest,
    approvedDigest: record.approvedDigest,
    candidateReview: record.candidateReview,
    previousRelease: record.previousRelease,
    reviewedBy: record.reviewedBy,
    reviewedAt: record.reviewedAt,
    generation: record.generation,
    appliedMigrationVersions: [...record.appliedMigrationVersions],
    installedVersion: record.installedVersion,
    restartRequired: record.restartRequired,
    health: record.health,
    installedAt: record.installedAt,
    updatedVersion: record.updatedVersion,
    config: record.config,
    lastExportAt: record.lastExportAt,
  }
}

export function docToExtensionRecord(doc: any): ExtensionRecord {
  return {
    manifest: doc.manifest,
    source: doc.source ?? 'local-deployment',
    state: doc.state,
    diagnostics: Array.isArray(doc.diagnostics) ? doc.diagnostics : [],
    permissionsReviewed: Array.isArray(doc.permissionsReviewed) ? doc.permissionsReviewed : [],
    grantedPermissions: Array.isArray(doc.grantedPermissions) ? doc.grantedPermissions : [],
    // Records persisted before A02 have no digest binding or generation;
    // they hydrate with null/0 and the lifecycle adopts or fences from there.
    candidateDigest: doc.candidateDigest ?? null,
    approvedDigest: doc.approvedDigest ?? null,
    // Records persisted before A06-fix have no candidate review or
    // stashed previous release; they hydrate with neither, and the
    // lifecycle's gates treat both absences as "not recorded".
    candidateReview: doc.candidateReview ?? null,
    previousRelease: doc.previousRelease ?? null,
    reviewedBy: doc.reviewedBy ?? null,
    reviewedAt: doc.reviewedAt ? String(doc.reviewedAt) : null,
    generation: typeof doc.generation === 'number' ? doc.generation : 0,
    appliedMigrationVersions: Array.isArray(doc.appliedMigrationVersions)
      ? doc.appliedMigrationVersions
      : [],
    installedVersion: doc.installedVersion ?? null,
    restartRequired: Boolean(doc.restartRequired),
    health: doc.health ?? null,
    installedAt: doc.installedAt ? String(doc.installedAt) : null,
    updatedVersion: doc.updatedVersion ?? null,
    // Records persisted before A06 have no stored configuration or export
    // stamp; they hydrate with the empty config and no export on record.
    config:
      doc.config && typeof doc.config === 'object' && !Array.isArray(doc.config) ? doc.config : {},
    lastExportAt: doc.lastExportAt ? String(doc.lastExportAt) : null,
  }
}

const isUnregisteredCollectionError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("can't be found")

/** Payload-backed ExtensionRecordStore over the extension-records collection. */
export class PayloadExtensionRecordStore implements ExtensionRecordStore {
  private unavailable: string | null = null

  constructor(private readonly payload: any) {}

  /**
   * The extension-records collection belongs to the optional integrations
   * module: at floor it is not registered and every Payload call throws
   * "collection can't be found" (A00 §8.4). That condition is reported
   * here instead of thrown, so the lifecycle can fail closed.
   */
  unavailableReason(): string | null {
    return this.unavailable
  }

  private markUnavailable(error: unknown): void {
    this.unavailable = `extension-records collection is not registered in this deployment (${error instanceof Error ? error.message : String(error)})`
  }

  async loadAll(): Promise<readonly ExtensionRecord[]> {
    try {
      const result = await this.payload.find({
        collection: 'extension-records',
        limit: 200,
        depth: 0,
        overrideAccess: true,
      })
      this.unavailable = null
      return (result.docs as any[]).map(docToExtensionRecord)
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        return []
      }
      throw error
    }
  }

  async put(record: ExtensionRecord): Promise<void> {
    if (this.unavailable) return
    try {
      const data = extensionRecordToDoc(record)
      const existing = await this.payload.find({
        collection: 'extension-records',
        where: { key: { equals: record.manifest.key } },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const doc = (existing.docs as any[])[0]
      if (doc) {
        await this.payload.update({
          collection: 'extension-records',
          id: doc.id,
          data,
          overrideAccess: true,
        })
      } else {
        await this.payload.create({ collection: 'extension-records', data, overrideAccess: true })
      }
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        return
      }
      throw error
    }
  }

  async remove(key: string): Promise<void> {
    if (this.unavailable) return
    try {
      await this.payload.delete({
        collection: 'extension-records',
        where: { key: { equals: key } },
        overrideAccess: true,
      })
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        return
      }
      throw error
    }
  }

  /**
   * Activation lock on a dedicated pooled connection: a session-level
   * PostgreSQL advisory lock per extension key, so activations serialize
   * across processes, not just within one (A02). Falls back to the
   * process-wide serializer when no pool is reachable (unit harnesses).
   */
  async withKeyLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const pool = this.payload?.db?.pool
    if (!pool || typeof pool.connect !== 'function')
      return inProcessExtensionLock.withLock(key, run)
    const client = await pool.connect()
    const lockName = `extension-activation:${key}`
    try {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [lockName])
      try {
        return await run()
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockName])
      }
    } finally {
      client.release()
    }
  }
}
