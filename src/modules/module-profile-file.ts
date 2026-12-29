import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { parseEnabledModules, type ModuleId } from './module-registry'

/**
 * EXTENSION-PRO A05 — the managed module profile file.
 *
 * A deployment's module profile normally lives in the RENEGADE_MODULES
 * env var, read once at boot. Managed deployments instead point
 * RENEGADE_MODULE_PROFILE_FILE at a JSON profile file that the A05
 * operator apply job (module-apply.ts) writes — atomically, with a
 * backup — and that the boot path reads here. The file is a dedicated
 * managed artifact: the apply path never edits .env files or any
 * other environment file, and nothing in the browser can reach it
 * (the admin surface talks to the apply job, never to the filesystem).
 *
 * Boot precedence (resolveEnabledModules):
 * 1. RENEGADE_MODULES, when set to a non-empty value — an explicit
 *    operator override always wins (this is also what
 *    `npm run generate:types` forces to "all").
 * 2. The profile file named by RENEGADE_MODULE_PROFILE_FILE, when it
 *    exists. A malformed file fails loud: silently booting floor
 *    would hide an operator's staged profile.
 * 3. Floor (no optional modules).
 */

export const MODULE_PROFILE_FILE_ENV = 'RENEGADE_MODULE_PROFILE_FILE'

export type ModuleProfileFileData = {
  version: 1
  modules: ModuleId[]
  updatedAt: string
  updatedBy: string
}

export function parseModuleProfileFile(text: string, source: string): ModuleProfileFileData {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Module profile file ${source} is not valid JSON.`)
  }
  const data = parsed as Partial<ModuleProfileFileData>
  if (data.version !== 1)
    throw new Error(
      `Module profile file ${source} has unsupported version ${JSON.stringify(data.version)}. Expected 1.`,
    )
  if (!Array.isArray(data.modules) || data.modules.some((entry) => typeof entry !== 'string'))
    throw new Error(`Module profile file ${source} must carry a "modules" array of module ids.`)
  // Reuse the registry parser so unknown ids fail with the registry's
  // own message, identical to a bad RENEGADE_MODULES value.
  const modules = [...parseEnabledModules(data.modules.join(','))].sort()
  return {
    version: 1,
    modules,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : '',
  }
}

/** Synchronous read for the boot path. Returns null when the file does not exist. */
export function readModuleProfileFileSync(filePath: string): ModuleProfileFileData | null {
  if (!existsSync(filePath)) return null
  return parseModuleProfileFile(readFileSync(filePath, 'utf8'), filePath)
}

export async function readModuleProfileFile(
  filePath: string,
): Promise<ModuleProfileFileData | null> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return parseModuleProfileFile(text, filePath)
}

/** Atomic write: temp file in the same directory, then rename over the target. */
export async function writeModuleProfileFile(
  filePath: string,
  data: ModuleProfileFileData,
): Promise<void> {
  const sorted: ModuleProfileFileData = { ...data, modules: [...data.modules].sort() }
  await mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}`
  await writeFile(tempPath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
  await rename(tempPath, filePath)
}

/** The enabled-module set for a boot, per the precedence documented above. */
export function resolveEnabledModules(
  env: Readonly<Record<string, string | undefined>>,
): Set<ModuleId> {
  const explicit = (env.RENEGADE_MODULES ?? '').trim()
  if (explicit) return parseEnabledModules(explicit)
  const profilePath = (env[MODULE_PROFILE_FILE_ENV] ?? '').trim()
  if (profilePath) {
    const profile = readModuleProfileFileSync(profilePath)
    if (profile) return new Set(profile.modules)
  }
  return new Set()
}
