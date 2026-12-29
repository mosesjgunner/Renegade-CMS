# @renegade/extension-sdk

Authoring SDK for Renegade extensions — the same contracts, validators,
and lifecycle the Renegade server runs, packaged for extension authors.

**One source of truth:** this package does not fork the extension
contracts. Its sources re-export the canonical modules from
`src/modules/extensions` in the Renegade CMS repository, and the build
(esbuild) bundles them into a standalone `dist/` with zero runtime
dependencies.

## Install

```sh
npm install @renegade/extension-sdk
```

## Author an extension

```ts
import { defineExtension, defineExtensionTool } from '@renegade/extension-sdk'

export const extension = defineExtension({
  manifest: {
    key: 'acme.word-count',
    version: '1.0.0',
    family: 'module',
    compatibleCore: '^0.1.0',
    compatibleSchema: '^1.0.0',
    dependencies: [],
    conflicts: [],
    provides: [],
    requires: [],
    permissions: ['tools.word-count'],
    configSchema: { version: 1, jsonSchema: { type: 'object' } },
    migrations: { owner: 'acme.word-count', versions: [] },
    failureMode: 'degraded',
    dataOwner: 'acme.word-count',
    exportOwner: 'acme.word-count',
    retention: 'module-owned',
    uninstall: 'retain',
    budget: {
      baseline: 'none',
      peak: 'none',
      separateWorker: false,
      externalProvider: false,
      concurrency: 1,
      degradedMode: 'unavailable',
    },
  },
  tools: [
    defineExtensionTool({
      manifest: {
        name: 'acme.word-count',
        version: 1,
        input: { text: 'string' },
        output: { words: 'number' },
        permission: 'tools.word-count',
        dataSensitivity: 'public',
        rateLimit: '60/min',
        idempotency: 'none',
        approval: 'never',
        timeoutMs: 5000,
        audit: 'required',
        rollback: 'none',
      },
      execute: async (input) => ({
        words: String(input.text ?? '')
          .split(/\s+/)
          .filter(Boolean).length,
      }),
    }),
  ],
})
```

`defineExtension` validates the manifest with
`validateExtensionManifest` and throws with every issue listed when the
manifest is invalid. Tools declared on a definition are registered into
the server's `AgentToolRuntime` while the extension is enabled and
unregistered when it is disabled or uninstalled.

## CLI — the authoring kit (EXTENSION-PRO A03)

```sh
# Scaffold a minimal plugin (manifest, descriptor, typed source, tests, docs)
npx renegade-extension init ./my-extension --key example.my-extension

# Validate a manifest, a v1 descriptor, or a whole plugin directory
# (exit 0 = valid, non-zero prints every issue, descriptor issues coded)
npx renegade-extension validate manifest.json
npx renegade-extension validate descriptor.json
npx renegade-extension validate ./my-extension

# Validate + write a deterministic .repkg archive and its build inventory
npx renegade-extension pack ./my-extension

# Inspect an archive: integrity, inventory, entry safety, digest binding
npx renegade-extension inspect my-extension-0.1.0.repkg descriptor.json

# Run the plugin through the real lifecycle locally (simulator)
npx renegade-extension simulate ./my-extension

# Run the conformance cases, optionally against the A01 fixture corpus
npx renegade-extension conformance [--fixtures <dir>]
```

The `.repkg` archive is a JSON document (sorted keys, per-file sha256
checksums, one archive digest) — packing the same directory twice
produces byte-identical output. `pack` also writes a build inventory
(`<archive>.inventory.json`: every file, its size and checksum, and
the archive digest).

Pack rules (enforced, not advisory):

- **Nothing is dropped by directory name.** Pack archives every
  file in the plugin directory except the structural entries that
  are never content (`node_modules`, `.git`, the descriptor, the
  author's lockfile, and prior `.repkg` outputs). Runtime code under
  a `dist/` directory — a vendored dependency's layout, or a
  compiled plugin's own output — packs like any other content
  (A03-fix-2; a name-based `dist` skip once truncated such archives
  silently).
- **The descriptor is never packed.** `descriptor.json` is staging
  metadata that lives next to the artifact; its `publisher.digest` is
  bound to the archive digest by the operator at staging time.
- **No path escapes.** Symlinks are refused and every packed file must
  resolve inside the plugin directory; archive entries with absolute
  paths, backslashes or `..` segments are rejected at inspect time.
- **No executable entries.** Native binaries, shell scripts and
  shebang-led files are refused — the v1 format carries JS/TS source
  and data only.
- **No private signing material.** Key files (`.pem`, `.key`, `id_rsa`,
  …) and any content carrying a `PRIVATE KEY` block are refused.
  Signing keys live outside packages, always.

The **simulator** drives a descriptor through the actual
`ExtensionLifecycleService` (recorded review, digest binding,
effective-state derivation, restart hydration) plus the frozen invoke
gate, entirely locally. Its results are simulator evidence, not
integration evidence.

**The entry contract (A03-fix).** Directory `validate`, `pack` and
`simulate` also exercise the contract the host's worker bootstrap
actually speaks, because a package can satisfy every descriptor rule
while its entry can never run (B06 findings F-01/F-02): the package
is materialized the way the host prepares a worker directory —
archive files, the descriptor staged beside the code, and this SDK
linked in as the only `node_modules` entry — and the entry is loaded
and checked there. The entry must export an extension definition
(`extension`, or the default export), and every command the
descriptor declares must bind to one of the definition's tools (by
full tool name, permission key, or final name segment — the
bootstrap's binding rules). A manifest-only entry, a command no tool
serves, or an entry importing a package the host does not materialize
(such as an unbundled `pg`) fails with the host's own diagnostics at
kit time. `simulate` additionally dispatches each declared command
through its bound tool, with the bootstrap's context and timeout
rules. Conformance pins these rules with built-in cases
(`runConformanceCases` for the entry shape, `runEntryDispatchCases`
for dispatch).

The **conformance** runner checks the kit against the frozen v1
contract: the valid scaffold must validate and every rejection case
(oversized, unsupported major, incompatible SDK range, unauthorized
grant, cyclic set, altered manifest, path escape, executable entry,
private key material) must actually reject. With `--fixtures` it also
runs a directory of A01 fixtures (valid descriptors, invalid
descriptors/sets, protocol samples).
