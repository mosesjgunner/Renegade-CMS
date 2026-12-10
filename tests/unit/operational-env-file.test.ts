import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  parseEnvFileText,
  persistInstalledImage,
  renderInstalledImage,
} from '../../src/scripts/operational-env-file'

const image = { imageTag: '1.1.0', appVersion: '1.1.0', buildSha: 'a'.repeat(40) }

describe('operational env file', () => {
  it('parses entries like the operational env validator', () => {
    expect(parseEnvFileText('# comment\nA=1\nB=x=y\nEMPTY=\n')).toEqual({
      A: '1',
      B: 'x=y',
      EMPTY: '',
    })
  })

  it('replaces the installed image keys in place and preserves everything else', () => {
    const before = [
      '# production',
      'RENEGADE_IMAGE_TAG=1.0.0',
      'POSTGRES_PASSWORD=hunter2',
      'APP_VERSION=1.0.0',
      'BUILD_SHA=old',
      '',
    ].join('\n')
    const after = renderInstalledImage(before, image)
    expect(after).toContain('RENEGADE_IMAGE_TAG=1.1.0')
    expect(after).toContain('APP_VERSION=1.1.0')
    expect(after).toContain(`BUILD_SHA=${'a'.repeat(40)}`)
    expect(after).toContain('POSTGRES_PASSWORD=hunter2')
    expect(after).toContain('# production')
    expect(after.endsWith('\n')).toBe(true)
  })

  it('drops later duplicates of the installed image keys so no stale value wins', () => {
    const before = 'APP_VERSION=1.0.0\nAPP_VERSION=0.9.0\nRENEGADE_IMAGE_TAG=1.0.0\n'
    const after = renderInstalledImage(before, image)
    expect(after.match(/APP_VERSION=/g)).toHaveLength(1)
    expect(after).toContain('APP_VERSION=1.1.0')
    expect(after).not.toContain('0.9.0')
  })

  it('appends missing keys before the trailing newline', () => {
    const after = renderInstalledImage('POSTGRES_PASSWORD=hunter2\n', image)
    expect(after).toBe(
      `POSTGRES_PASSWORD=hunter2\nRENEGADE_IMAGE_TAG=1.1.0\nAPP_VERSION=1.1.0\nBUILD_SHA=${'a'.repeat(40)}\n`,
    )
  })

  it('persists atomically and preserves the file mode', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'renegade-env-file-'))
    const envFile = path.join(dir, '.env.production')
    await writeFile(envFile, 'RENEGADE_IMAGE_TAG=1.0.0\nAPP_VERSION=1.0.0\nBUILD_SHA=old\n', {
      mode: 0o600,
    })
    await persistInstalledImage(envFile, image)
    const text = await readFile(envFile, 'utf8')
    expect(text).toContain('RENEGADE_IMAGE_TAG=1.1.0')
    expect((await stat(envFile)).mode & 0o777).toBe(0o600)
  })
})
