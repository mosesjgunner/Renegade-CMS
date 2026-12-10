#!/usr/bin/env node
/**
 * V1-PERF-07: presentation bundle boundary gate.
 *
 * Extends the original two-route check (canonical public route excludes the
 * Puck editor; the builder route carries it in isolated chunks) to every
 * route the production build emits a client-reference manifest for.
 *
 * Method (build-output based, per plan PERF-07 — route size is never
 * inferred from all static chunks on disk):
 *   - discover every `(page|layout)_client-reference-manifest.js` under
 *     `.next/server/app` and classify its route;
 *   - detect heavy libraries two ways: module markers inside the manifest
 *     text (source/package paths Next records for each client component)
 *     and content fingerprints inside the JS chunks that manifest
 *     references;
 *   - enforce per-class rules: editor/admin-only code (Puck, Monaco, the
 *     Lexical editor stack, Yjs) must not reach ordinary public routes;
 *     HLS.js is forbidden everywhere except the community rooms surface,
 *     where it is a legitimate dynamically-loaded playback need;
 *   - the builder route MUST carry Puck (a missing editor is as much a
 *     failure as a leaked one — the original gate's second check);
 *   - report each manifest's referenced JS chunks with raw (decoded) and
 *     gzip (compressed-transfer estimate) sizes, and enforce per-route /
 *     per-class compressed-JS budgets from
 *     scripts/presentation-bundle-budgets.json where a budget is set
 *     (null = report only; budgets ratchet down deliberately, never up
 *     silently — see the budgets file header).
 *
 * Run after a production build: `npm run verify:presentation-bundles`.
 * The budgets path may be overridden with PERF_BUNDLE_BUDGETS (used by
 * tests/unit/perf07-bundle-gate.test.ts, which exercises this module
 * against synthetic manifest fixtures).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

/**
 * Heavy-library detection table. `manifest` markers are matched against
 * the client-reference manifest text (module paths Next records);
 * `chunks` fingerprints are matched against the content of the JS chunks
 * the manifest references. `chunkThreshold` is the number of DISTINCT
 * fingerprints that must hit before the library counts as present in
 * chunk content (HLS.js fingerprints are its surviving string-enum
 * literals; requiring two keeps a stray literal from convicting a route).
 */
export const LIBRARIES = {
  puck: {
    label: 'Puck visual editor (@puckeditor/core)',
    manifest: ['@puckeditor', 'VisualEditor.tsx', 'BuilderShell.tsx', 'puck-adapter'],
    chunks: ['@puckeditor', 'data-puck'],
    chunkThreshold: 1,
  },
  monaco: {
    label: 'Monaco editor (monaco-editor)',
    manifest: ['monaco-editor', '@monaco-editor'],
    chunks: ['monaco-editor', 'MonacoEnvironment'],
    chunkThreshold: 1,
  },
  lexical: {
    label: 'Lexical editor stack (@lexical/*, Payload richtext-lexical)',
    manifest: ['@lexical/', '@payloadcms/richtext-lexical'],
    chunks: ['@lexical/', 'LexicalEditor'],
    chunkThreshold: 1,
  },
  yjs: {
    label: 'Yjs collaboration runtime (yjs)',
    manifest: ['@lexical/yjs', 'y-protocols', '/yjs/'],
    chunks: [],
    chunkThreshold: 1,
  },
  hls: {
    label: 'HLS.js playback (hls.js)',
    manifest: ['hls.js'],
    chunks: [
      'fragParsingError',
      'manifestLoadError',
      'fragLoadError',
      'bufferStalledError',
      'levelLoadError',
      'keyLoadError',
    ],
    chunkThreshold: 2,
  },
}

/** Route prefixes whose surfaces are authenticated app tooling, not
 * ordinary public routes. Editor libraries are still forbidden there —
 * the class exists so budgets and reports can treat them separately. */
const APP_PREFIXES = [
  '(frontend)/admin',
  '(frontend)/studio',
  '(frontend)/graphics-studio',
  '(frontend)/social-studio',
  '(frontend)/messages',
  '(frontend)/notifications',
  '(frontend)/preferences',
  '(frontend)/moderation',
  '(frontend)/pos',
  '(frontend)/creator-release',
  '(frontend)/setup',
  '(frontend)/guided-setup',
  '(frontend)/enroll',
  '(frontend)/preview',
  '(frontend)/members/settings',
  '(frontend)/members/[handle]/studio',
]

/**
 * Classify a route by its app-directory path (POSIX separators, relative
 * to `.next/server/app`), e.g. `(frontend)/builder/[id]`.
 */
export function classifyRoute(routeId) {
  if (routeId.startsWith('(payload)')) return 'payload-admin'
  if (routeId === '(frontend)/builder/[id]') return 'builder'
  if (routeId.startsWith('(frontend)/builder')) return 'builder-preview'
  if (routeId.startsWith('(frontend)/rooms')) return 'rooms'
  if (APP_PREFIXES.some((prefix) => routeId === prefix || routeId.startsWith(`${prefix}/`)))
    return 'app'
  return 'public'
}

/** Libraries forbidden per route class. `builder` additionally REQUIRES
 * puck; `payload-admin` is Payload's own admin surface, where Monaco /
 * Lexical / Yjs are the sanctioned editor stack. */
export const FORBIDDEN_BY_CLASS = {
  public: ['puck', 'monaco', 'lexical', 'yjs', 'hls'],
  app: ['puck', 'monaco', 'lexical', 'yjs', 'hls'],
  'builder-preview': ['puck', 'monaco', 'lexical', 'yjs', 'hls'],
  rooms: ['puck', 'monaco', 'lexical', 'yjs'],
  builder: ['monaco', 'lexical', 'yjs', 'hls'],
  'payload-admin': ['puck'],
}

export const REQUIRED_BY_CLASS = {
  builder: ['puck'],
}

const MANIFEST_PATTERN = /^(page|layout)_client-reference-manifest\.js$/

/** Discover every client-reference manifest under the build's app dir. */
export function collectManifests(appDir) {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (MANIFEST_PATTERN.test(entry.name)) {
        found.push({
          routeId: relative(appDir, dir).split(sep).join('/'),
          kind: entry.name.startsWith('page') ? 'page' : 'layout',
          path: full,
        })
      }
    }
  }
  walk(appDir)
  return found.sort((a, b) => `${a.routeId}/${a.kind}`.localeCompare(`${b.routeId}/${b.kind}`))
}

const CHUNK_PATTERN = /static\/chunks\/[A-Za-z0-9_\-./]+\.(?:js|css)/g

/** Chunk paths (relative to `.next/`) a manifest references. */
export function extractChunkPaths(manifestText) {
  return [...new Set(manifestText.match(CHUNK_PATTERN) ?? [])]
}

/**
 * Detect library presence for one manifest. `chunkTexts` is the combined
 * readable content of the manifest's JS chunks (missing chunks are
 * reported separately by the caller and treated as absent here).
 */
export function detectLibraries(manifestText, chunkTexts) {
  /** @type {Record<string, boolean>} */
  const presence = {}
  for (const [id, lib] of Object.entries(LIBRARIES)) {
    const inManifest = lib.manifest.some((marker) => manifestText.includes(marker))
    const chunkHits = new Set(
      lib.chunks.filter((fingerprint) => chunkTexts.some((text) => text.includes(fingerprint))),
    )
    presence[id] = inManifest || chunkHits.size >= lib.chunkThreshold
  }
  return presence
}

/** Budget resolution: exact route wins, then class, then null (unset). */
export function resolveBudget(budgets, routeId, routeClass) {
  if (budgets?.routes && Object.prototype.hasOwnProperty.call(budgets.routes, routeId))
    return budgets.routes[routeId]
  if (budgets?.classes && Object.prototype.hasOwnProperty.call(budgets.classes, routeClass))
    return budgets.classes[routeClass]
  return null
}

/**
 * Verify a build tree. `rootDir` is the directory containing `.next`.
 * Returns { routes, violations } — routes carry per-manifest size data
 * (raw = decoded bytes, gzip = compressed-transfer estimate) summed over
 * the manifest's unique referenced JS chunks.
 */
export function verifyBuild({ rootDir, budgets }) {
  const nextDir = join(rootDir, '.next')
  const appDir = join(nextDir, 'server', 'app')
  if (!existsSync(appDir))
    throw new Error(
      `No build output at ${appDir}. Run a production build (npm run build) before this gate.`,
    )
  const manifests = collectManifests(appDir)
  const violations = []
  if (manifests.length === 0)
    violations.push('no client-reference manifests found under .next/server/app — build incomplete')

  const routes = manifests.map((entry) => {
    const routeClass = classifyRoute(entry.routeId)
    const manifestText = readFileSync(entry.path, 'utf8')
    const chunkPaths = extractChunkPaths(manifestText).filter((path) => path.endsWith('.js'))
    const chunkTexts = []
    let rawBytes = 0
    let gzipBytes = 0
    for (const chunkPath of chunkPaths) {
      const full = join(nextDir, chunkPath)
      if (!existsSync(full)) {
        violations.push(`${entry.routeId} (${entry.kind}): referenced chunk missing: ${chunkPath}`)
        continue
      }
      const content = readFileSync(full)
      chunkTexts.push(content.toString('utf8'))
      rawBytes += statSync(full).size
      gzipBytes += gzipSync(content).length
    }
    const presence = detectLibraries(manifestText, chunkTexts)
    for (const libId of FORBIDDEN_BY_CLASS[routeClass] ?? []) {
      if (presence[libId])
        violations.push(
          `${entry.routeId} (${entry.kind}, ${routeClass}): ${LIBRARIES[libId].label} ` +
            'reaches a route class where it is forbidden',
        )
    }
    for (const libId of REQUIRED_BY_CLASS[routeClass] ?? []) {
      if (!presence[libId])
        violations.push(
          `${entry.routeId} (${entry.kind}, ${routeClass}): required ${LIBRARIES[libId].label} ` +
            'is missing — the isolated editor surface lost its chunks',
        )
    }
    const budget = resolveBudget(budgets, entry.routeId, routeClass)
    if (budget !== null && budget !== undefined && gzipBytes > budget)
      violations.push(
        `${entry.routeId} (${entry.kind}, ${routeClass}): initial JS gzip estimate ` +
          `${gzipBytes} exceeds budget ${budget}`,
      )
    return {
      routeId: entry.routeId,
      kind: entry.kind,
      routeClass,
      jsChunks: chunkPaths.length,
      rawBytes,
      gzipBytes,
      budget: budget ?? null,
      presence,
    }
  })

  // The builder surface must exist at all — its absence means the build
  // dropped the route, which the per-manifest required check cannot see.
  if (!routes.some((route) => route.routeClass === 'builder'))
    violations.push('builder route manifest missing — (frontend)/builder/[id] not in build output')

  return { routes, violations }
}

export function loadBudgets() {
  const budgetsPath =
    process.env.PERF_BUNDLE_BUDGETS ??
    join(dirname(fileURLToPath(import.meta.url)), 'presentation-bundle-budgets.json')
  if (!existsSync(budgetsPath)) return { classes: {}, routes: {} }
  return JSON.parse(readFileSync(budgetsPath, 'utf8'))
}

function main() {
  const budgets = loadBudgets()
  const { routes, violations } = verifyBuild({ rootDir: process.cwd(), budgets })
  for (const route of routes) {
    const present = Object.entries(route.presence)
      .filter(([, value]) => value)
      .map(([id]) => id)
      .join(', ')
    console.log(
      `${route.routeId} (${route.kind}, ${route.routeClass}): ${route.jsChunks} JS chunks, ` +
        `${route.rawBytes} raw / ${route.gzipBytes} gzip bytes` +
        `${route.budget !== null ? `, budget ${route.budget}` : ''}` +
        `${present ? `, libraries: ${present}` : ''}`,
    )
  }
  if (violations.length) {
    console.error(`\nPresentation bundle boundary FAILED (${violations.length}):`)
    for (const violation of violations) console.error(`  - ${violation}`)
    process.exit(1)
  }
  console.log(
    `\nPresentation bundle boundary verified: ${routes.length} route manifests, ` +
      'no forbidden editor/admin-only code on ordinary routes.',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
