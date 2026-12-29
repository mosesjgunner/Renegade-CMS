import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { PayloadRegistrations } from './core/payload-domains'
import {
  planModuleProfile,
  preflightModuleProfile,
  type ModuleDiagnostic,
  type ModuleProfilePlan,
} from './module-adapter'
import {
  readModuleProfileFile,
  writeModuleProfileFile,
  type ModuleProfileFileData,
} from './module-profile-file'
import { gatePayloadRegistrations, type ModuleId } from './module-registry'

/**
 * EXTENSION-PRO A05 — the constrained operator apply job for native
 * module profiles (managed deployments).
 *
 * An approved profile goes through exactly these steps, in order:
 * preflight → backup → write profile → controlled restart → readiness
 * probe → (on any failure after the write) rollback to the backed-up
 * profile. The job is constrained in three ways:
 *
 * - Actor: only an operator (deployment-level) actor may apply. Site
 *   admins and tenants are refused before anything is read or written
 *   — module profiles are deployment-scoped, never per-site.
 * - Target: the job writes exactly one artifact, the managed profile
 *   file (module-profile-file.ts). It never mutates .env files or any
 *   other environment file, and no browser request reaches it
 *   directly.
 * - Profile: the requested set must pass the adapter's preflight
 *   (known modules, manifest/registration schema agreement,
 *   collection-count limit, dependency closure complete unless the
 *   operator explicitly accepts field pruning).
 *
 * Effects (backup / restart / readiness probe) are injectable so the
 * job's semantics are testable without a supervisor; the deployment
 * defaults below use the filesystem for backup, a restart-request
 * marker for the controlled restart (the deployment supervisor owns
 * the actual process restart — the job cannot restart its own
 * process), and a registration-level readiness probe.
 */

export type ModuleApplyStatus =
  | 'refused'
  | 'preflight-failed'
  | 'applied'
  | 'rolled-back'
  | 'rollback-failed'

export type ModuleApplyStep = {
  name: 'preflight' | 'backup' | 'write' | 'restart' | 'readiness' | 'rollback'
  status: 'ok' | 'failed' | 'skipped'
  detail: string
}

export type ModuleApplyRecord = {
  correlationId: string
  status: ModuleApplyStatus
  actorId: string
  requestedRaw: string
  before: ModuleId[] | null
  after: ModuleId[] | null
  backupRef: string | null
  steps: ModuleApplyStep[]
  diagnostics: ModuleDiagnostic[]
  startedAt: string
  finishedAt: string
}

export type ModuleProfileData = ModuleProfileFileData

export interface ModuleProfileStore {
  read(): Promise<ModuleProfileData | null>
  write(data: ModuleProfileData): Promise<void>
  /** Remove the profile entirely (the pre-apply state may be "no profile file"). */
  clear(): Promise<void>
  writeJournal(record: ModuleApplyRecord): Promise<void>
  readJournal(): Promise<ModuleApplyRecord | null>
}

export type ModuleApplyEffects = {
  backup(current: ModuleProfileData | null): Promise<{ ref: string }>
  restart(profile: ModuleProfileData): Promise<void>
  readinessProbe(profile: ModuleProfileData): Promise<{ ok: boolean; detail: string }>
  now?: () => Date
}

export function createMemoryProfileStore(
  initial: ModuleProfileData | null,
): ModuleProfileStore & { journal: ModuleApplyRecord | null } {
  const state: { profile: ModuleProfileData | null; journal: ModuleApplyRecord | null } = {
    profile: initial,
    journal: null,
  }
  return {
    get journal() {
      return state.journal
    },
    async read() {
      return state.profile
    },
    async write(data) {
      state.profile = data
    },
    async clear() {
      state.profile = null
    },
    async writeJournal(record) {
      state.journal = record
    },
    async readJournal() {
      return state.journal
    },
  }
}

/** Filesystem store: profile file + sibling apply journal + timestamped backups. */
export function createFileProfileStore(profilePath: string): ModuleProfileStore {
  const journalPath = `${profilePath}.apply-journal.json`
  return {
    async read() {
      return readModuleProfileFile(profilePath)
    },
    async write(data) {
      await writeModuleProfileFile(profilePath, data)
    },
    async clear() {
      await rm(profilePath, { force: true })
    },
    async writeJournal(record) {
      await mkdir(path.dirname(journalPath), { recursive: true })
      await writeFile(journalPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    },
    async readJournal() {
      try {
        return JSON.parse(await readFile(journalPath, 'utf8')) as ModuleApplyRecord
      } catch {
        return null
      }
    },
  }
}

/**
 * Deployment-default effects. Backup copies the current profile file
 * next to itself with a timestamp; restart writes a restart-request
 * marker the deployment supervisor acts on; the readiness probe
 * re-gates the composed registrations under the new profile and
 * verifies manifest agreement and the collection-count guard — the
 * same checks a boot performs before Payload starts.
 */
export function createDeploymentApplyEffects(input: {
  profilePath: string
  full: PayloadRegistrations
}): ModuleApplyEffects {
  const markerPath = `${input.profilePath}.restart-requested.json`
  return {
    async backup(current) {
      if (!current) return { ref: 'none (no prior profile file)' }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const backupPath = `${input.profilePath}.backup-${stamp}.json`
      await copyFile(input.profilePath, backupPath)
      return { ref: backupPath }
    },
    async restart(profile) {
      await writeFile(
        markerPath,
        `${JSON.stringify(
          { requestedAt: new Date().toISOString(), modules: profile.modules },
          null,
          2,
        )}\n`,
        'utf8',
      )
    },
    async readinessProbe(profile) {
      try {
        const gated = gatePayloadRegistrations(input.full, {
          enabled: new Set(profile.modules),
        })
        return {
          ok: true,
          detail: `Profile gates cleanly: ${gated.collections.length} collections, ${gated.globals.length} globals, ${gated.tasks.length} tasks would register.`,
        }
      } catch (error) {
        return {
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}

/** Find the newest backup file for a profile path (CLI rollback helper). */
export async function latestProfileBackup(profilePath: string): Promise<string | null> {
  const directory = path.dirname(profilePath)
  const base = path.basename(profilePath)
  let entries: string[]
  try {
    entries = await readdir(directory)
  } catch {
    return null
  }
  const backups = entries.filter((entry) => entry.startsWith(`${base}.backup-`)).sort()
  const newest = backups[backups.length - 1]
  return newest ? path.join(directory, newest) : null
}

export async function runModuleApplyJob(input: {
  full: PayloadRegistrations
  store: ModuleProfileStore
  effects: ModuleApplyEffects
  requestedRaw: string
  actor: { id: string; isOperator: boolean }
  acceptMissingDependencies?: boolean
}): Promise<ModuleApplyRecord> {
  const now = input.effects.now ?? (() => new Date())
  const startedAt = now().toISOString()
  const steps: ModuleApplyStep[] = []
  const record: ModuleApplyRecord = {
    correlationId: randomUUID(),
    status: 'preflight-failed',
    actorId: input.actor.id,
    requestedRaw: input.requestedRaw,
    before: null,
    after: null,
    backupRef: null,
    steps,
    diagnostics: [],
    startedAt,
    finishedAt: startedAt,
  }
  const finish = async (status: ModuleApplyStatus): Promise<ModuleApplyRecord> => {
    record.status = status
    record.finishedAt = now().toISOString()
    await input.store.writeJournal(record).catch(() => undefined)
    return record
  }

  if (!input.actor.isOperator) {
    record.diagnostics.push({
      severity: 'error',
      code: 'forbidden',
      message:
        'Module profiles are deployment-scoped. Only an operator actor may apply one; ' +
        'site admins and tenants cannot change the deployment profile.',
    })
    return finish('refused')
  }

  const before = await input.store.read()
  record.before = before ? [...before.modules] : null
  const current = new Set<ModuleId>(before?.modules ?? [])
  const plan: ModuleProfilePlan = planModuleProfile({
    full: input.full,
    current,
    requestedRaw: input.requestedRaw,
  })
  const errors = preflightModuleProfile(plan, {
    acceptMissingDependencies: input.acceptMissingDependencies,
  })
  record.diagnostics = plan.diagnostics
  if (errors.length) {
    steps.push({
      name: 'preflight',
      status: 'failed',
      detail: errors.map((entry) => entry.message).join(' '),
    })
    return finish('preflight-failed')
  }
  steps.push({ name: 'preflight', status: 'ok', detail: 'Profile validated against the registry.' })
  record.after = plan.requested

  const nextProfile: ModuleProfileData = {
    version: 1,
    modules: plan.requested,
    updatedAt: now().toISOString(),
    updatedBy: input.actor.id,
  }

  const rollback = async (reason: string): Promise<ModuleApplyRecord> => {
    try {
      if (before) await input.store.write(before)
      else await input.store.clear()
      await input.effects.restart(before ?? { ...nextProfile, modules: [] })
      const probe = await input.effects.readinessProbe(before ?? { ...nextProfile, modules: [] })
      steps.push({
        name: 'rollback',
        status: probe.ok ? 'ok' : 'failed',
        detail: `${reason} Restored ${before ? `profile [${before.modules.join(', ')}]` : 'floor (no profile file)'}; readiness after rollback: ${probe.detail}`,
      })
      return finish(probe.ok ? 'rolled-back' : 'rollback-failed')
    } catch (error) {
      steps.push({
        name: 'rollback',
        status: 'failed',
        detail: `${reason} Rollback failed: ${error instanceof Error ? error.message : String(error)}`,
      })
      return finish('rollback-failed')
    }
  }

  try {
    const backup = await input.effects.backup(before)
    record.backupRef = backup.ref
    steps.push({ name: 'backup', status: 'ok', detail: `Backup: ${backup.ref}` })
  } catch (error) {
    steps.push({
      name: 'backup',
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error),
    })
    return finish('preflight-failed')
  }

  try {
    await input.store.write(nextProfile)
    steps.push({
      name: 'write',
      status: 'ok',
      detail: `Profile written: [${nextProfile.modules.join(', ') || 'floor'}].`,
    })
  } catch (error) {
    steps.push({
      name: 'write',
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error),
    })
    return finish('preflight-failed')
  }

  try {
    await input.effects.restart(nextProfile)
    steps.push({
      name: 'restart',
      status: 'ok',
      detail: 'Controlled restart requested for the new profile.',
    })
  } catch (error) {
    steps.push({
      name: 'restart',
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error),
    })
    return rollback('Controlled restart failed.')
  }

  const probe = await input.effects.readinessProbe(nextProfile)
  steps.push({ name: 'readiness', status: probe.ok ? 'ok' : 'failed', detail: probe.detail })
  if (!probe.ok) return rollback('Readiness probe failed after restart.')

  return finish('applied')
}
