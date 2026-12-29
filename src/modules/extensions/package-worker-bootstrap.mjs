/**
 * EXTENSION-PRO A04 — the package worker bootstrap.
 *
 * This host-owned entry is the ONLY code the host asks Node to run for a
 * package: the supervisor spawns it inside the package's materialized
 * directory, under a scrubbed environment and (where supported) Node's
 * permission model. The bootstrap connects back to the host's Unix
 * socket, authenticates with the per-launch token, loads the plugin's
 * entry module, completes the protocol v1 hello/describe handshake
 * from the reviewed descriptor staged beside the code, and then serves
 * invoke / event frames by dispatching to the plugin's declared tools.
 *
 * The plugin's code never sees the channel token file path, the host's
 * environment, or any CMS credential — it receives invoke bodies plus
 * the host-resolved execution context (plugin, site, actor, action,
 * request ID), and nothing else crosses the boundary in either
 * direction except protocol frames.
 *
 * Transport frames (auth / auth-ok / ping / pong / shutdown /
 * event-ack) manage the channel itself; every protocol frame is a
 * frozen v1 message (hello / describe / invoke / response / event).
 */
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const MAX_FRAME_BYTES = 262_144

const fail = (message) => {
  process.stderr.write(`renegade-extension-worker: ${message}\n`)
  process.exit(1)
}

const args = new Map()
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1])
}
const packageDir = args.get('--dir')
const socketPath = args.get('--socket')
const tokenFile = args.get('--token-file')
if (!packageDir || !socketPath || !tokenFile) fail('missing --dir, --socket or --token-file')

const token = (await readFile(tokenFile, 'utf8')).trim()
const descriptor = JSON.parse(await readFile(join(packageDir, 'descriptor.json'), 'utf8'))

/* ------------------------------------------------------------------ */
/* Channel                                                             */
/* ------------------------------------------------------------------ */

const socket = connect(socketPath)
await new Promise((resolve, reject) => {
  socket.once('connect', resolve)
  socket.once('error', reject)
}).catch((error) => fail(`cannot connect to host socket: ${error.message}`))

let buffer = ''
const frameHandlers = new Set()
socket.setEncoding('utf8')
socket.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline === -1) {
      if (buffer.length > MAX_FRAME_BYTES) fail('oversized frame from host')
      return
    }
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    if (!line.trim()) continue
    let frame
    try {
      frame = JSON.parse(line)
    } catch {
      fail('unparseable frame from host')
    }
    for (const handler of [...frameHandlers]) handler(frame)
  }
})
socket.on('close', () => process.exit(0))

const send = (frame) => {
  const line = `${JSON.stringify(frame)}\n`
  if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
    // A worker must never emit an oversized frame; fail this response
    // closed instead of violating the frozen budget on the wire.
    throw new Error('response exceeds the frozen message budget')
  }
  socket.write(line)
}

const waitForFrame = (predicate, timeoutMs, label) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      frameHandlers.delete(handler)
      reject(new Error(`timed out waiting for ${label}`))
    }, timeoutMs)
    const handler = (frame) => {
      if (!predicate(frame)) return
      clearTimeout(timer)
      frameHandlers.delete(handler)
      resolve(frame)
    }
    frameHandlers.add(handler)
  })

send({ type: 'auth', token })
await waitForFrame((frame) => frame.type === 'auth-ok', 10_000, 'host auth-ok').catch((error) =>
  fail(error.message),
)

/* ------------------------------------------------------------------ */
/* Network egress guard                                                */
/* ------------------------------------------------------------------ */

/**
 * The worker's network posture comes from the host's resolution
 * (A08-fix), in one of three modes:
 *
 * - `granted` — catalogue egress (external-provider budget plus the
 *   review-governed `network.egress` grant): no guard is installed.
 * - `bound` — deployment-bound egress: endpoints the deployment policy
 *   bound for this package (its own database is the canonical case)
 *   are reachable, and everything else is denied. A bound endpoint is
 *   deployment-granted; it is NOT the `network.egress` catalogue
 *   grant and confers no reach beyond the bound targets.
 * - anything else (`denied`, unset) — no egress: the usual network
 *   entry points are replaced with denials BEFORE any plugin code
 *   loads.
 *
 * The guard is defence in depth for operator-reviewed packages, not a
 * boundary against adversarial code: Node's permission model (which
 * the supervisor uses for the filesystem, child processes and worker
 * threads) does not restrict TCP in this Node line, so hard network
 * isolation remains an OS-sandbox concern for the deployment
 * (recorded as a gap in the A04 handoff).
 */
const egressMode = process.env.RENEGADE_EXTENSION_EGRESS
if (egressMode !== 'granted') {
  const require = createRequire(import.meta.url)
  const deniedError = (what) => {
    const error = new Error(`network egress denied for this package: ${what}`)
    error.code = 'ERR_ACCESS_DENIED'
    return error
  }
  const denied = (what) => () => {
    throw deniedError(what)
  }

  /* Bound-endpoint matching (bound mode only). The host passes the
   * canonical endpoint strings it resolved from deployment policy;
   * they are re-parsed here so the guard trusts nothing but the
   * supervisor's own environment. */
  const parseBoundEndpoints = (raw) => {
    if (typeof raw !== 'string') return []
    let list
    try {
      list = JSON.parse(raw)
    } catch {
      return []
    }
    if (!Array.isArray(list)) return []
    const parsed = []
    for (const entry of list) {
      if (typeof entry !== 'string') continue
      const tcp = /^tcp:\/\/([^/:]+):(\d{1,5})$/.exec(entry.trim())
      if (tcp) {
        parsed.push({ kind: 'tcp', host: tcp[1].toLowerCase(), port: Number(tcp[2]) })
        continue
      }
      const unix = /^unix:\/\/(.+)$/.exec(entry.trim())
      if (unix) parsed.push({ kind: 'unix', path: unix[1] })
    }
    return parsed
  }
  const boundEndpoints =
    egressMode === 'bound'
      ? parseBoundEndpoints(process.env.RENEGADE_EXTENSION_BOUND_ENDPOINTS)
      : []
  const normalizeHost = (host) => {
    const lowered = String(host).toLowerCase()
    return lowered === 'localhost' || lowered === '::1' ? '127.0.0.1' : lowered
  }
  const connectTarget = (args) => {
    // Node's own createConnection reaches Socket.prototype.connect
    // with the *normalized args array* as the single argument
    // ([options, callback, Symbol(normalizedArgs)]); direct calls
    // arrive in the documented (port, host) / (path) / (options)
    // forms. Unwrap the array form first.
    const list = Array.isArray(args[0]) ? args[0] : args
    const [first, second] = list
    if (typeof first === 'string') return { kind: 'unix', path: first }
    if (typeof first === 'number')
      return {
        kind: 'tcp',
        host: typeof second === 'string' ? second : 'localhost',
        port: first,
      }
    if (first && typeof first === 'object') {
      if (typeof first.path === 'string') return { kind: 'unix', path: first.path }
      if (typeof first.port === 'number')
        return {
          kind: 'tcp',
          host: typeof first.host === 'string' ? first.host : 'localhost',
          port: first.port,
        }
    }
    return null
  }
  const isBoundTarget = (target) => {
    if (!target) return false
    return boundEndpoints.some((endpoint) => {
      if (endpoint.kind !== target.kind) return false
      if (endpoint.kind === 'tcp')
        return (
          endpoint.port === target.port &&
          normalizeHost(endpoint.host) === normalizeHost(target.host)
        )
      // A unix binding names the socket path itself or the directory
      // holding it (a PostgreSQL unix endpoint is a directory whose
      // socket file is `.s.PGSQL.<port>`).
      return target.path === endpoint.path || target.path.startsWith(`${endpoint.path}/`)
    })
  }
  const guardConnect = (original) =>
    function (...args) {
      if (!isBoundTarget(connectTarget(args))) throw deniedError('net.connect')
      return original.apply(this, args)
    }

  try {
    const net = require('node:net')
    if (egressMode === 'bound') {
      net.connect = guardConnect(net.connect)
      net.createConnection = guardConnect(net.createConnection)
    } else {
      net.connect = denied('net.connect')
      net.createConnection = denied('net.createConnection')
    }
    // Reassigning the exports object does not reach plugin code that
    // took the ESM namespace (`await import('node:net')` snapshots
    // the bindings). The prototype methods are shared by every
    // socket however it was obtained, so guard there too. This runs
    // after the bootstrap's own channel is connected, and the plugin
    // never owns a socket of its own in this design.
    if (net.Socket?.prototype)
      net.Socket.prototype.connect =
        egressMode === 'bound' ? guardConnect(net.Socket.prototype.connect) : denied('net.connect')
    if (net.Server?.prototype) net.Server.prototype.listen = denied('net.listen')
  } catch {
    // Builtin shape differs; the remaining guards still apply.
  }
  try {
    const http = require('node:http')
    http.request = denied('http.request')
    http.get = denied('http.get')
    const https = require('node:https')
    https.request = denied('https.request')
    https.get = denied('https.get')
  } catch {
    // As above.
  }
  try {
    const dns = require('node:dns')
    if (egressMode === 'bound') {
      // Name resolution is part of reaching a bound endpoint: lookups
      // are allowed for bound TCP hostnames only, nothing else.
      const boundHosts = new Set(
        boundEndpoints
          .filter((endpoint) => endpoint.kind === 'tcp')
          .map((endpoint) => normalizeHost(endpoint.host)),
      )
      const guardLookup = (original) =>
        function (hostname, ...rest) {
          if (!boundHosts.has(normalizeHost(hostname))) throw deniedError('dns.lookup')
          return original.call(this, hostname, ...rest)
        }
      dns.lookup = guardLookup(dns.lookup)
      if (dns.promises) {
        dns.promises.lookup = guardLookup(dns.promises.lookup)
        dns.promises.resolve = denied('dns.resolve')
      }
    } else {
      dns.lookup = denied('dns.lookup')
      if (dns.promises) {
        dns.promises.lookup = denied('dns.lookup')
        dns.promises.resolve = denied('dns.resolve')
      }
    }
  } catch {
    // As above.
  }
  globalThis.fetch = denied('fetch')
}

/* ------------------------------------------------------------------ */
/* Plugin load                                                         */
/* ------------------------------------------------------------------ */

const packageJson = JSON.parse(
  await readFile(join(packageDir, 'package.json'), 'utf8').catch(() => '{}'),
)
const entryCandidates = [
  packageJson?.renegade?.entry,
  packageJson?.main,
  'src/index.ts',
  'src/index.mjs',
  'src/index.js',
  'index.ts',
  'index.mjs',
  'index.js',
].filter((candidate) => typeof candidate === 'string' && candidate.length > 0)
const entry = entryCandidates.find((candidate) => existsSync(join(packageDir, candidate)))
if (!entry) fail(`no plugin entry found (looked for ${entryCandidates.join(', ')})`)

let definition
try {
  const entryModule = await import(pathToFileURL(join(packageDir, entry)).href)
  definition = entryModule.extension ?? entryModule.default?.extension ?? entryModule.default
} catch (error) {
  fail(`plugin entry failed to load: ${error instanceof Error ? error.message : String(error)}`)
}
if (!definition || typeof definition !== 'object')
  fail('plugin entry does not export an extension definition')

const tools = new Map()
for (const tool of definition.tools ?? []) {
  if (!tool?.manifest?.name || typeof tool.execute !== 'function') continue
  // Command → tool binding (the descriptor declares the public action
  // namespace; the entry binds tools to it three ways, first hit
  // wins): by full tool name, by the tool's permission key (the
  // workbook sample's shape — command `booking.reserve` is the
  // permission of tool `…workshops.reserve`), and by the tool name's
  // final segment (tool `example.records.export` serves command
  // `records.export`). The map is per-worker — one plugin per
  // process — so the short segment key cannot collide across plugins.
  if (!tools.has(tool.manifest.name)) tools.set(tool.manifest.name, tool)
  if (tool.manifest.permission && !tools.has(tool.manifest.permission))
    tools.set(tool.manifest.permission, tool)
  const shortName = tool.manifest.name.split('.').pop()
  if (shortName && !tools.has(shortName)) tools.set(shortName, tool)
}
const hooks = definition.hooks ?? {}
const commands = new Map((descriptor.commands ?? []).map((command) => [command.id, command]))

/* ------------------------------------------------------------------ */
/* Records channel (A07-fix)                                           */
/* ------------------------------------------------------------------ */

/**
 * The worker side of the A07-fix records channel: the host-stored
 * custom records a package declares in its descriptor (A07 scoped
 * plugin storage), reached through request/result frames on this
 * same authenticated channel. The client is created per operation
 * the host dispatches (an invoke, an event) and bound to that
 * operation's host-resolved context — plugin from the reviewed
 * descriptor beside the code, site and actor from the frame the
 * host sent. Plugin code receives the client on its execution
 * context and can supply only the operation, the definition name,
 * the key and the data: the frame names no plugin, no site and no
 * actor of its own choosing, and the host re-checks authority for
 * every operation before answering. A refusal rejects the call
 * with an error carrying the result's code — never an empty
 * success. Timeouts are the frozen protocol budgets: 1s for reads,
 * 2s for durable writes.
 */
const recordsPending = new Map()
let recordsSequence = 0

const recordsCall = (bound, frame) =>
  new Promise((resolve, reject) => {
    const id = `records-${process.pid}-${++recordsSequence}`
    const timeoutMs = frame.op === 'get' || frame.op === 'list' ? 1_000 : 2_000
    const timer = setTimeout(() => {
      recordsPending.delete(id)
      const error = new Error(
        `records ${frame.op} on ${frame.definition} was not answered within ${timeoutMs}ms`,
      )
      error.name = 'RecordsChannelErrorV1'
      error.code = 'protocol.unavailable'
      reject(error)
    }, timeoutMs)
    recordsPending.set(id, { resolve, reject, timer })
    try {
      send({ v: 1, type: 'records', id, ...frame, context: bound })
    } catch (error) {
      clearTimeout(timer)
      recordsPending.delete(id)
      reject(error)
    }
  })

const settleRecords = (frame) => {
  const pending = recordsPending.get(frame.id)
  if (!pending) return
  recordsPending.delete(frame.id)
  clearTimeout(pending.timer)
  if (frame.ok) {
    pending.resolve(frame)
    return
  }
  const error = new Error(
    frame.message ?? `records operation refused (${frame.code ?? 'unknown code'})`,
  )
  error.name = 'RecordsChannelErrorV1'
  error.code = typeof frame.code === 'string' ? frame.code : 'protocol.unavailable'
  pending.reject(error)
}

const makeRecordsClient = (bound) => ({
  get: async (definition, key, options = {}) => {
    const result = await recordsCall(bound, {
      op: 'get',
      definition,
      key,
      ...(options.version !== undefined ? { version: options.version } : {}),
    })
    return result.record ?? null
  },
  list: async (definition, options = {}) => {
    const result = await recordsCall(bound, {
      op: 'list',
      definition,
      ...(options.version !== undefined ? { version: options.version } : {}),
    })
    return result.records ?? []
  },
  put: async (definition, key, data, options = {}) => {
    const result = await recordsCall(bound, {
      op: 'put',
      definition,
      key,
      data,
      ...(options.version !== undefined ? { version: options.version } : {}),
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
    })
    return result.record
  },
  remove: async (definition, key, options = {}) => {
    const result = await recordsCall(bound, {
      op: 'remove',
      definition,
      key,
      ...(options.version !== undefined ? { version: options.version } : {}),
    })
    return result.removed === true
  },
})

/* ------------------------------------------------------------------ */
/* Handshake                                                           */
/* ------------------------------------------------------------------ */

send({
  v: 1,
  type: 'hello',
  plugin: descriptor.plugin,
  protocolMajors: [1],
  keyId: descriptor.publisher.keyId,
  digest: descriptor.publisher.digest,
  release: descriptor.versions.release,
  schemaRange: descriptor.versions.schemaRange,
  health: 'healthy',
  contributions: (descriptor.contributions ?? []).map((contribution) => contribution.id),
})
send({
  v: 1,
  type: 'describe',
  plugin: descriptor.plugin,
  contributions: descriptor.contributions ?? [],
})

/* ------------------------------------------------------------------ */
/* Serving                                                             */
/* ------------------------------------------------------------------ */

const seenEvents = new Set()
let shuttingDown = false

const respondError = (id, status, code) => {
  try {
    send({ v: 1, id, status, code, correlationId: id })
  } catch {
    // The channel is gone; nothing more can be said.
  }
}

const runInvoke = async (message) => {
  const command = commands.get(message.action)
  const tool = command
    ? (tools.get(command.id) ?? tools.get(command.id.split('.').pop()))
    : undefined
  if (!tool) {
    respondError(message.id, 'unavailable', 'protocol.unavailable')
    return
  }
  const timeoutMs =
    typeof tool.manifest.timeoutMs === 'number' && tool.manifest.timeoutMs > 0
      ? tool.manifest.timeoutMs
      : 5_000
  const context = {
    plugin: descriptor.plugin,
    site: message.site,
    actor: message.actor,
    action: message.action,
    requestId: message.id,
    records: makeRecordsClient({
      site: message.site,
      actor: message.actor,
      requestId: message.id,
    }),
  }
  try {
    const output = await Promise.race([
      Promise.resolve().then(() => tool.execute(message.body ?? {}, context)),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`tool ${tool.manifest.name} timed out`)), timeoutMs),
      ),
    ])
    const result = output && typeof output === 'object' ? output : {}
    const response = { v: 1, id: message.id, status: 'accepted', result }
    // Scalar result fields are also promoted to the response's top
    // level — the workbook's committed-operation shape is flat
    // ({status, operation, reservation, revision}). Reserved envelope
    // keys are never overwritten by plugin output.
    const reserved = new Set([
      'v',
      'id',
      'status',
      'result',
      'code',
      'correlationId',
      'retryAfterSeconds',
    ])
    for (const [key, value] of Object.entries(result)) {
      if (reserved.has(key)) continue
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
        response[key] = value
    }
    send(response)
  } catch (error) {
    process.stderr.write(
      `renegade-extension-worker: invoke ${message.action} failed: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    respondError(message.id, 'unavailable', 'protocol.unavailable')
  }
}

const runEvent = async (message) => {
  const key = `${message.site}:${message.event}`
  if (seenEvents.has(key)) {
    send({ type: 'event-ack', event: message.event, duplicate: true })
    return
  }
  // A08-fix-2 (B07 F-08): no onEvent hook means there is no consumer
  // to commit this event. Acking here would durably record a delivery
  // nobody applied — the worst failure class in the delivery path —
  // so refuse, without recording the event as seen: the host keeps
  // the delivery pending, retries per its doctrine and dead-letters
  // with this diagnostic attached.
  if (typeof hooks.onEvent !== 'function') {
    process.stderr.write(
      `renegade-extension-worker: event ${message.event} refused: this package has no onEvent hook, so no consumer can commit it\n`,
    )
    send({ type: 'event-ack', event: message.event, error: true, code: 'no-event-hook' })
    return
  }
  seenEvents.add(key)
  try {
    // A07-fix: the hook also receives the execution context as its
    // second argument (hooks written for A04 ignore it). Its records
    // client is bound to the event's site with no actor — event-path
    // operations run under the plugin's own reviewed authority, and
    // the host's recorded-review intersection still applies.
    await hooks.onEvent(message, {
      plugin: descriptor.plugin,
      site: message.site,
      actor: null,
      action: message.kind,
      requestId: message.event,
      records: makeRecordsClient({
        site: message.site,
        actor: null,
        requestId: message.event,
      }),
    })
    send({ type: 'event-ack', event: message.event, duplicate: false })
  } catch (error) {
    // Not committed: un-record so a redelivery can retry, and say so.
    seenEvents.delete(key)
    process.stderr.write(
      `renegade-extension-worker: event ${message.event} failed: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    send({ type: 'event-ack', event: message.event, error: true })
  }
}

frameHandlers.add((frame) => {
  if (shuttingDown) return
  if (frame.type === 'ping') {
    send({ type: 'pong', nonce: frame.nonce })
    return
  }
  if (frame.type === 'shutdown') {
    shuttingDown = true
    setTimeout(() => process.exit(0), 10)
    return
  }
  if (frame.type === 'records-result' && typeof frame.id === 'string') {
    settleRecords(frame)
    return
  }
  if (typeof frame.action === 'string' && typeof frame.id === 'string') {
    void runInvoke(frame)
    return
  }
  if (typeof frame.event === 'string' && typeof frame.kind === 'string') {
    void runEvent(frame)
  }
})

process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
