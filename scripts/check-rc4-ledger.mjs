#!/usr/bin/env node
/**
 * RC4-00 gate: mechanically validate the RC4 90-area ledger.
 *
 * Checks docs/rc4/RC4-90-AREA-LEDGER.csv and .md (and the provider
 * register's shape) for the invariants the RC4 charter depends on:
 *   - exactly 90 areas, IDs 1..90, unique
 *   - every row carries an E3 target, a requirement with a named
 *     source, a primary RC4 pass, a provider mode and a status from
 *     the enforced vocabularies
 *   - split RC3 claims stay split: a row whose exit level contains
 *     "/" must carry explicit per-subclaim level entries
 *   - the MD and CSV forms agree on every area's exit level, exactly
 *   - the recounted distribution still equals the RC3 exit
 *     distribution (a transcription error here fails the gate)
 *
 * Exits 0 when the ledger is sound, 1 with a failure list otherwise.
 * Run directly or via `npm run check:rc4-ledger`.
 */
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url).pathname
const csvPath = `${root}docs/rc4/RC4-90-AREA-LEDGER.csv`
const mdPath = `${root}docs/rc4/RC4-90-AREA-LEDGER.md`
const registerPath = `${root}docs/rc4/PROVIDER-ACCEPTANCE.csv`

const failures = []
const fail = (msg) => failures.push(msg)

/** Minimal CSV parser: quoted fields, embedded commas/newlines, CRLF or LF. */
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i++
        } else inQuotes = false
      } else field += ch
    } else if (ch === '"') inQuotes = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else field += ch
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  const [header, ...data] = rows
  return data.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ''])))
}

const PROVIDER_MODES = ['none', 'local', 'sandbox', 'live', 'blocked']
const STATUSES = ['NOT RUN', 'IN PROGRESS', 'BLOCKED', 'PASS', 'FAIL']
const REQ_SOURCES = [
  'LEDGER',
  'LEDGER+SOL',
  'PROPOSED-BY-SOL',
  'CHARTER+LEDGER',
  'CHARTER+LEDGER+SOL',
]
const LEVEL_TOKEN = /^(NOT VERIFIED|E[0-4])\b/
const PASSES = new Set(Array.from({ length: 17 }, (_, i) => `RC4-${String(i).padStart(2, '0')}`))

// ---- CSV ledger ----
const ledger = parseCsv(readFileSync(csvPath, 'utf8'))
if (ledger.length !== 90) fail(`ledger has ${ledger.length} data rows, expected exactly 90`)
const seen = new Set()
for (const r of ledger) {
  const id = Number(r.area)
  if (!Number.isInteger(id) || id < 1 || id > 90) fail(`row with invalid area id: "${r.area}"`)
  if (seen.has(id)) fail(`duplicate area id: ${id}`)
  seen.add(id)
  const tag = `area ${id || r.area}`
  if (!r.name?.trim()) fail(`${tag}: missing capability name`)
  if (!r.rc3_exit_level?.trim()) fail(`${tag}: missing RC3 exit level`)
  if (r.e3_target !== 'E3') fail(`${tag}: e3_target is "${r.e3_target}", expected "E3"`)
  if (!r.e3_requirement?.trim()) fail(`${tag}: missing E3 requirement`)
  if (!REQ_SOURCES.includes(r.e3_requirement_source))
    fail(`${tag}: requirement source "${r.e3_requirement_source}" not in vocabulary`)
  if (!PASSES.has(r.primary_pass))
    fail(`${tag}: primary pass "${r.primary_pass}" is not RC4-00..RC4-16`)
  if (!r.dependencies?.trim()) fail(`${tag}: missing dependencies`)
  if (!PROVIDER_MODES.includes(r.provider_mode))
    fail(`${tag}: provider mode "${r.provider_mode}" not in vocabulary`)
  if (!STATUSES.includes(r.rc4_status)) fail(`${tag}: status "${r.rc4_status}" not in vocabulary`)
  if (!('evidence_path' in r)) fail(`${tag}: evidence_path column missing`)
  if (r.rc4_status === 'PASS' && !r.evidence_path?.trim())
    fail(`${tag}: status PASS with no evidence path`)
  // Split claims must stay split, with a level per subclaim.
  const subs = (r.subclaims ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  if ((r.rc3_exit_level ?? '').includes('/')) {
    if (subs.length < 2) fail(`${tag}: split exit level but fewer than 2 subclaim entries`)
    for (const s of subs) {
      const eq = s.lastIndexOf('=')
      if (eq < 0 || !LEVEL_TOKEN.test(s.slice(eq + 1).trim()))
        fail(`${tag}: subclaim without a valid level: "${s}"`)
    }
  }
}
for (let id = 1; id <= 90; id++) if (!seen.has(id)) fail(`missing area id: ${id}`)

// ---- MD agreement ----
const md = readFileSync(mdPath, 'utf8')
const mdLevels = new Map()
for (const line of md.split('\n')) {
  const m = line.match(/^\|\s*(\d+)\s*\|[^|]*\|\s*([^|]+?)\s*\|/)
  if (m) mdLevels.set(Number(m[1]), m[2].trim())
}
for (const r of ledger) {
  const id = Number(r.area)
  if (!mdLevels.has(id)) fail(`area ${id}: no row in the MD ledger`)
  else if (mdLevels.get(id) !== r.rc3_exit_level.trim())
    fail(`area ${id}: MD level "${mdLevels.get(id)}" != CSV level "${r.rc3_exit_level.trim()}"`)
}

// ---- Distribution recount (must equal the RC3 exit distribution) ----
const levelTokens = (level) => {
  const out = []
  for (const t of ['NOT VERIFIED', 'E4', 'E3', 'E2', 'E1', 'E0'])
    out.push(...Array.from(level.matchAll(new RegExp(`\\b${t}\\b`, 'g')), () => t))
  return out
}
let whole = { E3: 0, E2: 0, E1: 0, E0: 0, 'NOT VERIFIED': 0 }
let splitRows = []
for (const r of ledger) {
  const toks = levelTokens(r.rc3_exit_level)
  if (r.rc3_exit_level.includes('/')) splitRows.push(Number(r.area))
  else if (toks.length === 1) whole[toks[0]]++
  else fail(`area ${r.area}: unparseable exit level "${r.rc3_exit_level}"`)
}
const expectWhole = { E3: 4, E2: 61, E1: 15, E0: 5, 'NOT VERIFIED': 1 }
for (const [lvl, want] of Object.entries(expectWhole))
  if (whole[lvl] !== want) fail(`distribution: whole ${lvl} rows = ${whole[lvl]}, expected ${want}`)
if (JSON.stringify(splitRows.sort((a, b) => a - b)) !== JSON.stringify([16, 59, 68, 74]))
  fail(`distribution: split rows are ${splitRows}, expected [16, 59, 68, 74]`)

// ---- Provider register shape ----
const register = parseCsv(readFileSync(registerPath, 'utf8'))
if (!register.length) fail('provider register has no rows')
for (const r of register) {
  if (!r.provider?.trim() || !r.areas?.trim() || !r.status?.trim())
    fail(`provider register row missing provider/areas/status: ${JSON.stringify(r).slice(0, 80)}`)
  if (!['BLOCKED', 'READY', 'DONE'].includes(r.status))
    fail(`provider register: status "${r.status}" not in vocabulary`)
}

// ---- Report ----
if (failures.length) {
  console.error(
    `RC4 ledger gate: FAIL (${failures.length} problem${failures.length === 1 ? '' : 's'})`,
  )
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log('RC4 ledger gate: PASS')
console.log(`  - 90 areas, IDs 1..90 unique`)
console.log(`  - every row: E3 target, sourced requirement, primary pass, provider mode, status`)
console.log(`  - split claims resolved: areas 16, 59, 68, 74 carry per-subclaim levels`)
console.log(`  - MD and CSV agree on all 90 exit levels`)
console.log(
  `  - distribution recount: E3 ${whole.E3} · E2 ${whole.E2} whole + splits · E1 ${whole.E1} whole · E0 ${whole.E0} · NOT VERIFIED ${whole['NOT VERIFIED']}`,
)
console.log(`  - provider register: ${register.length} blocked legs recorded`)
