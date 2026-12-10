import { beforeEach, describe, expect, it, vi } from 'vitest'

const cli = vi.hoisted(() => ({
  runDocker: vi.fn(),
  captureDocker: vi.fn(),
  verifyReadiness: vi.fn(),
}))

vi.mock('../../src/scripts/operational-compose', () => ({
  ...cli,
  assertOptionalWritersPaused: vi.fn(),
  composeArgs: () => [
    'compose',
    '--project-name',
    'fixture',
    '--env-file',
    '.env.production',
    '-f',
    'compose.production.yaml',
  ],
  has: (name: string) => name === '--maintenance-window-confirmed',
  value: (name: string, fallback?: string) =>
    (
      ({
        '--target-image-tag': '1.1.0',
        '--target-version': '1.1.0',
        '--backup': '/fixtures/pre-upgrade',
      }) as Record<string, string>
    )[name] ?? fallback,
  imageSourceSha: async () => 'a'.repeat(40),
  currentApplicationVersion: async () => '1.0.0',
  imageApplicationVersion: async () => '1.1.0',
  migrationState: async () => [],
}))
vi.mock('../../src/modules/operations/backup', () => ({
  verifyOperationalBackupWithFormatReaders: async () => ({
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

describe('UX-13 upgrade recovery CLI (simulated Compose)', () => {
  beforeEach(() => {
    vi.resetModules()
    cli.runDocker.mockReset().mockResolvedValue(undefined)
    cli.captureDocker.mockReset().mockImplementation(async (_target, args: string[]) => {
      if (args.includes('--images')) return 'renegade:1.0.0\npostgres:17.6-alpine'
      if (args.includes('--services')) return 'postgres\nmigrate\nrenegade-web\nrenegade-worker'
      if (args.some((arg) => arg.includes('server_version'))) return '17.6'
      return ''
    })
    cli.verifyReadiness.mockReset().mockRejectedValue(new Error('Readiness failed'))
  })

  it('stops web and worker again after failed readiness and points to isolated recovery', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(import('../../src/scripts/operational-upgrade')).rejects.toThrow(
        'Readiness failed',
      )
      expect(cli.runDocker.mock.calls.map(([, args]) => args[0])).toEqual([
        'config',
        'pull',
        'stop',
        'run',
        'up',
        'stop',
      ])
      expect(cli.runDocker.mock.lastCall?.[1]).toEqual(['stop', 'renegade-web', 'renegade-worker'])
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Web and worker are stopped.'))
      expect(error).toHaveBeenCalledWith(expect.stringContaining('isolated target'))
    } finally {
      error.mockRestore()
    }
  })

  it('does not claim maintenance was restored when the second stop fails', async () => {
    let stops = 0
    cli.runDocker.mockImplementation(async (_target, args: string[]) => {
      if (args[0] === 'stop' && ++stops === 2) throw new Error('Docker unavailable')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await expect(import('../../src/scripts/operational-upgrade')).rejects.toThrow(
        'Readiness failed',
      )
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Could not confirm web and worker stopped'),
      )
    } finally {
      error.mockRestore()
    }
  })
})
