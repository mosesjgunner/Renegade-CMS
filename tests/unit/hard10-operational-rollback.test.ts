import { beforeEach, describe, expect, it, vi } from 'vitest'

const cli = vi.hoisted(() => ({
  runDocker: vi.fn(),
  verifyReadiness: vi.fn(),
  imageSourceSha: vi.fn(),
  flags: new Set<string>(['--allow-image-rollback', '--maintenance-window-confirmed']),
  buildSha: 'b'.repeat(40),
}))

vi.mock('../../src/scripts/operational-compose', () => ({
  runDocker: cli.runDocker,
  verifyReadiness: cli.verifyReadiness,
  imageSourceSha: cli.imageSourceSha,
  assertOptionalWritersPaused: vi.fn(),
  has: (name: string) => cli.flags.has(name),
  value: (name: string, fallback?: string) =>
    (
      ({
        '--pre-upgrade-backup': '/fixtures/pre-upgrade',
      }) as Record<string, string>
    )[name] ?? fallback,
  migrationState: async () => [],
}))

vi.mock('../../src/modules/operations/backup', () => ({
  // The manifest records the pre-upgrade image: tag 1.0.0, build SHA bbbb…
  verifyOperationalBackup: async () => ({
    migrationState: [],
    renegade: { version: '1.0.0', buildSha: 'b'.repeat(40) },
    installation: { storageDriver: 'local', mediaDir: '/app/media', imageTag: '1.0.0' },
    postgresql: { version: '17.6' },
  }),
}))

vi.mock('../../src/scripts/operational-env', () => ({
  assertOperationalEnv: async () => ({}),
}))

vi.mock('../../src/scripts/operational-env-file', () => ({
  persistInstalledImage: async () => undefined,
}))

vi.mock('../../src/scripts/operational-lock', () => ({
  acquireOperationalLock: async () => async () => undefined,
}))

describe('HARD-10 rollback CLI (simulated Compose)', () => {
  beforeEach(() => {
    vi.resetModules()
    cli.runDocker.mockReset().mockResolvedValue(undefined)
    cli.verifyReadiness.mockReset().mockResolvedValue(undefined)
    cli.imageSourceSha.mockReset().mockImplementation(async () => cli.buildSha)
    cli.flags = new Set(['--allow-image-rollback', '--maintenance-window-confirmed'])
    cli.buildSha = 'b'.repeat(40)
  })

  it('rolls back to the image recorded in the backup when its SHA matches', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      await import('../../src/scripts/operational-rollback')
      expect(cli.runDocker.mock.calls.map(([, args]) => args[0])).toEqual(['pull', 'stop', 'up'])
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Image rollback to 1.0.0 verified.'))
      expect(log).toHaveBeenCalledWith(expect.stringContaining('recorded in .env.production'))
    } finally {
      log.mockRestore()
    }
  })

  it('refuses a pulled image whose provenance SHA differs from the backup record', async () => {
    cli.buildSha = 'c'.repeat(40)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(import('../../src/scripts/operational-rollback')).rejects.toThrow(
        'provenance mismatch',
      )
      // Only the pull happened: nothing was stopped for a wrong image.
      expect(cli.runDocker.mock.calls.map(([, args]) => args[0])).toEqual(['pull'])
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Image rollback failed (before-stop)'),
      )
    } finally {
      error.mockRestore()
    }
  })

  it('stops both services and names the phase when the rolled-back start fails readiness', async () => {
    cli.verifyReadiness.mockRejectedValue(new Error('Readiness failed'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(import('../../src/scripts/operational-rollback')).rejects.toThrow(
        'Readiness failed',
      )
      expect(cli.runDocker.mock.calls.map(([, args]) => args[0])).toEqual([
        'pull',
        'stop',
        'up',
        'stop',
      ])
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Image rollback failed (starting)'),
      )
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Web and worker are stopped.'))
    } finally {
      error.mockRestore()
    }
  })
})
