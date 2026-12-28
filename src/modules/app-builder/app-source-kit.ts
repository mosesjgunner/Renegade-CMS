import { createHash } from 'node:crypto'
import { renderAndroidBuildProject } from './android-offline-build'
import { androidToolchain } from './android-template'
const MAX = 32 * 1024 * 1024
const table = Array.from({ length: 256 }, (_, i) => {
  let c = i
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(b: Buffer) {
  let c = 0xffffffff
  for (const v of b) c = (table[(c ^ v) & 255] ^ (c >>> 8)) >>> 0
  return (c ^ 0xffffffff) >>> 0
}
/** ZIP32 stored entries; deterministic, portable to Node 20 and no dependency.
 * Only trusted generated file maps may enter; paths are still checked and sizes
 * bounded. There are no symlinks or executable uploads. */
export function deterministicSourceZip(files: Readonly<Record<string, Buffer>>): Buffer {
  const names = Object.keys(files).sort()
  if (!names.length || names.length > 200) throw Error('Invalid generated file count.')
  const locals: Buffer[] = [],
    centrals: Buffer[] = []
  let offset = 0,
    centralBytes = 0
  for (const path of names) {
    const name = Buffer.from(path, 'ascii'),
      data = files[path]
    if (
      path.length > 240 ||
      !path.split('/').every((p) => p !== '.' && p !== '..' && /^[A-Za-z0-9_.-]+$/.test(p)) ||
      !Buffer.isBuffer(data) ||
      data.length > 16 * 1024 * 1024
    )
      throw Error('Invalid source kit entry.')
    const crc = crc32(data),
      local = Buffer.alloc(30),
      central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += local.length + name.length + data.length
    centralBytes += central.length + name.length
    if (offset + centralBytes + 22 > MAX) throw Error('Source kit exceeds export limit.')
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 8)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(centralBytes, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}
export async function renderAndroidSourceKit(
  input: Parameters<typeof renderAndroidBuildProject>[0],
) {
  const project = await renderAndroidBuildProject(input)
  const readme = Buffer.from(
    'Renegade Android source kit — NOT an APK.\n\nThis archive contains deterministic generated project source for the reviewed app revision, no SDK, official Gradle wrapper JAR, dependency cache, signing keys, or compiled app.\nUse an approved isolated, offline build executor with verified pinned toolchain/dependency locks. Actual assembly/signature/install acceptance remains separate.\n\nPinned toolchain:\n' +
      JSON.stringify(androidToolchain, null, 2) +
      '\n\nProject source digest: ' +
      project.digest +
      '\nSpecification digest: ' +
      project.specDigest +
      '\n',
  )
  const bytes = deterministicSourceZip({
    ...project.files,
    'README-source-kit.txt': readme,
  })
  return {
    bytes,
    digest: createHash('sha256').update(bytes).digest('hex'),
    projectDigest: project.digest,
    specDigest: project.specDigest,
  }
}
