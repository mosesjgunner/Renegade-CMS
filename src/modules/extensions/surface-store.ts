/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A07: Payload-backed stores for surface placements and
 * scoped custom records, mirroring the A02 lifecycle store pattern.
 * Both collections belong to the optional integrations module: at
 * floor they are unregistered and every Payload call throws
 * "collection can't be found" — that condition is reported via
 * unavailableReason() so the surface service fails closed (503)
 * instead of throwing or, worse, reporting empty state as truth.
 */
import type {
  CustomRecord,
  CustomRecordStore,
  SurfacePlacement,
  SurfacePlacementStore,
} from './surfaces'

const isUnregisteredCollectionError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes("can't be found")

abstract class PayloadStoreBase {
  protected unavailable: string | null = null

  constructor(
    protected readonly payload: any,
    protected readonly collection: string,
  ) {}

  unavailableReason(): string | null {
    return this.unavailable
  }

  protected markUnavailable(error: unknown): void {
    this.unavailable = `${this.collection} collection is not registered in this deployment (${error instanceof Error ? error.message : String(error)})`
  }

  protected async findAll(): Promise<any[]> {
    try {
      const result = await this.payload.find({
        collection: this.collection,
        limit: 500,
        depth: 0,
        overrideAccess: true,
      })
      this.unavailable = null
      return result.docs as any[]
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        return []
      }
      throw error
    }
  }

  protected async upsert(data: Record<string, unknown>, existingId: string | null): Promise<any> {
    try {
      if (existingId) {
        return await this.payload.update({
          collection: this.collection,
          id: existingId,
          data,
          depth: 0,
          overrideAccess: true,
        })
      }
      return await this.payload.create({
        collection: this.collection,
        data,
        depth: 0,
        overrideAccess: true,
      })
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        throw new Error(this.unavailable ?? 'Surface store unavailable.')
      }
      throw error
    }
  }

  protected async removeById(id: string): Promise<void> {
    try {
      await this.payload.delete({
        collection: this.collection,
        id,
        overrideAccess: true,
      })
    } catch (error) {
      if (isUnregisteredCollectionError(error)) {
        this.markUnavailable(error)
        throw new Error(this.unavailable ?? 'Surface store unavailable.')
      }
      throw error
    }
  }
}

/* ------------------------------------------------------------------ */
/* Placements                                                          */
/* ------------------------------------------------------------------ */

export function placementToDoc(placement: SurfacePlacement): Record<string, unknown> {
  return {
    slot: placement.slot,
    themeSlot: placement.themeSlot,
    contributionId: placement.contributionId,
    plugin: placement.plugin,
    siteId: placement.siteId,
    props: placement.props,
    propsVersion: placement.propsVersion,
    status: placement.status,
    position: placement.position,
  }
}

export function docToPlacement(doc: any): SurfacePlacement {
  return {
    id: String(doc.id),
    slot: doc.slot,
    themeSlot: doc.themeSlot ?? null,
    contributionId: String(doc.contributionId),
    plugin: String(doc.plugin ?? ''),
    siteId: doc.siteId ?? null,
    props: doc.props && typeof doc.props === 'object' && !Array.isArray(doc.props) ? doc.props : {},
    propsVersion: typeof doc.propsVersion === 'number' ? doc.propsVersion : 1,
    status: doc.status === 'published' ? 'published' : 'draft',
    position: typeof doc.position === 'number' ? doc.position : 0,
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}

export class PayloadSurfacePlacementStore
  extends PayloadStoreBase
  implements SurfacePlacementStore
{
  constructor(payload: any) {
    super(payload, 'extension-surface-placements')
  }

  async loadAll(): Promise<readonly SurfacePlacement[]> {
    return (await this.findAll()).map(docToPlacement)
  }

  async save(placement: SurfacePlacement): Promise<SurfacePlacement> {
    const existing = (await this.findAll()).find((doc) => String(doc.id) === placement.id)
    const saved = await this.upsert(
      placementToDoc(placement),
      existing ? String(existing.id) : null,
    )
    return docToPlacement(saved)
  }

  async remove(id: string): Promise<void> {
    await this.removeById(id)
  }
}

/* ------------------------------------------------------------------ */
/* Custom records                                                      */
/* ------------------------------------------------------------------ */

export function recordToDoc(record: CustomRecord): Record<string, unknown> {
  return {
    plugin: record.plugin,
    definition: record.definition,
    definitionVersion: record.definitionVersion,
    siteId: record.siteId,
    recordKey: record.key,
    data: record.data,
    revision: record.revision,
  }
}

export function docToRecord(doc: any): CustomRecord {
  return {
    id: String(doc.id),
    plugin: String(doc.plugin),
    definition: String(doc.definition),
    definitionVersion: typeof doc.definitionVersion === 'number' ? doc.definitionVersion : 1,
    siteId: doc.siteId ?? null,
    key: String(doc.recordKey),
    data: doc.data && typeof doc.data === 'object' && !Array.isArray(doc.data) ? doc.data : {},
    revision: typeof doc.revision === 'number' ? doc.revision : 1,
    createdAt: doc.createdAt ? String(doc.createdAt) : new Date(0).toISOString(),
    updatedAt: doc.updatedAt ? String(doc.updatedAt) : new Date(0).toISOString(),
  }
}

export class PayloadCustomRecordStore extends PayloadStoreBase implements CustomRecordStore {
  constructor(payload: any) {
    super(payload, 'extension-custom-records')
  }

  async loadAll(): Promise<readonly CustomRecord[]> {
    return (await this.findAll()).map(docToRecord)
  }

  async save(record: CustomRecord): Promise<CustomRecord> {
    const existing = (await this.findAll()).find((doc) => String(doc.id) === record.id)
    const saved = await this.upsert(recordToDoc(record), existing ? String(existing.id) : null)
    return docToRecord(saved)
  }

  async remove(id: string): Promise<void> {
    await this.removeById(id)
  }
}
