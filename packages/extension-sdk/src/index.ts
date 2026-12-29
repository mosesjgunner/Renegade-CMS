/**
 * @renegade/extension-sdk — public authoring surface for Renegade
 * extensions.
 *
 * ONE source of truth: this entry re-exports the canonical contracts,
 * validators, and authoring helpers from `src/modules/extensions` in the
 * Renegade CMS repository. The package build (esbuild, see
 * `scripts/build.mjs`) bundles those modules into a standalone
 * `dist/index.js`, so published consumers get the exact same code the
 * server runs — never a copied fork of the contract types.
 */
export * from '../../../src/modules/extensions/contracts'
export {
  CapabilityRegistry,
  redactDiagnostic,
  validateEnable,
  validateExtensionManifest,
} from '../../../src/modules/extensions/registry'
export type { InstalledExtensionEntry } from '../../../src/modules/extensions/registry'
export * from '../../../src/modules/extensions/sdk'
export * from '../../../src/modules/extensions/contract-v1'
export * from '../../../src/modules/extensions/contract-v1-schemas'
export {
  AgentToolRuntime,
  RENEGRADE_TOOL_MANIFESTS,
} from '../../../src/modules/extensions/agent-runtime'
export type { RegisteredTool, ToolExecutor } from '../../../src/modules/extensions/agent-runtime'
export {
  ExtensionLifecycleService,
  InMemoryExtensionRecordStore,
  extensionManifestDigest,
} from '../../../src/modules/extensions/lifecycle'
export type {
  DiscoveredExtension,
  ExtensionLifecycleEnvironment,
  ExtensionLifecycleHooks,
  ExtensionLifecycleState,
  ExtensionRecord,
  ExtensionRecordStore,
  ExtensionSource,
} from '../../../src/modules/extensions/lifecycle'
export * from './archive'
export * from './kit'
export * from './entry-contract'
export * from './simulate'
export * from './conformance'
