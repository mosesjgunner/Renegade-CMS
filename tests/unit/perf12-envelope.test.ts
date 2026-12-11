import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/**
 * PERF-12 envelope posture: the production Compose stack is the
 * appliance's cgroup contract. Every long-running service must carry
 * an explicit, operator-overridable memory limit, and the shipped
 * defaults must stay inside the documented profile envelope
 * (docs/PRODUCTION_DEPLOYMENT.md, "Resource envelope"). A service
 * added without a limit, or a default raised past the envelope,
 * fails here instead of OOM-killing a customer's box.
 */

type ComposeService = {
  profiles?: string[]
  deploy?: { resources?: { limits?: { memory?: string } } }
}

const compose = parse(
  readFileSync(path.join(process.cwd(), 'compose.production.yaml'), 'utf8'),
) as { services: Record<string, ComposeService> }

const LIMIT_PATTERN = /^\$\{([A-Z][A-Z0-9_]*):-([0-9]+)(M|G)\}$/

const defaultLimitMb = (service: string): { variable: string; mb: number } => {
  const memory = compose.services[service]?.deploy?.resources?.limits?.memory
  expect(memory, `${service} must declare a memory limit`).toBeTypeOf('string')
  const match = LIMIT_PATTERN.exec(memory!)
  expect(match, `${service} memory limit must be an env-overridable default`).not.toBeNull()
  const [, variable, amount, unit] = match!
  return { variable: variable!, mb: Number(amount) * (unit === 'G' ? 1024 : 1) }
}

describe('PERF-12 appliance resource envelope (compose posture)', () => {
  it('gives every long-running service an env-overridable memory limit', () => {
    const expected: Record<string, string> = {
      postgres: 'POSTGRES_MEMORY_LIMIT',
      migrate: 'MIGRATE_MEMORY_LIMIT',
      'renegade-web': 'WEB_MEMORY_LIMIT',
      'renegade-worker': 'WORKER_MEMORY_LIMIT',
      'email-account-worker': 'EMAIL_ACCOUNT_WORKER_MEMORY_LIMIT',
      'media-worker': 'MEDIA_WORKER_MEMORY_LIMIT',
      'media-heavy': 'VIDEO_MEMORY_LIMIT',
    }
    for (const [service, variable] of Object.entries(expected)) {
      expect(defaultLimitMb(service).variable).toBe(variable)
    }
  })

  it('keeps the Standard core set inside the 2 GB profile envelope', () => {
    const postgres = defaultLimitMb('postgres').mb
    const web = defaultLimitMb('renegade-web').mb
    const worker = defaultLimitMb('renegade-worker').mb
    // The web limit must clear the highest measured whole-app peak on
    // record (H-06 Standard leg: 1,164 MB, RC2 tree) — a cap below
    // measured demand is an OOM schedule, not an envelope.
    expect(web).toBeGreaterThanOrEqual(1164)
    expect(postgres + web + worker).toBeLessThanOrEqual(2048)
    // The optional account-mail worker is the only core addition, and
    // it is bounded too.
    expect(postgres + web + worker + defaultLimitMb('email-account-worker').mb).toBeLessThanOrEqual(
      2304,
    )
  })

  it('keeps the media profiles explicit and separately gated', () => {
    // media-heavy alone carries a 2 GB limit: it is a Media-profile
    // service and must never be part of the Standard envelope claim.
    expect(defaultLimitMb('media-heavy').mb).toBe(2048)
    expect(compose.services['media-heavy']?.profiles).toContain('media-heavy')
    expect(compose.services['media-worker']?.profiles).toContain('media-worker')
    expect(defaultLimitMb('media-worker').mb).toBe(768)
  })
})
