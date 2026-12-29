/**
 * EXTENSION-PRO A05 — self-host CLI for native module profiles.
 *
 *   npm run modules:profile -- show    [--profile-file <path>] [--modules <list>]
 *   npm run modules:profile -- plan    [--profile-file <path>] --modules <list>
 *   npm run modules:profile -- export  --modules <list>
 *   npm run modules:profile -- apply   [--profile-file <path>] --modules <list> [--accept-missing-dependencies]
 *   npm run modules:profile -- rollback [--profile-file <path>]
 *
 * `show` reports the adapter's picture: the profile staged in the
 * profile file (requested) versus the profile this process booted
 * with (registered), per module. `apply` runs the constrained
 * operator apply job (preflight → backup → write → restart request →
 * readiness probe → rollback on failure) against the profile file —
 * the same job managed deployments run. It never edits .env files:
 * the profile file is the only artifact it writes, and boot reads it
 * via RENEGADE_MODULE_PROFILE_FILE (see module-profile-file.ts).
 * Without --profile-file, the path comes from
 * RENEGADE_MODULE_PROFILE_FILE (default ./module-profile.json).
 */
import { copyFile } from 'node:fs/promises'

import { loadConfig } from '../modules/core/config'
import { registeredPayloadDomains } from '../modules/payload-domains'
import {
  exportModuleProfile,
  planModuleProfile,
  type ModuleProfilePlan,
} from '../modules/module-adapter'
import {
  createDeploymentApplyEffects,
  createFileProfileStore,
  latestProfileBackup,
  runModuleApplyJob,
} from '../modules/module-apply'
import { readModuleProfileFile, resolveEnabledModules } from '../modules/module-profile-file'
import { parseEnabledModules, type ModuleId } from '../modules/module-registry'

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function fail(message: string): never {
  console.error(`module-profile: ${message}`)
  process.exit(1)
}

const command = process.argv[2]
if (!command || !['show', 'plan', 'export', 'apply', 'rollback'].includes(command))
  fail('usage: module-profile <show|plan|export|apply|rollback> [options]')

const profilePath =
  value('--profile-file') ?? process.env.RENEGADE_MODULE_PROFILE_FILE ?? './module-profile.json'

const full = registeredPayloadDomains(loadConfig())
const running = resolveEnabledModules(process.env)

function printPlan(plan: ModuleProfilePlan): void {
  console.log(`running (registered): ${plan.current.join(', ') || 'floor'}`)
  console.log(`requested:            ${plan.requested.join(', ') || 'floor'}`)
  for (const entry of plan.modules) {
    if (entry.requestedState === 'disabled' && entry.registeredState === 'unregistered') continue
    console.log(
      `  ${entry.id}: requested=${entry.requestedState} registered=${entry.registeredState} effective=${entry.effectiveState}` +
        (entry.missingDependencies.length
          ? ` missing-dependencies=${entry.missingDependencies.join(',')}`
          : '') +
        (entry.prunedFields.length ? ` pruned-fields=${entry.prunedFields.length}` : ''),
    )
  }
  console.log(
    `diff: +modules [${plan.diff.addedModules.join(', ')}] -modules [${plan.diff.removedModules.join(', ')}] ` +
      `+collections ${plan.diff.addedCollections.length} -collections ${plan.diff.removedCollections.length} ` +
      `+tasks ${plan.diff.addedTasks.length} -tasks ${plan.diff.removedTasks.length}`,
  )
  console.log(`migration required: ${plan.migrationRequired} — ${plan.migrationReason}`)
  console.log(`restart required:   ${plan.restartRequired} — ${plan.restartReason}`)
  for (const diagnostic of plan.diagnostics)
    console.log(`  [${diagnostic.severity}] ${diagnostic.code}: ${diagnostic.message}`)
}

if (command === 'export') {
  const modulesRaw = value('--modules')
  if (modulesRaw === undefined) fail('export requires --modules <list>')
  try {
    process.stdout.write(exportModuleProfile(parseEnabledModules(modulesRaw)))
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
} else if (command === 'show') {
  const staged = await readModuleProfileFile(profilePath)
  const requestedRaw = value('--modules')
  const requested: Set<ModuleId> =
    requestedRaw !== undefined
      ? parseEnabledModules(requestedRaw)
      : new Set(staged?.modules ?? running)
  console.log(`profile file: ${profilePath}${staged ? '' : ' (absent — floor)'}`)
  printPlan(planModuleProfile({ full, current: running, requested }))
} else if (command === 'plan') {
  const modulesRaw = value('--modules')
  if (modulesRaw === undefined) fail('plan requires --modules <list>')
  printPlan(planModuleProfile({ full, current: running, requestedRaw: modulesRaw }))
} else if (command === 'apply') {
  const modulesRaw = value('--modules')
  if (modulesRaw === undefined) fail('apply requires --modules <list>')
  const store = createFileProfileStore(profilePath)
  const record = await runModuleApplyJob({
    full,
    store,
    effects: createDeploymentApplyEffects({ profilePath, full }),
    requestedRaw: modulesRaw,
    actor: { id: value('--actor') ?? 'cli-operator', isOperator: true },
    acceptMissingDependencies: process.argv.includes('--accept-missing-dependencies'),
  })
  for (const step of record.steps) console.log(`  [${step.status}] ${step.name}: ${step.detail}`)
  console.log(
    `apply ${record.status}: ${record.before?.join(', ') || 'floor'} -> ${record.after?.join(', ') || 'floor'} (correlation ${record.correlationId})`,
  )
  if (record.status === 'applied')
    console.log(
      'Restart the deployment to register the new profile (a restart request marker was written next to the profile file).',
    )
  if (record.status !== 'applied') process.exit(1)
} else if (command === 'rollback') {
  const backup = await latestProfileBackup(profilePath)
  if (!backup) fail(`no backup found for ${profilePath}`)
  await copyFile(backup, profilePath)
  const restored = await readModuleProfileFile(profilePath)
  console.log(
    `rolled back ${profilePath} from ${backup}: modules = ${restored?.modules.join(', ') || 'floor'}. Restart the deployment to register it.`,
  )
}
