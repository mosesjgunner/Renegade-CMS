import type { ExtensionManifest, ProviderAdapter, ToolManifest } from './contracts'
import { EXTENSION_CONTRACT_VERSION } from './contracts'
import type { RegisteredTool } from './agent-runtime'
import type { ExtensionLifecycleHooks } from './lifecycle'
import { PACKAGE_CORE_VERSION, PACKAGE_SCHEMA_VERSION } from '../packages/contracts'
import { validateExtensionManifest } from './registry'

export type ExtensionJob<Input extends Record<string, unknown> = Record<string, unknown>> = {
  slug: string
  input: Input
  queue: string
  run: (input: Input) => Promise<void>
}
export type ExtensionMigration = { version: string; up: () => Promise<void> }
export type ExtensionTool = RegisteredTool
export type ExtensionDefinition = {
  manifest: ExtensionManifest
  hooks?: ExtensionLifecycleHooks
  jobs?: readonly ExtensionJob[]
  migrations?: readonly ExtensionMigration[]
  /** Agent tools contributed while the extension is enabled. */
  tools?: readonly ExtensionTool[]
}
/** Authoring helper for reviewed, server-deployed extensions. */
export function defineExtension(definition: ExtensionDefinition): ExtensionDefinition {
  const manifest: ExtensionManifest = {
    ...definition.manifest,
    contractVersion: definition.manifest.contractVersion ?? EXTENSION_CONTRACT_VERSION,
    migrations: {
      ...definition.manifest.migrations,
      versions:
        definition.migrations?.map((migration) => migration.version) ??
        definition.manifest.migrations.versions,
    },
  }
  const issues = validateExtensionManifest(manifest)
  if (issues.length)
    throw new Error(
      `Invalid extension manifest:\n${issues.map((issue) => `- ${issue}`).join('\n')}`,
    )
  return { ...definition, manifest }
}
export const defineConfigSchema = (version: number, jsonSchema: Record<string, unknown>) => ({
  version,
  jsonSchema,
})
export const registerCapabilities = <T extends readonly ExtensionManifest['provides'][number][]>(
  capabilities: T,
) => capabilities
export const defineProviderAdapter = (adapter: ProviderAdapter): ProviderAdapter => adapter
export const defineExtensionJob = <Input extends Record<string, unknown>>(
  job: ExtensionJob<Input>,
) => job
export const defineExtensionMigration = (migration: ExtensionMigration) => migration
export const defineExtensionTool = (tool: ExtensionTool): ExtensionTool => tool
export type { ToolManifest }
/**
 * Test environment derived from the actual package contract constants
 * (PACKAGE_CORE_VERSION / PACKAGE_SCHEMA_VERSION), never literals, so
 * the fixture environment tracks the shipped contract versions.
 */
export const extensionTestEnvironment = () => ({
  coreVersion: PACKAGE_CORE_VERSION,
  schemaVersion: PACKAGE_SCHEMA_VERSION,
  grantedPermissions: [] as readonly string[],
  now: () => '2026-08-29T00:00:00.000Z',
})
