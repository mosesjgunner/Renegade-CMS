import type { ImportAdapterKey } from '../contracts'
import type {
  MigrationAdapterConversion,
  MigrationArtifactKind,
  MigrationFieldMapping,
  MigrationRecordKind,
} from './contracts'
import {
  BBPRESS_BUNDLE_KIND,
  BBPRESS_DEFAULT_MAPPINGS,
  BBPRESS_OPERATOR_INSTRUCTIONS,
  convertBbPressExport,
  inspectBbPressExport,
} from './bbpress'
import {
  DISCOURSE_BUNDLE_KIND,
  DISCOURSE_DEFAULT_MAPPINGS,
  DISCOURSE_OPERATOR_INSTRUCTIONS,
  convertDiscourseExport,
  inspectDiscourseExport,
} from './discourse'
import {
  PHPBB_BUNDLE_KIND,
  PHPBB_DEFAULT_MAPPINGS,
  PHPBB_OPERATOR_INSTRUCTIONS,
  convertPhpbbExport,
  inspectPhpbbExport,
} from './phpbb'
import {
  FACEBOOK_GROUP_BUNDLE_KIND,
  FACEBOOK_GROUP_DEFAULT_MAPPINGS,
  FACEBOOK_GROUP_OPERATOR_INSTRUCTIONS,
  convertFacebookGroupBundle,
  inspectFacebookGroupBundle,
} from './facebook-groups'
import {
  GHOST_BUNDLE_KIND,
  GHOST_DEFAULT_MAPPINGS,
  GHOST_OPERATOR_INSTRUCTIONS,
  convertGhostExport,
  inspectGhostExport,
} from './ghost'
import { MigrationInputError } from './parse'

/**
 * CSI-05B — the migration adapter registry: the plug-in interface
 * CSI-05C–05F adapters register into.
 *
 * An adapter is a pre-conversion, nothing more. It turns supplied
 * source material into the generic per-kind datasets the existing
 * intake gate already knows how to process, and it runs BEFORE that
 * gate: normalization, the §5 forbidden-field refusal, the M02 dry
 * run, pinned-plan approval and the allowlisted writers all apply to
 * an adapter's output exactly as they apply to a direct CSV/JSON
 * upload. Adapters do not write canonical records, do not publish,
 * and do not send anything; a step with no supported automated path
 * surfaces as a manual handoff task, never as a fake delivery.
 *
 * Registration contract for a new adapter:
 *  - `key` is the register key. A migration project whose
 *    sourceSystem equals the key is served by this adapter, and the
 *    key is what lands in envelopes/writer provenance as
 *    sourceSystem.
 *  - `frameworkKey` is the adapter's key in the portability
 *    framework register (IMPORT_ADAPTERS in ../contracts.ts). Plan
 *    building cross-checks every dataset through the framework under
 *    this key — a parameter, never a hard-coded constant — so the
 *    framework's hard rules (no marketing enrollment, no financial
 *    finalization, review flags) bind every adapter equally.
 *  - `bundleKinds` names artifact kinds whose single supplied file
 *    the adapter splits into several datasets (empty for adapters
 *    whose uploads are already one file per record kind).
 *  - `defaultMappings` lets an adapter ship its schema's mapping so
 *    an operator needs no column mapping for a native export; the
 *    operator's explicit mapping always wins where one is given.
 *  - `preConvert` must be pure and bounded (the upload already
 *    passed the hostile-input text gate in parse.ts) and must
 *    account for every source record it saw: converted, rejected,
 *    duplicate, or unresolved (M03 reconciliation).
 */
export type MigrationAdapter = {
  key: string
  label: string
  frameworkKey: ImportAdapterKey
  acceptedFormats: readonly ('csv' | 'json')[]
  bundleKinds: readonly MigrationArtifactKind[]
  supportedKinds: readonly MigrationRecordKind[]
  defaultMappings: Partial<Record<MigrationRecordKind, readonly MigrationFieldMapping[]>>
  operatorInstructions: string
  preConvert: (input: {
    format: 'csv' | 'json'
    recordKind: MigrationArtifactKind
    rows: readonly Record<string, unknown>[]
    sourceText: string
  }) => MigrationAdapterConversion
  /** Inventory for a bundle artifact at upload time (bundle adapters only). */
  inspectBundle?: (sourceText: string) => {
    headers: string[]
    rowCount: number
    warnings: string[]
  }
}

const emptyConversion = (
  datasets: MigrationAdapterConversion['datasets'],
  sourceRecords: number,
): MigrationAdapterConversion => ({
  datasets,
  rejected: [],
  duplicates: [],
  unresolved: [],
  manualTasks: [],
  warnings: [],
  sourceRecords,
  generated: 0,
})

/**
 * The generic CSV/JSON adapter — 05A's importer, now the first
 * registered adapter through this interface. Its pre-conversion is
 * the identity: an uploaded file already IS one dataset of its
 * declared kind, and the operator supplies the mapping. Behavior is
 * unchanged from CSI-05A; its suites are the regression proof.
 */
export const GENERIC_MIGRATION_ADAPTER: MigrationAdapter = {
  key: 'json-csv',
  label: 'Generic CSV/JSON export',
  frameworkKey: 'json-csv',
  acceptedFormats: ['csv', 'json'],
  bundleKinds: [],
  supportedKinds: ['suppression', 'member', 'post', 'forum-section', 'forum', 'topic', 'reply'],
  defaultMappings: {},
  operatorInstructions:
    'Upload one CSV or JSON file per record kind and map its columns to the destination fields. Members arrive as invitation candidates only; nothing is published or sent by an import.',
  preConvert: ({ recordKind, rows }) =>
    emptyConversion(
      [{ kind: recordKind as MigrationRecordKind, rows: rows.map((row) => ({ ...row })) }],
      rows.length,
    ),
}

/**
 * Facebook Groups (CSI-05B) — assisted migration from organizer-
 * supplied material only. See facebook-groups.ts for the supplied
 * format and its authorization rules.
 */
export const FACEBOOK_GROUPS_ADAPTER: MigrationAdapter = {
  key: 'facebook-groups',
  label: 'Facebook Groups (assisted, supplied export)',
  frameworkKey: 'facebook-groups',
  acceptedFormats: ['json'],
  bundleKinds: [FACEBOOK_GROUP_BUNDLE_KIND],
  supportedKinds: ['suppression', 'member', 'post', 'forum-section', 'forum', 'topic', 'reply'],
  defaultMappings: FACEBOOK_GROUP_DEFAULT_MAPPINGS,
  operatorInstructions: FACEBOOK_GROUP_OPERATOR_INSTRUCTIONS,
  preConvert: ({ recordKind, sourceText }) => {
    if (recordKind !== FACEBOOK_GROUP_BUNDLE_KIND)
      throw new MigrationInputError(
        'The Facebook Groups adapter accepts a single supplied bundle file. Upload the bundle with record kind "facebook-group-bundle".',
      )
    return convertFacebookGroupBundle(sourceText)
  },
  inspectBundle: (sourceText) => inspectFacebookGroupBundle(sourceText),
}

/**
 * bbPress (CSI-05E) — owner-supplied structured export of a
 * WordPress site's bbPress forums. See bbpress.ts for the supplied
 * format and the plain scope call: bbPress forum data only, NOT a
 * WordPress migration.
 */
export const BBPRESS_ADAPTER: MigrationAdapter = {
  key: 'bbpress',
  label: 'bbPress (owner-supplied structured export)',
  frameworkKey: 'bbpress-export',
  acceptedFormats: ['json'],
  bundleKinds: [BBPRESS_BUNDLE_KIND],
  supportedKinds: ['suppression', 'member', 'post', 'forum-section', 'forum', 'topic', 'reply'],
  defaultMappings: BBPRESS_DEFAULT_MAPPINGS,
  operatorInstructions: BBPRESS_OPERATOR_INSTRUCTIONS,
  preConvert: ({ recordKind, sourceText }) => {
    if (recordKind !== BBPRESS_BUNDLE_KIND)
      throw new MigrationInputError(
        'The bbPress adapter accepts a single supplied structured export file. Upload the export with record kind "bbpress-bundle".',
      )
    return convertBbPressExport(sourceText)
  },
  inspectBundle: (sourceText) => inspectBbPressExport(sourceText),
}

/**
 * Discourse (CSI-05C) — owner-authorized structured export assembled
 * from Discourse's own admin tooling. See discourse.ts for the
 * supplied format, the input-format call (never the native backup
 * dump) and its exclusion rules.
 */
export const DISCOURSE_ADAPTER: MigrationAdapter = {
  key: 'discourse',
  label: 'Discourse (owner-supplied structured export)',
  frameworkKey: 'discourse-export',
  acceptedFormats: ['json'],
  bundleKinds: [DISCOURSE_BUNDLE_KIND],
  supportedKinds: ['suppression', 'member', 'post', 'forum-section', 'forum', 'topic', 'reply'],
  defaultMappings: DISCOURSE_DEFAULT_MAPPINGS,
  operatorInstructions: DISCOURSE_OPERATOR_INSTRUCTIONS,
  preConvert: ({ recordKind, sourceText }) => {
    if (recordKind !== DISCOURSE_BUNDLE_KIND)
      throw new MigrationInputError(
        'The Discourse adapter accepts a single supplied structured export file. Upload the export with record kind "discourse-bundle".',
      )
    return convertDiscourseExport(sourceText)
  },
  inspectBundle: (sourceText) => inspectDiscourseExport(sourceText),
}

/**
 * phpBB (CSI-05D) — owner-supplied structured export assembled
 * from the board owner's own backup-derived data. See phpbb.ts
 * for the supplied format and its credential-refusal rules.
 */
export const PHPBB_ADAPTER: MigrationAdapter = {
  key: 'phpbb',
  label: 'phpBB (owner-supplied structured export)',
  frameworkKey: 'phpbb-export',
  acceptedFormats: ['json'],
  bundleKinds: [PHPBB_BUNDLE_KIND],
  supportedKinds: ['suppression', 'member', 'post', 'forum-section', 'forum', 'topic', 'reply'],
  defaultMappings: PHPBB_DEFAULT_MAPPINGS,
  operatorInstructions: PHPBB_OPERATOR_INSTRUCTIONS,
  preConvert: ({ recordKind, sourceText }) => {
    if (recordKind !== PHPBB_BUNDLE_KIND)
      throw new MigrationInputError(
        'The phpBB adapter accepts a single supplied structured export file. Upload the export with record kind "phpbb-bundle".',
      )
    return convertPhpbbExport(sourceText)
  },
  inspectBundle: (sourceText) => inspectPhpbbExport(sourceText),
}

/**
 * Ghost (CSI-05F) — the owner's own native Ghost JSON export.
 * Posts/pages become articles, tags are declared preserved,
 * authors are attribution only, and members become invitation
 * candidates only under the deliberate register expansion recorded
 * in ghost.ts and in the framework register entry. See ghost.ts.
 */
export const GHOST_ADAPTER: MigrationAdapter = {
  key: 'ghost',
  label: 'Ghost (native JSON export)',
  frameworkKey: 'ghost-export',
  acceptedFormats: ['json'],
  bundleKinds: [GHOST_BUNDLE_KIND],
  supportedKinds: ['member', 'post'],
  defaultMappings: GHOST_DEFAULT_MAPPINGS,
  operatorInstructions: GHOST_OPERATOR_INSTRUCTIONS,
  preConvert: ({ recordKind, sourceText }) => {
    if (recordKind !== GHOST_BUNDLE_KIND)
      throw new MigrationInputError(
        'The Ghost adapter accepts a single native Ghost export file. Upload the export with record kind "ghost-export-bundle".',
      )
    return convertGhostExport(sourceText)
  },
  inspectBundle: (sourceText) => inspectGhostExport(sourceText),
}

export const MIGRATION_ADAPTERS: readonly MigrationAdapter[] = [
  GENERIC_MIGRATION_ADAPTER,
  FACEBOOK_GROUPS_ADAPTER,
  BBPRESS_ADAPTER,
  DISCOURSE_ADAPTER,
  PHPBB_ADAPTER,
  GHOST_ADAPTER,
]

const ADAPTERS_BY_KEY = new Map(MIGRATION_ADAPTERS.map((adapter) => [adapter.key, adapter]))

/**
 * Resolve the adapter serving a project. Projects created before
 * the registry (or with a free-text source system like
 * 'generic-export') resolve to null and are served by the generic
 * adapter with their recorded sourceSystem untouched — the 05A
 * behavior, preserved verbatim.
 */
export function resolveMigrationAdapter(sourceSystem: string): MigrationAdapter | null {
  return ADAPTERS_BY_KEY.get(sourceSystem) ?? null
}

export function migrationAdapterForProject(sourceSystem: string): {
  adapter: MigrationAdapter
  /** The sourceSystem stamped on envelopes and writer provenance. */
  sourceSystem: string
} {
  const adapter = resolveMigrationAdapter(sourceSystem)
  return adapter
    ? { adapter, sourceSystem: adapter.key }
    : { adapter: GENERIC_MIGRATION_ADAPTER, sourceSystem }
}

export function migrationBundleKinds(): readonly MigrationArtifactKind[] {
  return MIGRATION_ADAPTERS.flatMap((adapter) => adapter.bundleKinds)
}

export function adapterForBundleKind(kind: MigrationArtifactKind): MigrationAdapter | undefined {
  return MIGRATION_ADAPTERS.find((adapter) =>
    (adapter.bundleKinds as readonly string[]).includes(kind),
  )
}
