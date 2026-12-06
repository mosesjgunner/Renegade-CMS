/**
 * Builds the standalone SDK bundles.
 *
 * Runtime: esbuild bundles `src/index.ts` / `src/cli.ts` (which
 * re-export the canonical modules from the repository's
 * `src/modules/extensions`) into single-file ESM bundles under `dist/`,
 * with `semver` inlined — the published package has zero runtime
 * dependencies and imports nothing outside its own dist.
 *
 * Types: the repository's TypeScript compiler emits declarations for
 * the same module graph into `dist/types/`; `dist/index.d.ts`
 * re-exports the package entry's declarations from there.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = join(packageDir, '..', '..')
const dist = join(packageDir, 'dist')
mkdirSync(dist, { recursive: true })

const shared = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
}

await build({
  ...shared,
  entryPoints: [join(packageDir, 'src/index.ts')],
  outfile: join(dist, 'index.js'),
})
await build({
  ...shared,
  entryPoints: [join(packageDir, 'src/cli.ts')],
  outfile: join(dist, 'cli.js'),
  banner: { js: '#!/usr/bin/env node' },
})
chmodSync(join(dist, 'cli.js'), 0o755)

const tsc = join(repoRoot, 'node_modules', '.bin', 'tsc')
const types = spawnSync(
  tsc,
  [
    '--declaration',
    '--emitDeclarationOnly',
    '--skipLibCheck',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--target',
    'es2022',
    '--rootDir',
    repoRoot,
    '--outDir',
    join(dist, 'types'),
    join(packageDir, 'src/index.ts'),
  ],
  { stdio: 'inherit' },
)
if (types.status !== 0) {
  console.error('declaration emit failed')
  process.exit(types.status ?? 1)
}
writeFileSync(
  join(dist, 'index.d.ts'),
  `export * from './types/packages/extension-sdk/src/index'\n`,
)
console.log('extension-sdk build complete')
