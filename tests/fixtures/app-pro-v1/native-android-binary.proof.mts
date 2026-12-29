/** Opt-in actual SDK fixture; not part of the lightweight CI suite.
 * Run ONLY inside a network-isolated build executor with an independently
 * provisioned and reviewed pinned toolchain and an ephemeral debug identity.
 * Usage: node --import tsx tests/fixtures/app-pro-v1/native-android-binary.proof.mts --isolated /absolute/toolchain.json /absolute/new-directory
 * The toolchain file must match OfflineAndroidToolchain. Do not put keys in git.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from '../../../src/modules/app-builder/contracts'
import {
  assembleAndroidFixture,
  type OfflineAndroidToolchain,
} from '../../../src/modules/app-builder/android-offline-build'

const [flag, toolchainPath, root] = process.argv.slice(2)
if (
  flag !== '--isolated' ||
  !toolchainPath ||
  !root ||
  !isAbsolute(toolchainPath) ||
  !isAbsolute(root)
)
  throw Error('Explicit isolated executor and absolute toolchain/output paths required.')
const toolchain: OfflineAndroidToolchain = JSON.parse(await readFile(toolchainPath, 'utf8'))
const sha = (x: Buffer | string) => createHash('sha256').update(x).digest('hex')
await mkdir(root, { mode: 0o700 })
for (const [audience, stem] of [
  ['reader', 'reader-a'],
  ['staff', 'staff-b'],
] as const) {
  const fixture = JSON.parse(await readFile(new URL(stem + '.json', import.meta.url), 'utf8'))
  const icon = await sharp({
    create: { width: 512, height: 512, channels: 3, background: '#336699' },
  })
    .png()
    .toBuffer()
  const splash = await sharp({
    create: { width: 512, height: 768, channels: 3, background: '#778899' },
  })
    .png()
    .toBuffer()
  const spec = AppSpecSchema.parse({
    ...fixture,
    icon: { ...fixture.icon, sha256: sha(icon) },
    splash: { ...fixture.splash, sha256: sha(splash) },
  })
  const input = { spec, specDigest: sha(canonicalAppJSON(spec)), icon, splash }
  for (const output of ['apk', 'aab'] as const) {
    const name = audience + '-' + output
    const receipt = await assembleAndroidFixture(join(root, name), input, toolchain, true, output)
    // Keep private paths and all private signing material out of the receipt.
    const evidence = { ...receipt, artifact: 'app-debug.' + output }
    await writeFile(join(root, name + '-receipt.json'), JSON.stringify(evidence, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
    console.log(name, evidence.sha256, evidence.signerSha256, evidence.bytes)
  }
}
