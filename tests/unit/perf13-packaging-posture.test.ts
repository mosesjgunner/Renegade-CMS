import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

/**
 * V1-PERF-13: build / Docker / installation packaging posture.
 *
 * These tests pin the packaging contracts that keep non-runtime content
 * out of the shipped image and the standalone artifact, keep production
 * secrets fail-closed in the Compose stack, and keep the envelope-proof
 * workflow manual-only (it must never become a push/PR gate). They read
 * the shipped files as text/YAML — the artifact and image themselves are
 * produced by CI (see docs/v1/perf/evidence/PERF-13/), because this rig
 * cannot run the production build or Docker.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8')

function dockerStage(dockerfile: string, stage: string): string {
  const marker = `AS ${stage}`
  const start = dockerfile.indexOf(marker)
  expect(start, `Dockerfile stage ${stage}`).toBeGreaterThan(-1)
  const rest = dockerfile.slice(start)
  const nextFrom = rest.indexOf('\nFROM ', 1)
  return nextFrom === -1 ? rest : rest.slice(0, nextFrom)
}

describe('PERF-13 Dockerfile posture', () => {
  const dockerfile = read('Dockerfile')

  it('builds the production dependency tree without dev or peer tooling, then prunes what npm installs anyway', () => {
    const stage = dockerStage(dockerfile, 'production-dependencies')
    expect(stage).toContain('npm ci --omit=dev --omit=peer')
    for (const pruned of [
      'node_modules/typescript',
      'node_modules/@playwright',
      'node_modules/playwright',
      'node_modules/playwright-core',
    ]) {
      expect(stage, `production-dependencies prunes ${pruned}`).toContain(pruned)
    }
    expect(stage).toMatch(/rm -rf node_modules\/typescript/)
  })

  it('pins the rebuilt esbuild executable to a checksummed upstream tarball', () => {
    const stage = dockerStage(dockerfile, 'esbuild-runtime')
    expect(stage).toMatch(/ADD --checksum=sha256:[a-f0-9]{64}/)
  })

  it('runner stage ships the runtime set and no non-runtime trees', () => {
    const stage = dockerStage(dockerfile, 'runner')
    const copySources = [...stage.matchAll(/^COPY --from=\S+ \S+ (\S+) /gm)].map((m) => m[1])
    expect(copySources.length).toBeGreaterThan(0)
    for (const source of copySources) {
      expect(source, `runner must not copy ${source}`).not.toMatch(
        /(^|\/)(docs|tests|fixtures)(\/|$)/,
      )
    }
    for (const required of [
      '/app/.next/standalone',
      '/app/node_modules',
      '/app/src',
      '/app/docker',
      '/app/theme-packages',
      '/app/build-provenance.json',
    ]) {
      expect(copySources, `runner copies ${required}`).toContain(required)
    }
  })
})

describe('PERF-13 .dockerignore posture', () => {
  it('keeps history, docs and dependency trees out of the build context', () => {
    const lines = read('.dockerignore')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    for (const excluded of ['.git', 'docs', 'node_modules', '.next']) {
      expect(lines, `.dockerignore excludes ${excluded}`).toContain(excluded)
    }
  })
})

describe('PERF-13 build.mjs packaging posture', () => {
  const buildScript = read('scripts/build.mjs')

  it('prunes the non-runtime trees the standalone tracer pulls in', () => {
    expect(buildScript).toContain("for (const tree of ['docs', 'tests', 'fixtures'])")
    expect(buildScript).toContain('rmSync(resolve(standalone, tree)')
  })

  it('emits provenance, SBOM and the artifact manifest with the build', () => {
    expect(buildScript).toContain('generate-sbom.mjs')
    expect(buildScript).toContain('sbom.cdx.json')
    expect(buildScript).toContain('build-provenance.json')
    expect(buildScript).toContain('artifact-manifest.json')
    expect(buildScript).toContain('artifactTreeSha256')
  })
})

describe('PERF-13 compose.production.yaml posture', () => {
  const raw = read('compose.production.yaml')
  const doc = parseYaml(raw) as {
    services: Record<
      string,
      {
        image?: string
        healthcheck?: { test?: unknown }
        deploy?: { resources?: { limits?: { memory?: string } } }
      }
    >
  }

  it('defines the expected production services, each with an image', () => {
    expect(Object.keys(doc.services).sort()).toEqual([
      'email-account-worker',
      'media-heavy',
      'media-worker',
      'migrate',
      'postgres',
      'renegade-web',
      'renegade-worker',
    ])
    for (const [name, service] of Object.entries(doc.services)) {
      expect(service.image, `${name} declares an image`).toBeTruthy()
    }
  })

  it('gives every long-running service a healthcheck (migrate is one-shot)', () => {
    for (const [name, service] of Object.entries(doc.services)) {
      if (name === 'migrate') continue
      expect(service.healthcheck?.test, `${name} healthcheck`).toBeTruthy()
    }
  })

  it('keeps the profiled media services under explicit memory limits', () => {
    // Main's truth today: only the two media profiles carry limits. The
    // whole-stack envelope config is PERF-12's delivery; when it merges,
    // this test extends — it must not assert an unmerged state.
    expect(doc.services['media-worker']?.deploy?.resources?.limits?.memory).toBe(
      '${MEDIA_WORKER_MEMORY_LIMIT:-768M}',
    )
    expect(doc.services['media-heavy']?.deploy?.resources?.limits?.memory).toBe(
      '${VIDEO_MEMORY_LIMIT:-2G}',
    )
  })

  it('fails closed on missing production secrets and build identity', () => {
    for (const required of [
      '${POSTGRES_PASSWORD:?',
      '${PAYLOAD_SECRET:?',
      '${APP_URL:?',
      '${PROXY_MODE:?',
      '${BUILD_SHA:?',
    ]) {
      expect(raw, `compose requires ${required}`).toContain(required)
    }
  })
})

describe('PERF-13 envelope workflow posture', () => {
  const raw = read('.github/workflows/envelope.yml')
  const doc = parseYaml(raw) as {
    on: Record<string, unknown>
    jobs: Record<string, unknown>
  }

  it('is manual-dispatch only — never a push or pull-request gate', () => {
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch'])
    expect(raw).not.toContain('pull_request')
  })

  it('wires the compose live execution and the PERF-00 envelope legs', () => {
    expect(Object.keys(doc.jobs).sort()).toEqual(['compose-live', 'envelope-legs'])
    expect(raw).toContain('compose.production.yaml')
    expect(raw).toContain('tests/perf-00/envelope-reproof.sh')
    expect(raw).toContain('--driver docker')
  })
})
