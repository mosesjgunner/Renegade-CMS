import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  canonicalJsonV1,
  RecordsChannelErrorV1,
  type ExtensionDescriptorV1,
  type ExtensionRecordsClientV1,
} from '../../../src/modules/extensions/contract-v1'

/**
 * EXTENSION-PRO A03-fix — the package entry contract, shared between
 * the authoring kit and (by construction) the host worker bootstrap.
 *
 * B06 found the seam this module closes: a package could pass the
 * kit's simulator and conformance 100% while being unable to enable
 * on the real host, because the kit never exercised the contract the
 * host's `package-worker-bootstrap.mjs` actually speaks:
 *
 * - the entry module is resolved from package.json (`renegade.entry`,
 *   then `main`) or the conventional source paths, in that order;
 * - the entry must export an extension definition — `extension`, or
 *   the default export's `extension`, or the default export itself —
 *   and anything else fails the worker launch with "plugin entry does
 *   not export an extension definition";
 * - the definition's `tools[]` (SDK `defineExtensionTool` shape:
 *   `manifest.name`, optional `manifest.permission`, an `execute`
 *   function) are bound to the descriptor's commands by full tool
 *   name, by permission key, or by the tool name's final segment;
 * - an invoke for a command no tool binds is answered
 *   `protocol.unavailable`, and a tool call is raced against the
 *   tool's declared timeout (default 5s);
 * - the dispatch context carries the operation's records client
 *   (A07-fix): the bootstrap binds a live client to the invoke's
 *   site and actor; kit dispatch carries the caller's client or the
 *   host-only refusal, because the kit has no host records store.
 *
 * Every rule below mirrors the bootstrap's own code path for path —
 * same candidate order, same extraction expression, same binding
 * precedence, same dispatch context and timeout rule, same response
 * promotion — so a package the kit accepts here is a package whose
 * worker the host can start and whose commands the host can serve.
 * The bootstrap remains the runtime authority; this module is the
 * kit-side mirror authors meet first, at validate / pack / simulate /
 * conformance time instead of at enable time on a real host.
 */

export type EntryContractIssue = { code: string; message: string }
export type EntryCommandBinding = { command: string; tool: string }

export type EntryContractReport = {
  ok: boolean
  /** The resolved entry path (package-relative), when one was found. */
  entry: string | null
  issues: readonly EntryContractIssue[]
  /** Commands the entry's tools bind, in descriptor order. */
  bindings: readonly EntryCommandBinding[]
  /** The extracted extension definition, when the entry exports one. */
  definition: Record<string, unknown> | null
}

type DescriptorShape = Pick<ExtensionDescriptorV1, 'plugin' | 'commands'>

type ToolShape = {
  manifest?: { name?: unknown; permission?: unknown; timeoutMs?: unknown }
  execute?: unknown
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null

/* ------------------------------------------------------------------ */
/* Entry resolution (bootstrap: package.json, then source paths)       */
/* ------------------------------------------------------------------ */

/** The bootstrap's entry candidates for a parsed package.json, in order. */
export function entryCandidatesFor(packageJson: unknown): string[] {
  const record = asRecord(packageJson)
  const renegade = asRecord(record?.renegade)
  return [
    renegade?.entry,
    record?.main,
    'src/index.ts',
    'src/index.mjs',
    'src/index.js',
    'index.ts',
    'index.mjs',
    'index.js',
  ].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0,
  )
}

const readPackageJson = (packageDir: string): unknown => {
  try {
    return JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  } catch {
    return {}
  }
}

/** The entry path the bootstrap would load for this directory, or null. */
export function resolvePackageEntry(packageDir: string): string | null {
  const candidates = entryCandidatesFor(readPackageJson(packageDir))
  return candidates.find((candidate) => existsSync(join(packageDir, candidate))) ?? null
}

/**
 * Loads the package entry exactly as the bootstrap does. Throws an
 * Error carrying the bootstrap's own diagnostic text on failure:
 * "no plugin entry found (looked for …)" or "plugin entry failed to
 * load: …".
 */
export async function loadPackageEntry(
  packageDir: string,
): Promise<{ entry: string; module: Record<string, unknown> }> {
  const candidates = entryCandidatesFor(readPackageJson(packageDir))
  const entry = candidates.find((candidate) => existsSync(join(packageDir, candidate)))
  if (!entry) throw new Error(`no plugin entry found (looked for ${candidates.join(', ')})`)
  try {
    const namespace = (await import(pathToFileURL(join(packageDir, entry)).href)) as Record<
      string,
      unknown
    >
    return { entry, module: namespace }
  } catch (error) {
    throw new Error(
      `plugin entry failed to load: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/* ------------------------------------------------------------------ */
/* Definition extraction + tool binding (the bootstrap's rules)        */
/* ------------------------------------------------------------------ */

/** The bootstrap's extraction: extension ?? default.extension ?? default. */
export function extractExtensionDefinition(entryModule: unknown): unknown {
  const namespace = asRecord(entryModule)
  if (!namespace) return undefined
  const fallback = asRecord(namespace.default)
  return namespace.extension ?? fallback?.extension ?? namespace.default
}

/** The bootstrap's command → tool map for one worker (one plugin). */
export function buildCommandToolMap(definition: unknown): Map<string, ToolShape> {
  const tools = new Map<string, ToolShape>()
  const record = asRecord(definition)
  const declared = Array.isArray(record?.tools) ? record.tools : []
  for (const raw of declared) {
    const tool = raw as ToolShape | null
    if (!tool?.manifest?.name || typeof tool.execute !== 'function') continue
    const name = tool.manifest.name as string
    if (!tools.has(name)) tools.set(name, tool)
    if (tool.manifest.permission && !tools.has(tool.manifest.permission as string))
      tools.set(tool.manifest.permission as string, tool)
    const shortName = name.split('.').pop()
    if (shortName && !tools.has(shortName)) tools.set(shortName, tool)
  }
  return tools
}

/** The bootstrap's invoke resolution for one command. */
export function resolveCommandTool(
  tools: ReadonlyMap<string, ToolShape>,
  commandId: string,
): ToolShape | undefined {
  return tools.get(commandId) ?? tools.get(commandId.split('.').pop() as string)
}

/**
 * The entry-shape half of the bootstrap contract, checked against a
 * loaded entry module: the definition must exist, and every command
 * the descriptor declares must bind to a tool — otherwise the host
 * worker either refuses to start or answers every invoke of the
 * unbound command with `protocol.unavailable`.
 */
export function inspectEntryModule(
  descriptor: DescriptorShape,
  entryModule: unknown,
  entry: string | null = null,
): EntryContractReport {
  const issues: EntryContractIssue[] = []
  const definition = extractExtensionDefinition(entryModule)
  if (!definition || typeof definition !== 'object') {
    issues.push({
      code: 'entry.no_extension_definition',
      message: 'plugin entry does not export an extension definition',
    })
    return { ok: false, entry, issues, bindings: [], definition: null }
  }
  const tools = buildCommandToolMap(definition)
  const bindings: EntryCommandBinding[] = []
  for (const command of descriptor.commands ?? []) {
    const tool = resolveCommandTool(tools, command.id)
    if (!tool) {
      issues.push({
        code: 'entry.command_unbound',
        message:
          `plugin entry binds no tool for descriptor command "${command.id}": ` +
          'the host worker would answer every invoke of this command with protocol.unavailable',
      })
      continue
    }
    bindings.push({ command: command.id, tool: tool.manifest?.name as string })
  }
  return {
    ok: issues.length === 0,
    entry,
    issues,
    bindings,
    definition: definition as Record<string, unknown>,
  }
}

/**
 * Loads a package directory's entry and inspects it against the
 * descriptor — the full kit-side entry check. Load failures become
 * issues carrying the bootstrap's diagnostic text, in the same class
 * the host reports at enable time.
 */
export async function checkPackageEntry(
  packageDir: string,
  descriptor: DescriptorShape,
): Promise<EntryContractReport> {
  let loaded: { entry: string; module: Record<string, unknown> }
  try {
    loaded = await loadPackageEntry(packageDir)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      entry: null,
      issues: [
        {
          code: message.startsWith('no plugin entry found')
            ? 'entry.not_found'
            : 'entry.load_failed',
          message,
        },
      ],
      bindings: [],
      definition: null,
    }
  }
  return inspectEntryModule(descriptor, loaded.module, loaded.entry)
}

/* ------------------------------------------------------------------ */
/* Dispatch (the bootstrap's runInvoke, mirrored)                      */
/* ------------------------------------------------------------------ */

export type EntryInvokeMessage = {
  id: string
  site: string
  actor: { id: string; grants: readonly string[] }
  action: string
  body?: Record<string, unknown>
}

/**
 * A07-fix: the records client kit dispatch puts on the context when
 * the caller supplies none. The real client is host-provided — the
 * bootstrap binds it to the operation being served and the host
 * answers over the worker channel — so kit dispatch, which has no
 * host, refuses every call by name rather than faking a store:
 * a tool that needs records in simulation must be given a client
 * (dispatchEntryCommand's `records` input), exactly as a tool that
 * needs a database is the deployment's to bind.
 */
export const hostOnlyRecordsClient = (): ExtensionRecordsClientV1 => {
  const refuse = (): Promise<never> =>
    Promise.reject(
      new RecordsChannelErrorV1(
        'records.store_unavailable',
        'the records channel is provided by the host worker runtime; kit dispatch has no host records store',
      ),
    )
  return {
    get: refuse,
    list: refuse,
    put: refuse,
    remove: refuse,
  }
}

export type EntryDispatchResult =
  | { status: 'accepted'; response: Record<string, unknown>; result: Record<string, unknown> }
  | { status: 'unavailable'; code: 'protocol.unavailable'; error?: string }

const RESERVED_RESPONSE_KEYS = new Set([
  'v',
  'id',
  'status',
  'result',
  'code',
  'correlationId',
  'retryAfterSeconds',
])

/**
 * Dispatches one invoke through the entry's bound tool with the
 * bootstrap's context, timeout race and response promotion. A command
 * no tool binds, a tool timeout and a tool throw all surface exactly
 * as the host worker surfaces them: `protocol.unavailable`.
 */
export async function dispatchEntryCommand(input: {
  descriptor: DescriptorShape
  definition: unknown
  message: EntryInvokeMessage
  /** A07-fix: the records client for the context; defaults to the host-only refusal. */
  records?: ExtensionRecordsClientV1
}): Promise<EntryDispatchResult> {
  const { descriptor, definition, message } = input
  const commands = new Map((descriptor.commands ?? []).map((command) => [command.id, command]))
  const tools = buildCommandToolMap(definition)
  const command = commands.get(message.action)
  const tool = command ? resolveCommandTool(tools, command.id) : undefined
  if (!tool) return { status: 'unavailable', code: 'protocol.unavailable' }
  const timeoutMs =
    typeof tool.manifest?.timeoutMs === 'number' && tool.manifest.timeoutMs > 0
      ? tool.manifest.timeoutMs
      : 5_000
  const context = {
    plugin: descriptor.plugin,
    site: message.site,
    actor: message.actor,
    action: message.action,
    requestId: message.id,
    records: input.records ?? hostOnlyRecordsClient(),
  }
  try {
    const output = await Promise.race([
      Promise.resolve().then(() =>
        (tool.execute as (body: unknown, context: unknown) => unknown)(message.body ?? {}, context),
      ),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`tool ${tool.manifest?.name} timed out`)), timeoutMs),
      ),
    ])
    const result = output && typeof output === 'object' ? (output as Record<string, unknown>) : {}
    const response: Record<string, unknown> = { v: 1, id: message.id, status: 'accepted', result }
    for (const [key, value] of Object.entries(result)) {
      if (RESERVED_RESPONSE_KEYS.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
        response[key] = value
    }
    return { status: 'accepted', response, result }
  } catch (error) {
    return {
      status: 'unavailable',
      code: 'protocol.unavailable',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/* ------------------------------------------------------------------ */
/* Host-shaped materialization                                         */
/* ------------------------------------------------------------------ */

/**
 * This SDK package's own root directory — the directory the host
 * links into a worker as `node_modules/@renegade/extension-sdk`.
 * Resolves identically from the source tree (`src/`) and from the
 * built bundle (`dist/`): the package root is one level up either way.
 */
export function extensionSdkPackageDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..')
}

/**
 * Materializes a package the way the host's runtime prepares a worker
 * directory: the archive's files, the reviewed descriptor staged
 * beside the code as `descriptor.json`, and the SDK linked in as the
 * package's only `node_modules` entry. An entry checked here runs
 * against exactly the module resolution the host gives it — an
 * unbundled third-party import that resolves in the author's own
 * directory does NOT resolve here, and fails the load just as it
 * fails on the host (B06 finding F-02).
 */
export function materializePackageDir(input: {
  targetDir: string
  files: readonly { path: string; contents: string }[]
  /** When given, staged beside the code exactly as the host stages it. */
  descriptor?: ExtensionDescriptorV1
  sdkPackageDir?: string
}): string {
  const { targetDir, files, descriptor } = input
  mkdirSync(targetDir, { recursive: true })
  for (const file of files) {
    const target = join(targetDir, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.contents, 'utf8')
  }
  if (descriptor)
    writeFileSync(join(targetDir, 'descriptor.json'), `${canonicalJsonV1(descriptor)}\n`, 'utf8')
  const sdkLink = join(targetDir, 'node_modules', '@renegade', 'extension-sdk')
  mkdirSync(dirname(sdkLink), { recursive: true })
  if (!existsSync(sdkLink))
    symlinkSync(input.sdkPackageDir ?? extensionSdkPackageDir(), sdkLink, 'junction')
  return targetDir
}
