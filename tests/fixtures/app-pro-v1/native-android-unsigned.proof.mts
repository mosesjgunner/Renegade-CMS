/** Opt-in APP-06 build-only proof. Supply public pinned tool metadata (no
 * keystore, password, certificate or signer fields) and a new output root.
 * node --import tsx .../native-android-unsigned.proof.mts --offline-fixture <public-tools.json> <new-root>
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import sharp from 'sharp'
import { AppSpecSchema, canonicalAppJSON } from '../../../src/modules/app-builder/contracts'
import { assembleAndroidUnsignedFixture } from '../../../src/modules/app-builder/android-offline-build'

const [flag, toolsPath, directory] = process.argv.slice(2)
if (flag !== '--offline-fixture' || !isAbsolute(toolsPath) || !isAbsolute(directory))
  throw Error('Explicit offline fixture paths required')
if (
  process.env.DATABASE_URL ||
  process.env.PAYLOAD_SECRET ||
  process.env.HTTP_PROXY ||
  process.env.HTTPS_PROXY
)
  throw Error('Unexpected controller environment')
const absolute = z.string().refine(isAbsolute)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const tools = z
  .strictObject({
    javaHome: absolute,
    sdkRoot: absolute,
    gradleHome: absolute,
    wrapperJar: absolute,
    gradleDistributionZip: absolute,
    dependencyVerificationFile: absolute,
    dependencyVerificationSha256: digest,
    dependencyLockFile: absolute,
    dependencyLockSha256: digest,
  })
  .parse(JSON.parse(await readFile(toolsPath, 'utf8')))
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const fixture = JSON.parse(await readFile(new URL('reader-a.json', import.meta.url), 'utf8'))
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
await mkdir(directory, { mode: 0o700 })
for (const output of ['apk', 'aab'] as const) {
  const receipt = await assembleAndroidUnsignedFixture(
    join(directory, output + '-source'),
    { spec, specDigest: sha(canonicalAppJSON(spec)), icon, splash },
    tools,
    true,
    output,
  )
  const bytes = await readFile(receipt.artifact)
  if (sha(bytes) !== receipt.sha256 || bytes.length !== receipt.bytes)
    throw Error('Unsigned artifact changed')
  await writeFile(join(directory, 'reviewed-unsigned.' + output), bytes, {
    flag: 'wx',
    mode: 0o600,
  })
  await writeFile(
    join(directory, output + '-unsigned-receipt.json'),
    JSON.stringify({ ...receipt, artifact: 'reviewed-unsigned.' + output }, null, 2),
    { flag: 'wx', mode: 0o600 },
  )
  console.log(output, 'unsigned fixture passed', receipt.sha256, receipt.bytes)
}
