/** Opt-in test-side adapter for the actual frozen spec and governed image bytes.
 * This does not register a production runner. The child is a trusted fixture,
 * not a substitute for OS-level isolation and resource controls. */
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { TrustedAndroidExecution } from '@/modules/app-builder/build-worker'
import { runBuildProcess } from '@/modules/app-builder/run-build-process'

export function fixtureAndroidJobExecutor(
  toolchainPath: string,
): TrustedAndroidExecution['execute'] {
  if (!isAbsolute(toolchainPath)) throw Error('Absolute fixture toolchain path required')
  return async (input, signal) => {
    const directory = await mkdtemp(join(tmpdir(), 'renegade-native-fixture-'))
    try {
      const { icon, splash, ...request } = input
      await writeFile(join(directory, 'request.json'), JSON.stringify(request), {
        flag: 'wx',
        mode: 0o600,
      })
      await writeFile(join(directory, 'icon.png'), icon, { flag: 'wx', mode: 0o600 })
      await writeFile(join(directory, 'splash.png'), splash, { flag: 'wx', mode: 0o600 })
      // The fixture process gets only a private temporary directory and a
      // reviewed debug toolchain. It does not inherit the API/DB environment.
      await runBuildProcess(
        process.execPath,
        [
          '--import',
          resolve('node_modules/tsx/dist/loader.mjs'),
          resolve('tests/fixtures/app-pro-v1/native-android-job-worker.proof.mts'),
          '--offline-fixture',
          directory,
          toolchainPath,
        ],
        directory,
        { HOME: directory, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', NODE_ENV: 'test' },
        14 * 60_000,
        signal,
        3000,
      )
      signal.throwIfAborted()
      const read = async (name: string, max: number) => {
        const path = join(directory, name),
          stat = await lstat(path)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > max)
          throw Error('Invalid fixture output')
        const result = await readFile(path)
        if (result.length !== stat.size) throw Error('Changed fixture output')
        return result
      }
      const bytes = await read('artifact.bin', 64 * 1024 * 1024)
      const receipt = JSON.parse((await read('receipt.json', 4096)).toString('utf8'))
      if (
        receipt.artifactDigest !== createHash('sha256').update(bytes).digest('hex') ||
        receipt.artifactBytes !== bytes.length ||
        receipt.specDigest !== input.specDigest ||
        receipt.sourceDigest !== input.sourceDigest ||
        receipt.builderVersion !== 'android-native-java-v1-fixture'
      )
        throw Error('Invalid fixture receipt')
      return {
        bytes,
        signerFingerprint: receipt.signerFingerprint,
        builderVersion: receipt.builderVersion,
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
