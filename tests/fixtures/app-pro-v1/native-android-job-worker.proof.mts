/** Trusted fixture-only child process; never installed as the production worker.
 * Inherits the caller's restricted sandbox, but not the controller's database
 * or session environment. OS worker isolation is a separate qualification. */
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { AppSpecSchema } from '../../../src/modules/app-builder/contracts'
import {
  assembleAndroidFixture,
  type OfflineAndroidToolchain,
} from '../../../src/modules/app-builder/android-offline-build'
import { renderAndroidSourceKit } from '../../../src/modules/app-builder/app-source-kit'

const [flag, directory, toolchainPath] = process.argv.slice(2)
if (flag !== '--offline-fixture' || !isAbsolute(directory) || !isAbsolute(toolchainPath))
  throw Error('Explicit fixture worker paths required.')
if (
  process.env.DATABASE_URL ||
  process.env.INTEGRATION_DATABASE_URL ||
  process.env.PAYLOAD_SECRET ||
  process.env.HTTP_PROXY ||
  process.env.HTTPS_PROXY
)
  throw Error('Unexpected controller environment')
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const bounded = async (name: string, max: number) => {
  const path = join(directory, name),
    stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > max)
    throw Error('Invalid fixture input')
  const bytes = await readFile(path)
  if (bytes.length !== stat.size) throw Error('Changed fixture input')
  return bytes
}
const request = JSON.parse((await bounded('request.json', 65536)).toString('utf8'))
const spec = AppSpecSchema.parse(request.spec)
if (
  !new URL(spec.origin).hostname.endsWith('.example.test') ||
  !spec.androidId?.startsWith('com.example.') ||
  !['apk', 'aab'].includes(request.output)
)
  throw Error('Only reserved fixture app identity allowed')
const icon = await bounded('icon.png', 16 * 1024 * 1024)
const splash = await bounded('splash.png', 16 * 1024 * 1024)
const input = { spec, specDigest: request.specDigest, icon, splash }
const kit = await renderAndroidSourceKit(input)
if (kit.digest !== request.sourceDigest || kit.projectDigest !== request.projectDigest)
  throw Error('Frozen source digest mismatch')
const toolchain: OfflineAndroidToolchain = JSON.parse(await readFile(toolchainPath, 'utf8'))
const controller = new AbortController()
process.once('SIGTERM', () => controller.abort())
process.once('SIGINT', () => controller.abort())
const receipt = await assembleAndroidFixture(
  join(directory, 'compiled'),
  input,
  toolchain,
  true,
  request.output,
  controller.signal,
)
const bytes = await readFile(receipt.artifact)
if (
  sha(bytes) !== receipt.sha256 ||
  bytes.length !== receipt.bytes ||
  receipt.specDigest !== request.specDigest ||
  receipt.sourceDigest !== request.projectDigest
)
  throw Error('Build output changed')
await writeFile(join(directory, 'artifact.bin'), bytes, { flag: 'wx', mode: 0o600 })
await writeFile(
  join(directory, 'receipt.json'),
  JSON.stringify({
    artifactDigest: receipt.sha256,
    artifactBytes: receipt.bytes,
    signerFingerprint: receipt.signerSha256,
    builderVersion: 'android-native-java-v1-fixture',
    specDigest: receipt.specDigest,
    sourceDigest: kit.digest,
  }),
  { flag: 'wx', mode: 0o600 },
)
