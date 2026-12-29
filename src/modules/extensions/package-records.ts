import {
  isCatalogueGrantV1,
  validateRecordsFrameV1,
  type ExtensionDescriptorV1,
  type RecordDefinitionDeclarationV1,
  type RecordsOperationV1,
  type RecordsRequestFrameV1,
  type RecordsResultFrameV1,
  type RecordsWireRecordV1,
} from './contract-v1'
import type { ExtensionRecord } from './lifecycle'
import type { PackageRuntime } from './package-runtime'
import {
  recordDefinition,
  registerRecordDefinition,
  SurfaceError,
  type CustomRecord,
  type CustomRecordDefinition,
  type ExtensionSurfaceService,
} from './surfaces'

/**
 * EXTENSION-PRO A07-fix — the package side of custom records
 * (B05-fix-3, RG record survival).
 *
 * A07 shipped versioned custom records in scoped plugin storage, but
 * definitions were code-registered host-side only and the A04 wire
 * protocol had no records channel — so a package worker could not
 * persist anything through the host, and records it kept in memory
 * died with the worker process (B05-fix-3's failing fixture: worker 2
 * reads back `protocol.invalid` because worker 1's list lived in
 * worker 1's memory). The A07-fix contract amendment makes record
 * definitions *descriptor declarations* (contract-v1.ts) and adds a
 * records frame family to the worker channel. This module is the
 * generic host path that consumes them:
 *
 * - Materialization: a package's declared definitions register into
 *   the same A07 definition registry the native definitions use,
 *   validated by the same authority (`registerRecordDefinition`).
 *   Identical re-registration is the registry's own no-op; an
 *   invalid or conflicting declaration is reported in `skipped`,
 *   never a silent pick, never a crash.
 *
 * - The channel: every records frame a worker sends is answered
 *   here, under the invoke discipline the gateway applies to
 *   commands — host gate first (the plugin must be *effectively*
 *   enabled, A02 derivation, and the definition must be declared by
 *   the session plugin's own reviewed descriptor; undeclared kinds
 *   are unreachable, full stop), then the approval intersection
 *   (the declaration's catalogue grants must be inside the record's
 *   granted permissions, and the calling actor — bound by the
 *   bootstrap from the host-resolved invoke context — must hold the
 *   declaration's grants), then the operation against the A07
 *   surface service, whose store is the host's generic collections.
 *   The plugin is resolved from the authenticated session and the
 *   site from the bootstrap-bound context: a frame can name neither,
 *   so a worker cannot reach another plugin's kinds or another
 *   site's rows. Every outcome — committed, refused, rejected — is
 *   journaled before the result frame is sent.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/* ------------------------------------------------------------------ */
/* Materialization                                                     */
/* ------------------------------------------------------------------ */

/** The A07 registry definition one descriptor declaration registers. */
export function recordDefinitionFromDeclaration(
  descriptor: ExtensionDescriptorV1,
  declaration: RecordDefinitionDeclarationV1,
): CustomRecordDefinition {
  return {
    plugin: descriptor.plugin,
    name: declaration.name,
    version: declaration.version,
    fields: declaration.fields.map((field) => ({
      name: field.name,
      type: field.type,
      ...(field.required !== undefined ? { required: field.required } : {}),
      ...(field.options !== undefined ? { options: field.options } : {}),
    })),
  }
}

/** Every registry definition a descriptor's record declarations materialize. */
export function packageRecordDefinitions(
  descriptor: ExtensionDescriptorV1,
): readonly CustomRecordDefinition[] {
  return (descriptor.records ?? []).map((declaration) =>
    recordDefinitionFromDeclaration(descriptor, declaration),
  )
}

export type PackageRecordDefinitionRegistration = {
  registered: readonly string[]
  skipped: readonly { name: string; version: number; message: string }[]
}

/**
 * Register every declared record definition of one package
 * descriptor into the shared A07 registry. Composition calls this
 * for each staged package descriptor, exactly as it registers the
 * package's workflow bindings (A08-fix): failures are reported, not
 * thrown — composition must never take the surface service down
 * over one package.
 */
export function registerPackageRecordDefinitions(
  descriptor: ExtensionDescriptorV1,
): PackageRecordDefinitionRegistration {
  const registered: string[] = []
  const skipped: { name: string; version: number; message: string }[] = []
  for (const definition of packageRecordDefinitions(descriptor)) {
    try {
      registerRecordDefinition(definition)
      registered.push(`${definition.name}@${definition.version}`)
    } catch (error) {
      skipped.push({
        name: definition.name,
        version: definition.version,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { registered, skipped }
}

/* ------------------------------------------------------------------ */
/* Operation journal                                                   */
/* ------------------------------------------------------------------ */

export type ExtensionRecordsJournalEntry = {
  plugin: string
  site: string
  /** The invoke's actor, or `plugin:<key>` on the event path. */
  actorId: string
  requestId?: string
  definition: string
  definitionVersion?: number
  /** The operation, or 'unknown' when the frame was too malformed to carry one. */
  op: RecordsOperationV1 | 'unknown'
  key?: string
  /** committed: the operation was served/applied. refused: an authority or declaration gate. rejected: the store refused the operation itself. */
  outcome: 'committed' | 'refused' | 'rejected'
  code?: string
  /** The record's revision after a committed put. */
  revision?: number
  at: string
}

/**
 * The records-operation journal seam. The in-memory implementation
 * is the default; a durable store can replace it without changing
 * the channel's semantics (the gateway's operation-journal pattern).
 */
export interface ExtensionRecordsJournal {
  record(entry: ExtensionRecordsJournalEntry): void
}

export class InMemoryExtensionRecordsJournal implements ExtensionRecordsJournal {
  readonly entries: ExtensionRecordsJournalEntry[] = []
  record(entry: ExtensionRecordsJournalEntry): void {
    this.entries.push(entry)
  }
}

/* ------------------------------------------------------------------ */
/* The channel                                                         */
/* ------------------------------------------------------------------ */

const toWireRecord = (record: CustomRecord): RecordsWireRecordV1 => ({
  key: record.key,
  data: record.data,
  revision: record.revision,
  definitionVersion: record.definitionVersion,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
})

export class PackageRecordsChannel {
  private readonly journal: ExtensionRecordsJournal
  private readonly now: () => string

  constructor(
    private readonly deps: {
      /** The lifecycle authority: effective state + granted permissions (A02). */
      service: { records(): readonly ExtensionRecord[] }
      /** The A07 surface service over the host's generic collections. */
      surfaces: ExtensionSurfaceService
      /** Reviewed descriptors by plugin key (native + staged packages). */
      descriptors: () => ReadonlyMap<string, ExtensionDescriptorV1>
      journal?: ExtensionRecordsJournal
      now?: () => string
    },
  ) {
    this.journal = deps.journal ?? new InMemoryExtensionRecordsJournal()
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  /**
   * Answer one records frame from the worker session of `plugin`
   * (resolved by the host from the authenticated session — never
   * from the frame). Never throws: every outcome is a result frame.
   */
  async handle(plugin: string, frame: unknown): Promise<RecordsResultFrameV1> {
    const id = isRecord(frame) && typeof frame.id === 'string' ? frame.id : ''
    const fail = (
      code: string,
      message: string,
      outcome: 'refused' | 'rejected',
      partial: Partial<ExtensionRecordsJournalEntry> = {},
    ): RecordsResultFrameV1 => {
      this.journal.record({
        plugin,
        site: partial.site ?? '',
        actorId: partial.actorId ?? '',
        ...(partial.requestId ? { requestId: partial.requestId } : {}),
        definition: partial.definition ?? '',
        ...(partial.definitionVersion !== undefined
          ? { definitionVersion: partial.definitionVersion }
          : {}),
        op: partial.op ?? 'unknown',
        ...(partial.key ? { key: partial.key } : {}),
        outcome,
        code,
        at: this.now(),
      })
      return { v: 1, type: 'records-result', id, ok: false, code, message }
    }

    const shape = validateRecordsFrameV1(frame)
    if (!shape.ok) {
      const first = shape.issues[0]
      return fail(
        first?.code ?? 'descriptor.malformed',
        first?.message ?? 'records frame is malformed',
        'refused',
      )
    }
    const request = frame as RecordsRequestFrameV1
    const { op } = request
    const site = request.context.site
    const actor = request.context.actor
    const actorId = actor?.id ?? `plugin:${plugin}`
    const journalBase: Partial<ExtensionRecordsJournalEntry> = {
      site,
      actorId,
      ...(request.context.requestId ? { requestId: request.context.requestId } : {}),
      definition: request.definition,
      ...(request.version !== undefined ? { definitionVersion: request.version } : {}),
      op,
      ...(request.key ? { key: request.key } : {}),
    }

    /* Host gate, in the gateway's order: known plugin, effectively
     * enabled, declared definition, registered definition. */
    const record = this.deps.service.records().find((entry) => entry.manifest.key === plugin)
    if (!record)
      return fail('protocol.invalid', `unknown extension: ${plugin}`, 'refused', journalBase)
    if (record.state !== 'enabled')
      return fail(
        'protocol.unavailable',
        `plugin ${plugin} is not effectively enabled (state: ${record.state}); records are not served`,
        'refused',
        journalBase,
      )
    const descriptor = this.deps.descriptors().get(plugin)
    const declarations = descriptor?.records ?? []
    const declaration =
      declarations
        .filter((entry) => entry.name === request.definition)
        .filter((entry) => request.version === undefined || entry.version === request.version)
        .sort((a, b) => b.version - a.version)[0] ?? null
    if (!declaration)
      return fail(
        'records.unknown_definition',
        `definition ${JSON.stringify(request.definition)} is not declared by ${plugin}'s reviewed descriptor; undeclared record kinds are unreachable`,
        'refused',
        journalBase,
      )
    if (!recordDefinition(plugin, declaration.name, declaration.version))
      return fail(
        'records.unknown_definition',
        `definition ${plugin}/${declaration.name} v${declaration.version} is declared but not registered with the host`,
        'refused',
        journalBase,
      )

    /* The approval intersection: the declaration's grants for this
     * operation kind must be covered by the recorded review (for
     * catalogue grants) and by the calling actor's grants (when the
     * operation carries an actor). */
    const required =
      op === 'put' || op === 'remove'
        ? declaration.grants
        : (declaration.readGrants ?? declaration.grants)
    const unapproved = required
      .filter(isCatalogueGrantV1)
      .filter((grant) => !record.grantedPermissions.includes(grant))
    if (unapproved.length)
      return fail(
        'protocol.forbidden',
        `record definition ${declaration.name} requires grant(s) the recorded review has not granted to ${plugin}: ${unapproved.join(', ')}`,
        'refused',
        { ...journalBase, definitionVersion: declaration.version },
      )
    if (actor) {
      const unheld = required.filter((grant) => !actor.grants.includes(grant))
      if (unheld.length)
        return fail(
          'protocol.forbidden',
          `actor ${actor.id} lacks grant(s) required by record definition ${declaration.name}: ${unheld.join(', ')}`,
          'refused',
          { ...journalBase, definitionVersion: declaration.version },
        )
    }

    const committed = (revision?: number): void => {
      this.journal.record({
        plugin,
        site,
        actorId,
        ...(request.context.requestId ? { requestId: request.context.requestId } : {}),
        definition: request.definition,
        definitionVersion: declaration.version,
        op,
        ...(request.key ? { key: request.key } : {}),
        outcome: 'committed',
        ...(revision !== undefined ? { revision } : {}),
        at: this.now(),
      })
    }

    const surfaces = this.deps.surfaces
    try {
      if (op === 'get') {
        const found = await surfaces.getRecord(plugin, declaration.name, site, request.key!)
        committed(found?.revision)
        return {
          v: 1,
          type: 'records-result',
          id,
          ok: true,
          record: found ? toWireRecord(found) : null,
        }
      }
      if (op === 'list') {
        const records = await surfaces.listRecords({
          plugin,
          definition: declaration.name,
          siteId: site,
        })
        committed()
        return { v: 1, type: 'records-result', id, ok: true, records: records.map(toWireRecord) }
      }
      if (op === 'put') {
        const saved = await surfaces.putRecord({
          plugin,
          definition: declaration.name,
          definitionVersion: declaration.version,
          siteId: site,
          key: request.key!,
          data: request.data!,
          ...(request.expectedRevision !== undefined
            ? { expectedRevision: request.expectedRevision }
            : {}),
        })
        committed(saved.revision)
        return { v: 1, type: 'records-result', id, ok: true, record: toWireRecord(saved) }
      }
      const removed = await surfaces.removeRecord(plugin, declaration.name, site, request.key!)
      committed()
      return { v: 1, type: 'records-result', id, ok: true, removed }
    } catch (error) {
      if (error instanceof SurfaceError)
        return fail(error.code, error.message, 'rejected', {
          ...journalBase,
          definitionVersion: declaration.version,
        })
      return fail(
        'records.store_unavailable',
        error instanceof Error ? error.message : String(error),
        'rejected',
        { ...journalBase, definitionVersion: declaration.version },
      )
    }
  }
}

/**
 * Composition helper: build the records channel for a runtime from
 * the same parts the surface service is composed of, and attach it
 * so workers launched afterwards serve records frames through it.
 * Workers launched before any composition attaches a channel answer
 * records frames with `records.store_unavailable` — fail closed,
 * never a silent empty read. Compositions should call
 * `composePackageRecordsChannel` instead: registration and attach
 * are one step there (A07-fix-2).
 */
export function attachPackageRecordsChannel(
  runtime: PackageRuntime,
  deps: {
    service: { records(): readonly ExtensionRecord[] }
    surfaces: ExtensionSurfaceService
    descriptors: () => ReadonlyMap<string, ExtensionDescriptorV1>
    journal?: ExtensionRecordsJournal
  },
): PackageRecordsChannel {
  const channel = new PackageRecordsChannel(deps)
  runtime.attachRecordsHandlers((plugin) => (frame) => channel.handle(plugin, frame))
  return channel
}

/**
 * EXTENSION-PRO A07-fix-2 — THE records composition point.
 *
 * A07-fix shipped the channel attach inside the surfaces
 * composition only, so a records-backed invoke arriving as a
 * process's first surfaces-touching request failed closed until
 * some surfaces request had run and the worker had relaunched
 * (B06-rerun-3, F-11). Channel availability must not depend on
 * request ordering: every composition that can serve a
 * records-backed tool — the admin route's lifecycle composition
 * (invoke/enable path), the surface service, the commerce service
 * (event path), the workflow service (gateway dispatch) — composes
 * the channel through this one function, so registration of the
 * declared record definitions and the channel attach happen
 * together, under the same authority parts, on every path. No
 * path-specific divergence: a composition either runs this or the
 * runtime serves no records at all.
 *
 * Registration failures are reported through `onSkipped` (default:
 * a console warning), never thrown — composition must not take a
 * service down over one package (the registerPackageRecordDefinitions
 * rule).
 */
export function composePackageRecordsChannel(
  runtime: PackageRuntime,
  deps: {
    service: { records(): readonly ExtensionRecord[] }
    surfaces: ExtensionSurfaceService
    descriptors: () => ReadonlyMap<string, ExtensionDescriptorV1>
    journal?: ExtensionRecordsJournal
    onSkipped?: (
      descriptor: ExtensionDescriptorV1,
      skip: { name: string; version: number; message: string },
    ) => void
  },
): PackageRecordsChannel {
  const onSkipped =
    deps.onSkipped ??
    ((descriptor, skip) =>
      console.warn(
        `[extensions] record definition refused for ${descriptor.plugin}: ${skip.name} v${skip.version} — ${skip.message}`,
      ))
  for (const descriptor of deps.descriptors().values()) {
    const { skipped } = registerPackageRecordDefinitions(descriptor)
    for (const skip of skipped) onSkipped(descriptor, skip)
  }
  return attachPackageRecordsChannel(runtime, deps)
}
