import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  classifyRoute,
  detectLibraries,
  resolveBudget,
  verifyBuild,
} from '../../scripts/verify-presentation-bundles.mjs'

/**
 * V1-PERF-07: presentation bundle boundary gate.
 *
 * The gate (scripts/verify-presentation-bundles.mjs) runs against build
 * output, which this suite cannot produce — so it is exercised here
 * against synthetic `.next` fixture trees: client-reference manifests and
 * chunk files with known contents. These tests pin the gate's RULES
 * (classification, forbidden/required libraries per route class, budget
 * resolution and enforcement); the run against a real production build
 * is recorded in docs/v1/perf/evidence/PERF-07/.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const gateScript = join(repoRoot, 'scripts', 'verify-presentation-bundles.mjs')

const fixtureRoots: string[] = []

function makeFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'perf07-gate-'))
  fixtureRoots.push(root)
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const manifest = (body: string) => `globalThis.__RSC_MANIFEST = {} // ${body}`
const CLEAN_CHUNK = 'console.log("ordinary first-party code")'
const PUCK_MANIFEST = manifest('"[project]/src/modules/public/BuilderShell.tsx" "@puckeditor/core"')
const CLEAN_BUILDER = {
  '.next/server/app/(frontend)/builder/[id]/page_client-reference-manifest.js': PUCK_MANIFEST,
  '.next/server/app/(frontend)/page_client-reference-manifest.js':
    manifest('"static/chunks/home.js"'),
  '.next/static/chunks/home.js': CLEAN_CHUNK,
}

describe('classifyRoute (V1-PERF-07)', () => {
  it('classifies the plan route set', () => {
    expect(classifyRoute('(frontend)')).toBe('public')
    expect(classifyRoute('(frontend)/[...path]')).toBe('public')
    expect(classifyRoute('(frontend)/articles/[slug]')).toBe('public')
    expect(classifyRoute('(frontend)/store/[slug]')).toBe('public')
    expect(classifyRoute('(frontend)/community')).toBe('public')
    expect(classifyRoute('(frontend)/login')).toBe('public')
    expect(classifyRoute('(frontend)/members/[handle]')).toBe('public')
    expect(classifyRoute('(frontend)/admin/commerce')).toBe('app')
    expect(classifyRoute('(frontend)/members/settings')).toBe('app')
    expect(classifyRoute('(frontend)/members/[handle]/studio')).toBe('app')
    expect(classifyRoute('(frontend)/studio/media-edit')).toBe('app')
    expect(classifyRoute('(frontend)/builder/[id]')).toBe('builder')
    expect(classifyRoute('(frontend)/builder/[id]/preview')).toBe('builder-preview')
    expect(classifyRoute('(frontend)/rooms/[roomId]')).toBe('rooms')
    expect(classifyRoute('(payload)/admin/[[...segments]]')).toBe('payload-admin')
    expect(classifyRoute('(embed)/podcasts/episodes/[slug]/embed')).toBe('public')
  })
})

describe('detectLibraries (V1-PERF-07)', () => {
  it('detects manifest module markers', () => {
    const presence = detectLibraries(PUCK_MANIFEST, [])
    expect(presence.puck).toBe(true)
    expect(presence.monaco).toBe(false)
    expect(detectLibraries(manifest('"node_modules/yjs/dist/yjs.mjs"'), []).yjs).toBe(true)
    expect(detectLibraries(manifest('"@lexical/react/LexicalComposer"'), []).lexical).toBe(true)
    expect(detectLibraries(manifest('"hls.js/dist/hls.mjs"'), []).hls).toBe(true)
  })

  it('requires two distinct HLS chunk fingerprints, so one stray literal cannot convict', () => {
    expect(detectLibraries('', ['throw new Error("fragLoadError")']).hls).toBe(false)
    expect(detectLibraries('', ['"fragLoadError"', '"manifestLoadError"']).hls).toBe(true)
  })

  it('detects chunk fingerprints for puck and monaco', () => {
    expect(detectLibraries('', ['<div data-puck-component="x">']).puck).toBe(true)
    expect(detectLibraries('', ['self.MonacoEnvironment = {}']).monaco).toBe(true)
  })
})

describe('verifyBuild (V1-PERF-07)', () => {
  it('passes a clean fixture build and reports sizes', () => {
    const root = makeFixture(CLEAN_BUILDER)
    const { routes, violations } = verifyBuild({ rootDir: root, budgets: {} })
    expect(violations).toEqual([])
    const home = routes.find((route) => route.routeId === '(frontend)')
    expect(home?.jsChunks).toBe(1)
    expect(home?.rawBytes).toBe(CLEAN_CHUNK.length)
    expect(home?.gzipBytes).toBeGreaterThan(0)
  })

  it('fails when editor code reaches the canonical public route', () => {
    const root = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/[...path]/page_client-reference-manifest.js': manifest(
        '"[project]/src/modules/presentation/VisualEditor.tsx"',
      ),
    })
    const { violations } = verifyBuild({ rootDir: root, budgets: {} })
    expect(violations.some((v) => v.includes('[...path]') && v.includes('Puck'))).toBe(true)
  })

  it('fails when a public route chunk carries the Monaco editor', () => {
    const root = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/page_client-reference-manifest.js': manifest(
        '"static/chunks/home.js" "static/chunks/editor.js"',
      ),
      '.next/static/chunks/editor.js': 'import "monaco-editor/esm/vs/editor/editor.api"',
    })
    const { violations } = verifyBuild({ rootDir: root, budgets: {} })
    expect(violations.some((v) => v.includes('Monaco'))).toBe(true)
  })

  it('allows HLS fingerprints only on the rooms surface', () => {
    const hlsChunk = '"fragLoadError" "manifestLoadError" "bufferStalledError"'
    const rooms = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/rooms/[roomId]/page_client-reference-manifest.js':
        manifest('"static/chunks/room.js"'),
      '.next/static/chunks/room.js': hlsChunk,
    })
    expect(verifyBuild({ rootDir: rooms, budgets: {} }).violations).toEqual([])

    const store = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/store/page_client-reference-manifest.js':
        manifest('"static/chunks/room.js"'),
      '.next/static/chunks/room.js': hlsChunk,
    })
    const { violations } = verifyBuild({ rootDir: store, budgets: {} })
    expect(violations.some((v) => v.includes('HLS'))).toBe(true)
  })

  it('allows the Payload admin editor stack but forbids Puck there', () => {
    const admin = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(payload)/admin/[[...segments]]/page_client-reference-manifest.js':
        manifest('"monaco-editor" "@lexical/yjs" "@payloadcms/richtext-lexical"'),
    })
    expect(verifyBuild({ rootDir: admin, budgets: {} }).violations).toEqual([])

    const leaked = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(payload)/admin/[[...segments]]/page_client-reference-manifest.js':
        manifest('"@puckeditor/core"'),
    })
    const { violations } = verifyBuild({ rootDir: leaked, budgets: {} })
    expect(violations.some((v) => v.includes('payload-admin') && v.includes('Puck'))).toBe(true)
  })

  it('fails when the builder loses its editor or is missing entirely', () => {
    const noPuck = makeFixture({
      '.next/server/app/(frontend)/builder/[id]/page_client-reference-manifest.js':
        manifest('"static/chunks/home.js"'),
      '.next/static/chunks/home.js': CLEAN_CHUNK,
    })
    expect(
      verifyBuild({ rootDir: noPuck, budgets: {} }).violations.some((v) => v.includes('required')),
    ).toBe(true)

    const noBuilder = makeFixture({
      '.next/server/app/(frontend)/page_client-reference-manifest.js': manifest(''),
    })
    expect(
      verifyBuild({ rootDir: noBuilder, budgets: {} }).violations.some((v) =>
        v.includes('builder route manifest missing'),
      ),
    ).toBe(true)
  })

  it('enforces a route budget when one is set, and only then', () => {
    const root = makeFixture(CLEAN_BUILDER)
    expect(verifyBuild({ rootDir: root, budgets: {} }).violations).toEqual([])
    const { violations } = verifyBuild({
      rootDir: root,
      budgets: { routes: { '(frontend)': 8 } },
    })
    expect(violations.some((v) => v.includes('exceeds budget'))).toBe(true)
    expect(resolveBudget({ routes: { '(frontend)': 8 } }, '(frontend)', 'public')).toBe(8)
    expect(resolveBudget({ classes: { public: 42 } }, '(frontend)', 'public')).toBe(42)
    expect(resolveBudget({}, '(frontend)', 'public')).toBeNull()
  })

  it('fails when a referenced chunk is missing from the build', () => {
    const root = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/page_client-reference-manifest.js':
        manifest('"static/chunks/gone.js"'),
    })
    const { violations } = verifyBuild({ rootDir: root, budgets: {} })
    expect(violations.some((v) => v.includes('referenced chunk missing'))).toBe(true)
  })
})

describe('gate CLI (V1-PERF-07)', () => {
  it('exits 0 on a clean fixture and 1 on a leaking one', () => {
    const clean = makeFixture(CLEAN_BUILDER)
    execFileSync(process.execPath, [gateScript], { cwd: clean, stdio: 'pipe' })

    const leaking = makeFixture({
      ...CLEAN_BUILDER,
      '.next/server/app/(frontend)/[...path]/page_client-reference-manifest.js':
        manifest('"BuilderShell.tsx"'),
    })
    expect(() =>
      execFileSync(process.execPath, [gateScript], { cwd: leaking, stdio: 'pipe' }),
    ).toThrow()
  })
})
