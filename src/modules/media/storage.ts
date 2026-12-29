import { createHash, createHmac, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

import type { AppConfig } from '../core/config'
import { extractAudioMetadata, type AudioMetadata } from './audio'

export const supportedMediaTypes = {
  'image/png': { kind: 'image', extension: 'png' },
  'image/jpeg': { kind: 'image', extension: 'jpg' },
  'image/gif': { kind: 'image', extension: 'gif' },
  'image/webp': { kind: 'image', extension: 'webp' },
  'image/svg+xml': { kind: 'image', extension: 'svg' },
  'application/pdf': { kind: 'document', extension: 'pdf' },
  'audio/mpeg': { kind: 'audio', extension: 'mp3' },
  'audio/mp4': { kind: 'audio', extension: 'm4a' },
  'audio/ogg': { kind: 'audio', extension: 'ogg' },
  'audio/wav': { kind: 'audio', extension: 'wav' },
  'video/mp4': { kind: 'video', extension: 'mp4' },
  'text/vtt': { kind: 'document', extension: 'vtt' },
} as const

export type SupportedMimeType = keyof typeof supportedMediaTypes

/**
 * PERF-10: the media lane's decoded-pixel policy. 50 MP is the largest
 * image any Renegade surface will fully decode; anything bigger is
 * refused before libvips allocates the raster, not after. Shared by
 * metadata extraction, variant generation and the creator/graphics
 * surfaces that decode uploads.
 */
export const MAX_IMAGE_PIXELS = 50_000_000
export type MediaInspection = {
  mimeType: SupportedMimeType
  kind: (typeof supportedMediaTypes)[SupportedMimeType]['kind']
  extension: string
  width?: number
  height?: number
  sha256: string
}

export type { AudioMetadata } from './audio'

const signature = (bytes: Uint8Array, value: number[]) =>
  value.every((byte, offset) => bytes[offset] === byte)
const ascii = (bytes: Uint8Array, start: number, value: string) =>
  [...value].every((character, offset) => bytes[start + offset] === character.charCodeAt(0))
const numberAt = (bytes: Uint8Array, offset: number, length: number, littleEndian = false) => {
  if (offset + length > bytes.length) return undefined
  let value = 0
  for (let index = 0; index < length; index++) {
    const position = littleEndian ? offset + index : offset + length - 1 - index
    value += bytes[position] * 256 ** index
  }
  return value
}

function jpegDimensions(bytes: Uint8Array) {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return undefined
    const marker = bytes[offset + 1]
    const length = numberAt(bytes, offset + 2, 2)
    if (!length || length < 2) return undefined
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: numberAt(bytes, offset + 5, 2), width: numberAt(bytes, offset + 7, 2) }
    }
    offset += length + 2
  }
  return undefined
}

/**
 * Extracts container-level and audio facts without changing the uploaded original.
 * Accurate loudness and any conversion are worker-owned, versioned recipes.
 */
export function inspectAudioMetadata(
  bytes: Uint8Array,
  source?: { sizeBytes: number; checksum: string },
): AudioMetadata | undefined {
  return extractAudioMetadata(bytes, undefined, source)
}

/** Content sniffing is deliberately allow-list based; headers and extensions are never trusted. */
export function inspectMedia(bytes: Uint8Array): MediaInspection {
  const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (signature(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    const width = numberAt(bytes, 16, 4)
    const height = numberAt(bytes, 20, 4)
    if (!width || !height) throw new Error('Corrupt PNG image.')
    return { ...supportedMediaTypes['image/png'], mimeType: 'image/png', width, height, sha256 }
  }
  if (signature(bytes, [0xff, 0xd8, 0xff])) {
    const dimensions = jpegDimensions(bytes)
    if (!dimensions?.width || !dimensions.height) throw new Error('Corrupt JPEG image.')
    return { ...supportedMediaTypes['image/jpeg'], mimeType: 'image/jpeg', ...dimensions, sha256 }
  }
  if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) {
    const width = numberAt(bytes, 6, 2, true)
    const height = numberAt(bytes, 8, 2, true)
    if (!width || !height) throw new Error('Corrupt GIF image.')
    return { ...supportedMediaTypes['image/gif'], mimeType: 'image/gif', width, height, sha256 }
  }
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) {
    return { ...supportedMediaTypes['image/webp'], mimeType: 'image/webp', sha256 }
  }
  if (ascii(bytes, 0, '%PDF-'))
    return { ...supportedMediaTypes['application/pdf'], mimeType: 'application/pdf', sha256 }
  if (ascii(bytes, 0, 'ID3') || signature(bytes, [0xff, 0xfb]))
    return { ...supportedMediaTypes['audio/mpeg'], mimeType: 'audio/mpeg', sha256 }
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE'))
    return { ...supportedMediaTypes['audio/wav'], mimeType: 'audio/wav', sha256 }
  if (ascii(bytes, 0, 'OggS'))
    return { ...supportedMediaTypes['audio/ogg'], mimeType: 'audio/ogg', sha256 }
  // ISO base media files place the ftyp box at byte four. We deliberately do not
  // infer a codec: the browser receives the original, content-sniffed MP4 only.
  if (ascii(bytes, 4, 'ftyp')) {
    const boxSize = numberAt(bytes, 0, 4)
    const brand = new TextDecoder().decode(bytes.slice(8, 12))
    if (!boxSize || boxSize < 16 || boxSize > bytes.byteLength || !/^[\x20-\x7e]{4}$/.test(brand))
      throw new Error('Corrupt MP4 container header.')
    return { ...supportedMediaTypes['video/mp4'], mimeType: 'video/mp4', sha256 }
  }
  if (new TextDecoder().decode(bytes.slice(0, 6)).startsWith('WEBVTT'))
    return { ...supportedMediaTypes['text/vtt'], mimeType: 'text/vtt', sha256 }
  const svg = inspectSvg(bytes)
  if (svg) {
    return {
      ...supportedMediaTypes['image/svg+xml'],
      mimeType: 'image/svg+xml',
      ...svg,
      sha256,
    }
  }
  throw new Error('Unsupported or corrupt media file.')
}

function inspectSvg(bytes: Uint8Array): { width?: number; height?: number } | null {
  if (bytes.length > 5 * 1024 * 1024) return null
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  const trimmed = text.trim()
  if (!trimmed.startsWith('<svg') && !trimmed.startsWith('<?xml') && !trimmed.startsWith('<!--'))
    return null
  if (!/<svg[\s>]/i.test(trimmed)) return null

  const lower = trimmed.toLowerCase()
  const unsafePatterns = [
    /<script[\s>]/i,
    /<\/script>/i,
    /javascript:/i,
    /<foreignobject[\s>]/i,
    /<iframe[\s>]/i,
    /<object[\s>]/i,
    /<embed[\s>]/i,
    /\son\w+\s*=/i,
    /xlink:href\s*=\s*["']\s*data:/i,
    /href\s*=\s*["']\s*data:/i,
    /<!entity/i,
  ]
  for (const pattern of unsafePatterns) {
    if (pattern.test(lower)) {
      throw new Error('SVG contains unsafe elements or scripts.')
    }
  }

  const widthMatch = text.match(/\bwidth=["']([0-9.]+)(?:px)?["']/i)
  const heightMatch = text.match(/\bheight=["']([0-9.]+)(?:px)?["']/i)
  const width = widthMatch ? Math.round(parseFloat(widthMatch[1]!)) : undefined
  const height = heightMatch ? Math.round(parseFloat(heightMatch[1]!)) : undefined

  return { width, height }
}

export function mediaObjectKey(siteId: string, extension: string) {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(siteId)) throw new Error('Invalid site scope.')
  if (!/^[a-z0-9]{1,10}$/.test(extension)) throw new Error('Invalid media extension.')
  return `${siteId}/${randomUUID()}.${extension}`
}

function localPath(mediaDir: string, key: string) {
  const resolvedRoot = path.resolve(mediaDir)
  const target = path.resolve(resolvedRoot, key)
  if (!target.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error('Unsafe media path.')
  return target
}

export type MediaStorage = {
  provider: 'local' | 's3'
  capabilities: Readonly<{
    atomicWrite: boolean
    privateObjects: boolean
    checksumAddressed: boolean
  }>
  put(key: string, bytes: Uint8Array, mimeType: string): Promise<void>
  get(key: string): Promise<Uint8Array | undefined>
  remove(key: string): Promise<void>
}

type StreamingMediaStorage = MediaStorage & {
  putFile(
    key: string,
    filename: string,
    mimeType: string,
    size: number,
    checksum: string,
  ): Promise<void>
  exists(key: string): Promise<boolean>
  size(key: string): Promise<number | undefined>
  open(
    key: string,
    start: number,
    end: number,
    expectedTotal?: number,
  ): Promise<ReadableStream<Uint8Array> | null>
}

/** A browser PUT capability.  Its signature binds the key, MIME type, and expiry;
 * no application endpoint ever receives the upload stream. */
export function presignS3Put(
  config: NonNullable<AppConfig['storage']['s3']>,
  key: string,
  mimeType: string,
  expiresInSeconds = 15 * 60,
  now = new Date(),
) {
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 15 * 60)
    throw new Error('Presigned upload expiry must be between one second and fifteen minutes.')
  const endpoint = new URL(config.endpoint)
  const objectPath = `${endpoint.pathname.replace(/\/$/, '')}/${encodeURIComponent(config.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`
  const url = new URL(objectPath, endpoint)
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const date = amzDate.slice(0, 8)
  const scope = `${date}/${config.region}/s3/aws4_request`
  const headers = { host: endpoint.host, 'content-type': mimeType }
  const signedHeaders = Object.keys(headers).sort().join(';')
  url.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256')
  url.searchParams.set('X-Amz-Credential', `${config.accessKeyId}/${scope}`)
  url.searchParams.set('X-Amz-Date', amzDate)
  url.searchParams.set('X-Amz-Expires', String(expiresInSeconds))
  url.searchParams.set('X-Amz-SignedHeaders', signedHeaders)
  const canonicalQuery = [...url.searchParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  const canonicalHeaders = Object.entries(headers)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}:${value}\n`)
    .join('')
  const canonicalRequest = [
    'PUT',
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n')
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n')
  const hmac = (secret: Uint8Array | string, value: string) =>
    createHmac('sha256', secret).update(value).digest()
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, date), config.region), 's3'),
    'aws4_request',
  )
  url.searchParams.set(
    'X-Amz-Signature',
    createHmac('sha256', signingKey).update(stringToSign).digest('hex'),
  )
  return {
    url: url.toString(),
    headers: { 'content-type': mimeType },
    expiresAt: new Date(now.getTime() + expiresInSeconds * 1000).toISOString(),
  }
}

export class MediaCapacityError extends Error {
  constructor() {
    super('Media storage has reached its free-space reserve.')
  }
}

export async function assertLocalMediaCapacity(directory: string, bytes: number) {
  const reserve = Number(process.env.MEDIA_MIN_FREE_BYTES ?? 0)
  if (!Number.isSafeInteger(reserve) || reserve < 0)
    throw new Error('MEDIA_MIN_FREE_BYTES must be a non-negative integer.')
  if (reserve === 0) return
  const { bavail, bsize } = await statfs(directory, { bigint: true })
  if (bavail * bsize - BigInt(bytes) < BigInt(reserve)) throw new MediaCapacityError()
}

export function localMediaStorage(mediaDir: string): StreamingMediaStorage {
  return {
    provider: 'local',
    capabilities: { atomicWrite: true, privateObjects: true, checksumAddressed: true },
    async put(key, bytes) {
      const target = localPath(mediaDir, key)
      await mkdir(path.dirname(target), { recursive: true })
      await assertLocalMediaCapacity(path.dirname(target), bytes.byteLength)
      const temporary = `${target}.${randomUUID()}.uploading`
      try {
        await writeFile(temporary, bytes, { flag: 'wx' })
        await rename(temporary, target)
      } finally {
        await rm(temporary, { force: true })
      }
    },
    async putFile(key, filename) {
      const target = localPath(mediaDir, key)
      await mkdir(path.dirname(target), { recursive: true })
      if (process.env.MEDIA_MIN_FREE_BYTES)
        await assertLocalMediaCapacity(path.dirname(target), (await stat(filename)).size)
      const temporary = `${target}.${randomUUID()}.uploading`
      try {
        await copyFile(filename, temporary)
        await rename(temporary, target)
      } finally {
        await rm(temporary, { force: true })
      }
    },
    async exists(key) {
      return stat(localPath(mediaDir, key)).then(
        (info) => info.isFile(),
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false
          throw error
        },
      )
    },
    async size(key) {
      try {
        const info = await stat(localPath(mediaDir, key))
        return info.isFile() && Number.isSafeInteger(info.size) && info.size >= 0
          ? info.size
          : undefined
      } catch (error: unknown) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined
        throw error
      }
    },
    async get(key) {
      try {
        return await readFile(localPath(mediaDir, key))
      } catch (error: unknown) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined
        throw error
      }
    },
    async open(key, start, end, expectedTotal) {
      let file
      try {
        file = await open(localPath(mediaDir, key), 'r')
      } catch (error: unknown) {
        if (expectedTotal !== undefined && (error as { code?: string }).code === 'ENOENT')
          return null
        throw error
      }
      try {
        if (expectedTotal !== undefined) {
          const info = await file.stat()
          if (
            !info.isFile() ||
            info.size !== expectedTotal ||
            start < 0 ||
            end < start ||
            end >= expectedTotal ||
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(end)
          ) {
            await file.close()
            return null
          }
        }
        return Readable.toWeb(file.createReadStream({ start, end })) as ReadableStream<Uint8Array>
      } catch (error) {
        await file.close().catch(() => undefined)
        throw error
      }
    },
    async remove(key) {
      await rm(localPath(mediaDir, key), { force: true })
    },
  }
}

// The adapter intentionally uses the S3-compatible REST protocol so MinIO/R2/S3 do not need a second asset model.
export function s3MediaStorage(
  config: NonNullable<AppConfig['storage']['s3']>,
): StreamingMediaStorage {
  const endpoint = new URL(config.endpoint)
  const request = async (
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE',
    key: string,
    body?: Uint8Array,
    mimeType?: string,
    file?: { filename: string; size: number; checksum: string },
    range?: string,
  ) => {
    const objectPath = `${endpoint.pathname.replace(/\/$/, '')}/${encodeURIComponent(config.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`
    const url = new URL(objectPath, endpoint)
    const payloadHash =
      file?.checksum.replace(/^sha256:/, '') ??
      createHash('sha256')
        .update(body ?? '')
        .digest('hex')
    const now = new Date()
    const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
    const date = amzDate.slice(0, 8)
    const headers: Record<string, string> = {
      host: endpoint.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    }
    if (mimeType) headers['content-type'] = mimeType
    if (file) headers['content-length'] = String(file.size)
    if (range) headers.range = range
    const signedHeaderNames = Object.keys(headers).sort()
    const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
    const signedHeaders = signedHeaderNames.join(';')
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n')
    const scope = `${date}/${config.region}/s3/aws4_request`
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n')
    const hmac = (secret: Uint8Array | string, value: string) =>
      createHmac('sha256', secret).update(value).digest()
    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, date), config.region), 's3'),
      'aws4_request',
    )
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${createHmac('sha256', signingKey).update(stringToSign).digest('hex')}`
    const stream = file ? createReadStream(file.filename) : undefined
    const init: RequestInit & { duplex?: 'half' } = {
      method,
      headers,
      body: stream
        ? (Readable.toWeb(stream) as ReadableStream<Uint8Array>)
        : body
          ? Buffer.from(body)
          : undefined,
      ...(stream ? { duplex: 'half' as const } : {}),
    }
    const response = await fetch(url, init).catch((error) => {
      stream?.destroy()
      throw error
    })
    if (response.status === 404 && (method === 'GET' || method === 'HEAD')) return undefined
    if (!response.ok) throw new Error(`Object storage ${method} failed with ${response.status}.`)
    return response
  }
  return {
    provider: 's3',
    capabilities: { atomicWrite: true, privateObjects: true, checksumAddressed: true },
    put: (key, bytes, mimeType) => request('PUT', key, bytes, mimeType).then(() => undefined),
    putFile: (key, filename, mimeType, size, checksum) =>
      request('PUT', key, undefined, mimeType, { filename, size, checksum }).then(() => undefined),
    exists: (key) => request('HEAD', key).then((response) => response !== undefined),
    async size(key) {
      const response = await request('HEAD', key)
      if (!response) return undefined
      const value = response.headers.get('content-length')
      if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error('Object storage did not report a valid media length.')
      return Number(value)
    },
    async get(key) {
      const response = await request('GET', key)
      return response ? new Uint8Array(await response.arrayBuffer()) : undefined
    },
    async open(key, start, end, expectedTotal) {
      const response = await request(
        'GET',
        key,
        undefined,
        undefined,
        undefined,
        `bytes=${start}-${end}`,
      )
      if (
        response &&
        (response.status !== 206 ||
          (expectedTotal !== undefined &&
            (response.headers.get('content-range') !== `bytes ${start}-${end}/${expectedTotal}` ||
              response.headers.get('content-length') !== String(end - start + 1) ||
              (response.headers.get('content-encoding') ?? 'identity').toLowerCase() !==
                'identity')))
      ) {
        await response.body?.cancel()
        throw new Error('Object storage did not honor the media byte range.')
      }
      return response?.body ?? null
    },
    remove: (key) => request('DELETE', key).then(() => undefined),
  }
}

export function mediaStorage(config: AppConfig): StreamingMediaStorage {
  return config.storage.driver === 's3' && config.storage.s3
    ? s3MediaStorage(config.storage.s3)
    : localMediaStorage(config.storage.mediaDir)
}
