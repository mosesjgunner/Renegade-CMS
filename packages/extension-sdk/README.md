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

## CLI

```sh
# Validate a manifest JSON file (exit 0 = valid, non-zero prints issues)
npx renegade-extension validate manifest.json

# Validate + write a deterministic .repkg archive for an extension dir
npx renegade-extension pack ./my-extension
```

The `.repkg` archive is a JSON document (sorted keys, per-file sha256
checksums, one archive digest) — packing the same directory twice
produces byte-identical output.
