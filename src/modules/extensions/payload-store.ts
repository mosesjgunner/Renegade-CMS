/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
import type { ExtensionRecord, ExtensionRecordStore } from './lifecycle'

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
    appliedMigrationVersions: [...record.appliedMigrationVersions],
    installedVersion: record.installedVersion,
    restartRequired: record.restartRequired,
    health: record.health,
    installedAt: record.installedAt,
    updatedVersion: record.updatedVersion,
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
    appliedMigrationVersions: Array.isArray(doc.appliedMigrationVersions)
      ? doc.appliedMigrationVersions
      : [],
    installedVersion: doc.installedVersion ?? null,
    restartRequired: Boolean(doc.restartRequired),
    health: doc.health ?? null,
    installedAt: doc.installedAt ? String(doc.installedAt) : null,
    updatedVersion: doc.updatedVersion ?? null,
  }
}

/** Payload-backed ExtensionRecordStore over the extension-records collection. */
export class PayloadExtensionRecordStore implements ExtensionRecordStore {
  constructor(private readonly payload: any) {}

  async loadAll(): Promise<readonly ExtensionRecord[]> {
    const result = await this.payload.find({
      collection: 'extension-records',
      limit: 200,
      depth: 0,
      overrideAccess: true,
    })
    return (result.docs as any[]).map(docToExtensionRecord)
  }

  async put(record: ExtensionRecord): Promise<void> {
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
  }

  async remove(key: string): Promise<void> {
    await this.payload.delete({
      collection: 'extension-records',
      where: { key: { equals: key } },
      overrideAccess: true,
    })
  }
}
