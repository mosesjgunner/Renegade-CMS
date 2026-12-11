/**
 * HARD-14 / HC-136: fixture-only network posture for the unit
 * suite.
 *
 * Wired as a vitest setup file for the unit project. It wraps the
 * global `fetch` so any call to a non-loopback host fails loudly:
 * unit tests prove behavior against fixtures, stubs, and loopback
 * servers they start themselves — never against a live provider,
 * and never with a real credential. The audit behind this guard
 * found no unit file calling a non-loopback host (the suite's only
 * fetches target loopback test servers); this guard keeps that
 * true by construction instead of by convention.
 *
 * Tests that explicitly stub `fetch` themselves (vi.stubGlobal and
 * friends) replace the wrapper with their own fixture, which is
 * the sanctioned pattern — the guard governs unstubbed traffic.
 * Node's http/https modules are not intercepted: no unit file uses
 * them for outbound calls (audited in HARD-14), and the fetch
 * surface is where provider SDKs in this tree resolve.
 *
 * Scoping: one vitest config serves both suites in this repo, so
 * the guard activates only when the running file lives under
 * tests/unit/. Integration files (which legitimately use locally
 * trusted fixture hostnames, e.g. the rc02 TLS peer) are untouched.
 */
import { afterAll, beforeAll, expect } from 'vitest'

const realFetch = globalThis.fetch
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'])
let active = false

function hostOf(input: unknown): string {
  try {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as { url?: string })?.url
    return raw ? new URL(raw).hostname : ''
  } catch {
    return ''
  }
}

beforeAll(() => {
  const testPath = expect.getState().testPath ?? ''
  if (!testPath.includes('/tests/unit/')) return
  active = true
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    const host = hostOf(input)
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new Error(
        `unit-network-guard: blocked non-loopback fetch to "${host || '(unparseable)'}" — ` +
          'unit tests use fixtures and loopback servers only (HARD-14 HC-136)',
      )
    }
    return realFetch(input as never, init as never)
  }) as typeof fetch
})

afterAll(() => {
  if (active) globalThis.fetch = realFetch
})
