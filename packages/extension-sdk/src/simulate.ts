import {
  GRANT_CATALOGUE_V1,
  HOST_SDK_VERSION_V1,
  validateExtensionDescriptorV1,
  validateInvokeAgainstDescriptorV1,
  type ExtensionDescriptorV1,
  type InvokeMessageV1,
} from '../../../src/modules/extensions/contract-v1'
import {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  extensionManifestDigest,
} from '../../../src/modules/extensions/lifecycle'
import { extensionTestEnvironment } from '../../../src/modules/extensions/sdk'
import { dispatchEntryCommand, inspectEntryModule } from './entry-contract'

/**
 * EXTENSION-PRO A03 — the local simulator.
 *
 * Runs a descriptor through the REAL lifecycle machinery (the same
 * `ExtensionLifecycleService` the CMS runs, with A02's derivation
 * wired in) against an in-memory record store and the SDK test
 * environment — no CMS, no database, no network. It proves the
 * authoring-side story: descriptor validity, requests-are-not-grants,
 * recorded review, digest binding, truthful effective state across a
 * restart, and the frozen invoke gate.
 *
 * It is a simulator: its results are never integration evidence.
 *
 * A03-fix: when the caller supplies the plugin's loaded entry module
 * (the CLI always does, loaded from a host-shaped materialization of
 * the package), the simulation also exercises the REAL worker
 * bootstrap contract in-process — the entry must export an extension
 * definition binding every declared command to a tool, and each
 * command is then dispatched through its bound tool exactly as the
 * bootstrap's runInvoke dispatches it. Before this fix the simulator
 * only checked the descriptor-side invoke gate, so a package whose
 * entry exported no definition (B06 finding F-01) simulated clean
 * while its worker could never start on the host. Dispatch across
 * the supervised process boundary itself remains A04's path.
 */
export type SimulationStep = {
  name: string
  expected: string
  observed: string
  ok: boolean
  detail?: string
}

export type SimulationReport = {
  kind: 'renegade-extension-simulation'
  plugin: string
  steps: readonly SimulationStep[]
  ok: boolean
}

export type SimulateOptions = {
  descriptor: ExtensionDescriptorV1
  /**
   * Deployment grant policy for the simulated deployment: the host
   * permissions this deployment may grant at all. Defaults to the full
   * frozen catalogue (a permissive local development deployment);
   * recorded review is still required on top of it.
   */
  deploymentPolicy?: readonly string[]
  reviewer?: string
  /**
   * The plugin's entry, loaded the way the host bootstrap loads it
   * (see entry-contract.ts). Supply `module` for a loaded entry, or
   * `loadError` with the loader's diagnostic when the entry could not
   * be loaded at all. When supplied, the simulation verifies the
   * bootstrap entry contract before the lifecycle walk and dispatches
   * every declared command through its bound tool after the invoke
   * gate; an entry the host could not start ends the simulation at
   * the `entry-contract` step, as enablement ends on the host.
   */
  entry?: {
    module?: Record<string, unknown>
    loadError?: string
    entry?: string
  }
}

export async function simulateExtension(options: SimulateOptions): Promise<SimulationReport> {
  const { descriptor } = options
  const steps: SimulationStep[] = []
  const step = (entry: SimulationStep) => {
    steps.push(entry)
    return entry.ok
  }
  const finish = (): SimulationReport => ({
    kind: 'renegade-extension-simulation',
    plugin: descriptor.plugin,
    steps,
    ok: steps.every((entry) => entry.ok),
  })

  const validation = validateExtensionDescriptorV1(descriptor, {
    hostSdkVersion: HOST_SDK_VERSION_V1,
  })
  if (
    !step({
      name: 'validate-descriptor',
      expected: 'descriptor validates against the frozen v1 contract',
      observed: validation.ok ? 'valid' : validation.issues.map((issue) => issue.code).join(', '),
      ok: validation.ok,
      detail: validation.ok ? undefined : JSON.stringify(validation.issues),
    })
  )
    return finish()

  // The host bootstrap contract (A03-fix): an entry the worker cannot
  // start — or whose tools cannot serve a declared command — fails
  // here with the host's own diagnostics, not later at enable time.
  let entryDefinition: Record<string, unknown> | null = null
  if (options.entry) {
    if (options.entry.loadError) {
      step({
        name: 'entry-contract',
        expected: 'entry loads and exports an extension definition',
        observed: options.entry.loadError,
        ok: false,
      })
      return finish()
    }
    const report = inspectEntryModule(descriptor, options.entry.module, options.entry.entry)
    if (
      !step({
        name: 'entry-contract',
        expected: 'entry exports an extension definition binding every declared command',
        observed: report.ok
          ? `${report.bindings.length} command(s) bound via ${report.entry ?? 'entry'}`
          : report.issues.map((issue) => issue.message).join('; '),
        ok: report.ok,
        detail: report.ok
          ? report.bindings.map((binding) => `${binding.command} → ${binding.tool}`).join(', ') ||
            undefined
          : report.issues.map((issue) => issue.code).join(', '),
      })
    )
      return finish()
    entryDefinition = report.definition
  }

  const manifest = descriptor.manifest
  const key = manifest.key
  const testEnvironment = extensionTestEnvironment()
  const environment = {
    coreVersion: testEnvironment.coreVersion,
    schemaVersion: testEnvironment.schemaVersion,
    grantedPermissions: options.deploymentPolicy ?? GRANT_CATALOGUE_V1.map((entry) => entry.key),
    grantCatalogue: GRANT_CATALOGUE_V1.map((entry) => entry.key),
    now: testEnvironment.now,
  }
  const store = new InMemoryExtensionRecordStore()
  const service = new ExtensionLifecycleService(environment, store)
  const candidate = { manifest, source: 'local-deployment' as const, trusted: true }

  const discovered = service.discover(candidate)
  step({
    name: 'discover',
    expected: 'compatible',
    observed: discovered.state,
    ok: discovered.state === 'compatible',
    detail: discovered.diagnostics.join('; ') || undefined,
  })

  if (manifest.permissions.length > 0) {
    const refused = service.install(key)
    step({
      name: 'install-without-review',
      expected: 'install withheld: requests are not grants',
      observed: refused.state,
      ok: refused.state !== 'installed' && refused.grantedPermissions.length === 0,
      detail: refused.diagnostics.join('; ') || undefined,
    })
    const reviewed = service.reviewPermissions(
      key,
      manifest.permissions,
      options.reviewer ?? 'simulator-operator',
    )
    step({
      name: 'review',
      expected: 'recorded review bound to the manifest digest',
      observed: reviewed.approvedDigest === extensionManifestDigest(manifest) ? 'bound' : 'unbound',
      ok: reviewed.approvedDigest === extensionManifestDigest(manifest),
    })
  }

  const installed = service.install(key)
  step({
    name: 'install',
    expected: 'installed',
    observed: installed.state,
    ok: installed.state === 'installed',
    detail: installed.diagnostics.join('; ') || undefined,
  })

  const enabled = await service.enable(key)
  step({
    name: 'enable',
    expected: 'enabled',
    observed: enabled.state,
    ok: enabled.state === 'enabled',
    detail: enabled.diagnostics.join('; ') || undefined,
  })

  if (enabled.state === 'enabled') {
    let gateIndex = 0
    const gate = (name: string, message: InvokeMessageV1, expected: string) => {
      const result = validateInvokeAgainstDescriptorV1(message, descriptor)
      step({
        name,
        expected,
        observed: result.status,
        ok: result.status === expected,
        detail: result.issues.map((issue) => issue.code).join(', ') || undefined,
      })
    }
    const base = { v: 1 as const, plugin: descriptor.plugin, site: 'sim-site' }
    for (const command of descriptor.commands) {
      gateIndex += 1
      gate(
        `invoke:${command.id}:granted`,
        {
          ...base,
          id: `sim-${gateIndex}-granted`,
          actor: { id: 'sim-actor', grants: [...command.grants] },
          action: command.id,
          key: `sim/${command.id}/${gateIndex}`,
          body: {},
        },
        'accepted',
      )
      if (command.grants.length > 0)
        gate(
          `invoke:${command.id}:ungranted`,
          {
            ...base,
            id: `sim-${gateIndex}-ungranted`,
            actor: { id: 'sim-actor', grants: [] },
            action: command.id,
            key: `sim/${command.id}/${gateIndex}`,
            body: {},
          },
          'forbidden',
        )
    }
    gate(
      'invoke:undeclared',
      {
        ...base,
        id: 'sim-undeclared',
        actor: { id: 'sim-actor', grants: GRANT_CATALOGUE_V1.map((entry) => entry.key) },
        action: 'undeclared.action',
        key: 'sim/undeclared/1',
        body: {},
      },
      'invalid',
    )

    // Real dispatch (A03-fix): the gate above is descriptor-side; the
    // host worker additionally has to ANSWER the invoke through the
    // entry's bound tool. Dispatch each granted command through the
    // bootstrap's own resolution, context and timeout rules.
    if (entryDefinition) {
      let dispatchIndex = 0
      for (const command of descriptor.commands) {
        dispatchIndex += 1
        const dispatched = await dispatchEntryCommand({
          descriptor,
          definition: entryDefinition,
          message: {
            id: `sim-dispatch-${dispatchIndex}`,
            site: 'sim-site',
            actor: { id: 'sim-actor', grants: [...command.grants] },
            action: command.id,
            body: {},
          },
        })
        step({
          name: `dispatch:${command.id}`,
          expected: 'accepted',
          observed:
            dispatched.status === 'accepted'
              ? 'accepted'
              : `${dispatched.status} (${dispatched.code})`,
          ok: dispatched.status === 'accepted',
          detail:
            dispatched.status === 'accepted' ? JSON.stringify(dispatched.result) : dispatched.error,
        })
      }
    }
  }

  // Restart: a fresh service over the same store must hydrate to the
  // same effective state — stored intent is re-derived, not trusted.
  const restarted = new ExtensionLifecycleService(environment, store)
  restarted.discover(candidate)
  await restarted.hydrate()
  const afterRestart = restarted.records().find((record) => record.manifest.key === key)
  step({
    name: 'restart-hydrate',
    expected: 'enabled',
    observed: afterRestart?.state ?? 'missing',
    ok: afterRestart?.state === 'enabled',
  })

  const disabled = await restarted.disable(key)
  step({
    name: 'disable',
    expected: 'disabled',
    observed: disabled.state,
    ok: disabled.state === 'disabled' && restarted.capabilities(key).length === 0,
  })

  const uninstalled = await restarted.uninstall(key)
  step({
    name: 'uninstall',
    expected: 'removed',
    observed: uninstalled.removed ? 'removed' : 'kept',
    ok: uninstalled.removed && !restarted.records().some((record) => record.manifest.key === key),
  })

  return finish()
}
