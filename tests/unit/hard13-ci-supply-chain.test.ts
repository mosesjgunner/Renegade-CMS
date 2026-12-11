import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '../..')
const ci = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8')
const rc117c = readFileSync(join(repoRoot, '.github/workflows/rc1-17c.yml'), 'utf8')

/**
 * HARD-13 / HC-121 + HC-122: the CI supply-chain posture is pinned so
 * it cannot silently regress. The canonical workflow runs with a
 * read-only token, and every third-party action in every workflow is
 * pinned to a full commit SHA (a moved tag must never change what CI
 * executes). The one deliberate exception — rc1-17c's contents: write,
 * which its evidence-branch mirror step requires — is pinned as an
 * exception so widening it further fails here too.
 */
describe('HARD-13 CI supply-chain posture', () => {
  it('runs the canonical verify workflow with a read-only token', () => {
    expect(ci).toMatch(/^permissions:\s*\n\s+contents: read\s*$/m)
    expect(ci).not.toMatch(/contents: write/)
  })

  it('pins every action in every workflow to a full commit SHA', () => {
    for (const [name, source] of [
      ['ci.yml', ci],
      ['rc1-17c.yml', rc117c],
    ] as const) {
      const uses = [...source.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1])
      expect(uses.length, `${name} should reference actions`).toBeGreaterThan(0)
      for (const ref of uses) {
        expect(ref, `${name}: ${ref} must be SHA-pinned`).toMatch(
          /^[a-z0-9-]+\/[a-z0-9-]+@[a-f0-9]{40}$/,
        )
      }
    }
  })

  it('keeps the rc1-17c write permission scoped to that workflow only', () => {
    expect(rc117c).toMatch(/^permissions:\s*\n\s+contents: write\s*$/m)
  })
})
