/** Actual APP-03 simulator source fixture, opt in on the qualified Mac only.
 * node --import tsx tests/fixtures/app-pro-v1/native-apple-simulator.proof.mts --isolated-mac-fixture /Applications/Xcode.app/Contents/Developer /absolute/new-proof-directory
 * No signer or Apple account is used. No IPA or device install is produced.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from '../../../src/modules/app-builder/contracts'
import { buildAppleSimulatorFixture } from '../../../src/modules/app-builder/ios-offline-build'
const [flag, developerDirectory, root] = process.argv.slice(2)
if (flag !== '--isolated-mac-fixture' || !isAbsolute(developerDirectory) || !isAbsolute(root))
  throw Error('Explicit isolated Mac fixture and absolute toolchain/output paths required.')
if (process.platform !== 'darwin')
  throw Error('HOLD: Mac and pinned Xcode required. No simulator build was run.')
const sha = (v: Uint8Array | string) => createHash('sha256').update(v).digest('hex')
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
  const result = await buildAppleSimulatorFixture(
    join(root, audience),
    { spec, specDigest: sha(canonicalAppJSON(spec)), icon, splash },
    { developerDirectory },
    true,
  )
  const { product, ...receipt } = result
  await writeFile(
    join(root, audience + '-receipt.json'),
    JSON.stringify(
      {
        ...receipt,
        product: audience + '/DerivedData/Build/Products/Debug-iphonesimulator/Renegade.app',
      },
      null,
      2,
    ),
    { flag: 'wx', mode: 0o600 },
  )
  console.log(audience, receipt.kind, receipt.bundleId, receipt.specDigest)
}
