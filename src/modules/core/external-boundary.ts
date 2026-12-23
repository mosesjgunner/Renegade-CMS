import { isIP, type LookupFunction } from 'node:net'
import { lookup } from 'node:dns/promises'
import { Agent } from 'undici'

const MAX_REDIRECTS = 3
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 15_000

export type Lookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string }>>

export function isPrivateAddress(address: string): boolean {
  address = address.toLowerCase().replace(/^\[|\]$/g, '')
  // WHATWG URLs normalize mapped IPv4 to hexadecimal IPv6 groups.
  const mapped = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mapped) {
    const bits = (parseInt(mapped[1], 16) * 65536 + parseInt(mapped[2], 16)) >>> 0
    return isPrivateAddress(
      [bits >>> 24, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255].join('.'),
    )
  }
  if (address.startsWith('::ffff:')) return isPrivateAddress(address.slice(7))
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 168)
    )
  }
  if (isIP(address) !== 6) return false
  const normalized = new URL(`https://[${address}]/`).hostname.slice(1, -1)
  if (normalized.startsWith('::ffff:')) return isPrivateAddress(normalized)
  const [first, second] = normalized.split(':').map((group) => parseInt(group, 16) || 0)
  return (
    first < 0x2000 ||
    first > 0x3fff ||
    first === 0x2002 ||
    first === 0x3fff ||
    (first === 0x2001 && (second < 0x0200 || second === 0x0db8))
  )
}

export function assertAllowedOutboundOrigin(url: URL, configuredOrigins: string | undefined) {
  const allowed = configuredOrigins?.split(',').map((origin) => origin.trim())
  if (!allowed?.includes(url.origin)) throw new Error('Outbound origin is not allowlisted.')
}

export function safeSocketLookup(allowPrivate = false): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { all: true, verbatim: true })
      .then((addresses) => {
        if (
          !addresses.length ||
          (!allowPrivate && addresses.some(({ address }) => isPrivateAddress(address)))
        ) {
          callback(new Error('Outbound URL resolves to a private destination.'), '', 0)
          return
        }
        const candidates = options.family
          ? addresses.filter(({ family }) => family === options.family)
          : addresses
        if (!candidates.length) {
          callback(new Error('Outbound destination has no usable address family.'), '', 0)
          return
        }
        if (options.all) callback(null, candidates)
        else callback(null, candidates[0].address, candidates[0].family)
      })
      .catch((error: Error) => callback(error, '', 0))
  }
}

/** Validates every hop before a server-side request. DNS is resolved first to block SSRF. */
export async function assertSafeOutboundUrl(
  value: string,
  resolve: Lookup = lookup,
  options: { allowHttp?: boolean; allowPrivate?: boolean; allowedOrigins?: string } = {},
): Promise<URL> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Outbound URL is invalid.')
  }
  if (!options.allowPrivate && (url.hostname === 'localhost' || isPrivateAddress(url.hostname)))
    throw new Error('Outbound URL resolves to a private destination.')
  if (
    (!options.allowHttp && url.protocol !== 'https:') ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('Outbound URL must be an unauthenticated HTTPS URL.')
  if (options.allowedOrigins !== undefined) assertAllowedOutboundOrigin(url, options.allowedOrigins)
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(hostname)
    ? [{ address: hostname }]
    : await resolve(hostname, { all: true, verbatim: true })
  if (
    !addresses.length ||
    addresses.some(
      ({ address }) => !isIP(address) || (!options.allowPrivate && isPrivateAddress(address)),
    )
  )
    throw new Error('Outbound URL resolves to a private destination.')
  return url
}

export async function safeFetch(
  input: string,
  init: RequestInit = {},
  options: {
    resolve?: Lookup
    fetcher?: typeof fetch
    maxBytes?: number
    timeoutMs?: number
    allowHttp?: boolean
    allowPrivate?: boolean
    allowedContentTypes?: readonly string[]
    retries?: number
    maxRedirects?: number
    allowedOrigins?: string
  } = {},
): Promise<Response> {
  const fetcher = options.fetcher ?? fetch
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  let url = await assertSafeOutboundUrl(input, options.resolve, options)
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
    // Validate the addresses used by the socket itself, closing the DNS rebinding
    // gap between URL preflight and fetch's independent DNS resolution.
    const agent = options.fetcher
      ? undefined
      : new Agent({
          connect: {
            lookup: safeSocketLookup(options.allowPrivate),
          },
        })
    let response: Response
    try {
      response = await fetcher(url, {
        ...init,
        redirect: 'manual',
        signal,
        ...(agent ? { dispatcher: agent } : {}),
      })
    } finally {
      void agent?.close()
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
        await response.body?.cancel()
        throw new Error('Outbound response exceeds the size limit.')
      }
      const contentType = response.headers.get('content-type')?.split(';')[0].toLowerCase()
      if (
        options.allowedContentTypes &&
        (!contentType || !options.allowedContentTypes.includes(contentType))
      ) {
        await response.body?.cancel()
        throw new Error('Outbound response has an unsupported content type.')
      }
      return response
    }
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location || redirect === maxRedirects) throw new Error('Outbound redirect is not allowed.')
    const next = await assertSafeOutboundUrl(
      new URL(location, url).toString(),
      options.resolve,
      options,
    )
    if (next.origin !== url.origin)
      throw new Error('Cross-origin outbound redirect is not allowed.')
    url = next
  }
  throw new Error('Outbound redirect is not allowed.')
}

export async function readBoundedJson(
  response: Pick<Response, 'body'>,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const text = await readBoundedText(response, maxBytes)
  return text === null ? null : JSON.parse(text)
}

export async function readBoundedText(
  response: Pick<Response, 'body'>,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let bytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel()
      throw new Error('Outbound response exceeds the size limit.')
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** Only permit same-origin relative returns; payment completion is never inferred from redirects. */
export function safeRelativeRedirect(value: string | undefined, fallback: string): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\r\n]/.test(value))
    return fallback
  return value
}
