import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, chmod, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateBuildArtifactStorage } from '@/modules/app-builder/build-artifacts'
import type { AppConfig } from '@/modules/core/config'

let directory: string | undefined
const setup = async () => {
  directory = await mkdtemp(join(tmpdir(), 'app-artifact-private-'))
  const config = { storage: { mediaDir: directory } } as AppConfig
  return {
    storage: privateBuildArtifactStorage(config),
    root: join(directory, '.renegade', 'app-build-artifacts'),
  }
}
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
  directory = undefined
})
describe('private app artifact storage volume', () => {
  it('uses an owner-only subdirectory of the backed-up media volume', async () => {
    const { storage, root } = await setup()
    const key = 'app-build-private/fixture',
      bytes = Buffer.from('private fixture')
    await storage.put(key, bytes, 'application/octet-stream')
    expect((await stat(root)).mode & 0o077).toBe(0)
    expect(Buffer.from((await storage.get(key))!)).toEqual(bytes)
    await storage.remove(key)
    expect(await storage.get(key)).toBeUndefined()
  })
  it('fails closed instead of writing into a broad-permission or symlinked artifact root', async () => {
    const { storage, root } = await setup()
    await mkdir(root, { recursive: true, mode: 0o755 })
    await chmod(root, 0o755)
    await expect(
      storage.put('fixture', Buffer.from('no'), 'application/octet-stream'),
    ).rejects.toMatchObject({ status: 404 })
    await rm(root, { recursive: true })
    const target = join(directory!, 'other')
    await mkdir(target, { mode: 0o700 })
    await symlink(target, root)
    await expect(
      storage.put('fixture', Buffer.from('no'), 'application/octet-stream'),
    ).rejects.toMatchObject({ status: 404 })
  })
})
