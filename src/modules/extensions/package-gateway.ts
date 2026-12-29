import { createHash, randomUUID } from 'node:crypto'

import {
  isCatalogueGrantV1,
  canonicalJsonV1,
  protocolDenialFromResultV1,
  validateInvokeAgainstDescriptorV1,
  validateProtocolMessageV1,
  type EventMessageV1,
  type ExtensionErrorCodeV1,
  type InvokeMessageV1,
  type InvokeResponseV1,
  type ProtocolStatusV1,
} from './contract-v1'
import type { ExtensionLifecycleService } from './lifecycle'
import type { PackageRuntime } from './package-runtime'

/**
 * EXTENSION-PRO A04 — the generic action gateway.
 *
 * Every package command, from any surface, goes through here. The
 * gateway is where the workbook's authority rule is enforced at
 * dispatch time: effective authority is the intersection of deployment
 * policy, current approval, actor, tenant, resource and operation —
 * deny by default. Concretely, in order:
 *
 * 1. The plugin must be a verified staged package whose lifecycle
 *    record is *effectively* enabled right now (A02 derivation, never
 *    stored intent).
 * 2. The frozen A01 invoke gate runs against the reviewed descriptor:
 *    undeclared action → invalid; actor missing a required grant →
 *    forbidden. Nothing dispatches on either path.
 * 3. The approval intersection: a command's catalogue grants must also
 *    be inside the record's *granted* permissions (deployment policy ∩
 *    recorded review ∩ catalogue). An actor holding a grant the plugin
 *    was never granted gains nothing.
 * 4. Idempotency: a durable command's key is journaled before dispatch.
 *    Same key + same normalized intent replays the original committed
 *    response without re-dispatch; same key + changed intent is a
 *    conflict; a key whose attempt never committed may be retried.
 * 5. Commit fencing: the record generation and approved digest are
 *    captured before dispatch and re-read after the worker answers.
 *    If either moved — a review, a disable, a revocation landed while
 *    the command ran — the worker's result is discarded and never
 *    committed. A stale worker cannot commit.
 *
 * The actor and site in the invoke envelope are resolved by the host
 * caller (the admin route resolves them from the authenticated
 * operator and their site grants); the gateway never trusts identity
 * material from a request body.
 */

export type GatewayActor = { id: string; grants: readonly string[] }

export type GatewayInvokeRequest = {
  plugin: string
  action: string
  site: string
  actor: GatewayActor
  body?: Record<string, unknown>
  key?: string
  expectedRevision?: number
  requestId?: string
}

export type OperationStatus = 'pending' | 'committed' | 'superseded'

export type OperationRecord = {
  plugin: string
  key: string
  intentHash: string
  status: OperationStatus
  generation: number
  response?: InvokeResponseV1
}

/**
 * The durable-intent journal seam. The in-memory implementation is
 * the A04 default; a durable store (the A09 outbox work) can replace
 * it without changing the gateway's semantics.
 */
export interface ExtensionOperationJournal {
  lookup(plugin: string, key: string): OperationRecord | undefined
  record(entry: OperationRecord): void
  forget(plugin: string, key: string): void
}

export class InMemoryOperationJournal implements ExtensionOperationJournal {
  private readonly entries = new Map<string, OperationRecord>()
  private id(plugin: string, key: string): string {
    return `${plugin}\n${key}`
  }
  lookup(plugin: string, key: string): OperationRecord | undefined {
    return this.entries.get(this.id(plugin, key))
  }
  record(entry: OperationRecord): void {
    this.entries.set(this.id(entry.plugin, entry.key), entry)
  }
  forget(plugin: string, key: string): void {
    this.entries.delete(this.id(plugin, key))
  }
}

const failure = (
  id: string,
  status: ProtocolStatusV1,
  code: ExtensionErrorCodeV1,
  retryAfterSeconds?: number,
): InvokeResponseV1 => ({
  v: 1,
  id,
  status,
  code,
  correlationId: id,
  ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
})

const intentHashOf = (message: InvokeMessageV1): string =>
  `sha256:${createHash('sha256')
    .update(
      canonicalJsonV1({
        plugin: message.plugin,
        action: message.action,
        site: message.site,
        actorId: message.actor.id,
        body: message.body,
        expectedRevision: message.expectedRevision ?? null,
      }),
    )
    .digest('hex')}`

export class ExtensionActionGateway {
  private readonly journal: ExtensionOperationJournal

  constructor(
    private readonly deps: {
      service: ExtensionLifecycleService
      runtime: PackageRuntime
      journal?: ExtensionOperationJournal
    },
  ) {
    this.journal = deps.journal ?? new InMemoryOperationJournal()
  }

  async invoke(request: GatewayInvokeRequest): Promise<InvokeResponseV1> {
    const { service, runtime } = this.deps
    const id = request.requestId ?? randomUUID()
    const descriptor = runtime.descriptorFor(request.plugin)
    const record = service.records().find((entry) => entry.manifest.key === request.plugin)
    if (!descriptor || !record) return failure(id, 'invalid', 'protocol.invalid')
    if (record.state !== 'enabled') return failure(id, 'unavailable', 'protocol.unavailable')

    // A mutation whose descriptor demands durable idempotency is a
    // client error without a caller key — checked before the message
    // is built, so the verdict is the gateway's, not a shape accident.
    const declared = descriptor.commands.find((entry) => entry.id === request.action)
    if (declared && declared.idempotency === 'required' && !request.key)
      return failure(id, 'invalid', 'protocol.invalid')

    const message: InvokeMessageV1 = {
      v: 1,
      id,
      plugin: request.plugin,
      site: request.site,
      actor: { id: request.actor.id, grants: [...request.actor.grants] },
      action: request.action,
      // The frozen message shape requires a key on every invoke. A
      // caller who supplied none gets a request-scoped wire key; it
      // satisfies the shape but is never journaled, so it confers no
      // replay semantics the descriptor did not promise.
      key: request.key ?? `req:${id}`,
      body: request.body ?? {},
      ...(request.expectedRevision !== undefined
        ? { expectedRevision: request.expectedRevision }
        : {}),
    }

    // The frozen host gate: shape, declaration and actor grants.
    const gate = validateInvokeAgainstDescriptorV1(message, descriptor)
    if (gate.status !== 'accepted') {
      const code = (gate.issues[0]?.code ?? 'protocol.invalid') as ExtensionErrorCodeV1
      return failure(id, gate.status, code)
    }
    const command = descriptor.commands.find((entry) => entry.id === request.action)!

    // The approval intersection: catalogue grants a command requires
    // must be granted to the plugin itself, not just held by the actor.
    const unapproved = command.grants
      .filter(isCatalogueGrantV1)
      .filter((grant) => !record.grantedPermissions.includes(grant))
    if (unapproved.length) return failure(id, 'forbidden', 'protocol.forbidden')

    const journaled = command.kind === 'command' && command.idempotency !== 'none' && !!request.key
    const intentHash = intentHashOf(message)
    if (journaled) {
      const existing = this.journal.lookup(request.plugin, request.key!)
      if (existing && existing.status === 'committed') {
        if (existing.intentHash === intentHash && existing.response) return existing.response
        return failure(id, 'conflict', 'protocol.conflict')
      }
      if (existing && existing.status === 'pending') {
        if (existing.intentHash !== intentHash) return failure(id, 'conflict', 'protocol.conflict')
        return failure(id, 'retry_later', 'protocol.retry_later', 1)
      }
      this.journal.record({
        plugin: request.plugin,
        key: request.key!,
        intentHash,
        status: 'pending',
        generation: record.generation,
      })
    }
    const settleJournal = (status: OperationStatus, response?: InvokeResponseV1) => {
      if (!journaled) return
      if (status === 'committed')
        this.journal.record({
          plugin: request.plugin,
          key: request.key!,
          intentHash,
          status,
          generation: record.generation,
          response,
        })
      else {
        const existing = this.journal.lookup(request.plugin, request.key!)
        if (existing)
          this.journal.record({ ...existing, status: 'superseded', response: undefined })
      }
    }

    const generationAtDispatch = record.generation
    const digestAtDispatch = record.approvedDigest
    const response = await runtime.invoke(request.plugin, message, command.kind)

    if (response.status !== 'accepted') {
      settleJournal('superseded')
      return {
        ...response,
        code: response.code ?? 'protocol.unavailable',
        correlationId: response.correlationId ?? id,
      }
    }
    const shape = validateProtocolMessageV1(response)
    if (!shape.ok || response.id !== id) {
      settleJournal('superseded')
      return failure(id, 'unavailable', 'protocol.unavailable')
    }

    // Commit fencing: the worker's answer commits only if the record
    // it was dispatched under is still the current truth.
    const fresh = service.records().find((entry) => entry.manifest.key === request.plugin)
    if (
      !fresh ||
      fresh.state !== 'enabled' ||
      fresh.generation !== generationAtDispatch ||
      fresh.approvedDigest !== digestAtDispatch
    ) {
      settleJournal('superseded')
      return failure(id, 'unavailable', 'protocol.unavailable')
    }

    // A08-fix-2 (B07 F-09): an accepted envelope whose result is a
    // protocol denial (the plugin refused the operation) is not a
    // committed operation. The response still returns as-is — the
    // invoke executed and the plugin's verdict is its result — but
    // the journal must not bind the caller's key to the denial as a
    // committed outcome: settle as superseded, so a corrected retry
    // under the same key dispatches fresh instead of replaying a
    // refusal as if it were the operation's result.
    if (protocolDenialFromResultV1((response as Record<string, unknown>).result)) {
      settleJournal('superseded')
      return response
    }

    settleJournal('committed', response)
    return response
  }

  /** Delivers a committed fact (protocol event) to a package worker. */
  async deliverEvent(
    plugin: string,
    event: EventMessageV1,
  ): Promise<{ delivered: boolean; duplicate: boolean; error?: string }> {
    const record = this.deps.service.records().find((entry) => entry.manifest.key === plugin)
    if (!record || record.state !== 'enabled')
      return {
        delivered: false,
        duplicate: false,
        error: `plugin ${plugin} is not effectively enabled; event ${event.event} was not delivered`,
      }
    return this.deps.runtime.deliverEvent(plugin, event)
  }
}
