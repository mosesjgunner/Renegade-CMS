/* eslint-disable @typescript-eslint/no-explicit-any -- Payload dynamic collections at operational boundary */
/**
 * EXTENSION-PRO A07: compose the surface service for one request (or
 * one public-render pass) from the deployment's real parts — the
 * persisted lifecycle service (A02), staged package descriptors (A04)
 * and the in-tree native descriptors — over the Payload-backed
 * placement and record stores. Kept apart from surfaces.ts so the
 * pure service stays importable without the Payload runtime graph;
 * callers that already hold a lifecycle service (the admin route)
 * compose the same pieces inline.
 *
 * A07-fix-2: this module also holds THE Payload records composition
 * point (`composePayloadRecordsChannel`). A07-fix attached the
 * worker records channel only here and in the admin route's
 * surfaces branch, so a records-backed invoke arriving before any
 * surfaces request failed closed (B06-rerun-3, F-11). Now every
 * Payload composition that can serve a records-backed tool — this
 * surface service, the route's lifecycle composition, the commerce
 * service (event path) and the workflow service (gateway dispatch)
 * — runs the same function over its own lifecycle service, so the
 * channel is attached no matter which request a process serves
 * first.
 */
import { createExtensionLifecycleService } from './discovery'
import { ensureNativeSurfaces } from './native-surfaces'
import { PayloadExtensionRecordStore } from './payload-store'
import { composePackageRecordsChannel, type PackageRecordsChannel } from './package-records'
import { sharedPackageRuntime, type PackageRuntime } from './package-runtime'
import { ExtensionSurfaceService, nativeDescriptors } from './surfaces'
import { PayloadCustomRecordStore, PayloadSurfacePlacementStore } from './surface-store'
import type { ExtensionDescriptorV1 } from './contract-v1'
import type { ExtensionLifecycleService } from './lifecycle'

/**
 * The descriptor map every Payload composition uses: the in-tree
 * native descriptors overlaid with the staged packages' reviewed
 * descriptors from the shared runtime.
 */
export function payloadExtensionDescriptors(
  packageRuntime: PackageRuntime | null,
): Map<string, ExtensionDescriptorV1> {
  const descriptors = new Map<string, ExtensionDescriptorV1>(nativeDescriptors())
  if (packageRuntime) {
    for (const plugin of packageRuntime.knownPlugins()) {
      const descriptor = packageRuntime.descriptorFor(plugin)
      if (descriptor) descriptors.set(plugin, descriptor)
    }
  }
  return descriptors
}

export type PayloadRecordsComposition = {
  descriptors: Map<string, ExtensionDescriptorV1>
  surfaces: ExtensionSurfaceService
  /** Null only when no package runtime is configured on this deployment. */
  channel: PackageRecordsChannel | null
}

/**
 * The one Payload records composition: build the surface service
 * over the Payload-backed stores for `lifecycle`, register every
 * package's declared record definitions into the A07 registry, and
 * attach the records channel to the shared package runtime — the
 * registration and the attach are the single indivisible step in
 * `composePackageRecordsChannel` (package-records.ts). Skipped
 * declarations are diagnostics, never a composition failure.
 */
export function composePayloadRecordsChannel(
  payload: any,
  lifecycle: ExtensionLifecycleService,
): PayloadRecordsComposition {
  ensureNativeSurfaces()
  const packageRuntime = sharedPackageRuntime()
  const descriptors = payloadExtensionDescriptors(packageRuntime)
  const surfaces = new ExtensionSurfaceService({
    lifecycle,
    descriptors: () => descriptors,
    placements: new PayloadSurfacePlacementStore(payload),
    records: new PayloadCustomRecordStore(payload),
  })
  const channel = packageRuntime
    ? composePackageRecordsChannel(packageRuntime, {
        service: lifecycle,
        surfaces,
        descriptors: () => descriptors,
      })
    : null
  return { descriptors, surfaces, channel }
}

export async function createPayloadSurfaceService(payload: any): Promise<ExtensionSurfaceService> {
  const lifecycle = createExtensionLifecycleService(new PayloadExtensionRecordStore(payload))
  const packageRuntime = sharedPackageRuntime()
  if (packageRuntime) packageRuntime.registerInto(lifecycle)
  await lifecycle.hydrate()
  return composePayloadRecordsChannel(payload, lifecycle).surfaces
}
