#!/usr/bin/env node
/**
 * V1-UX-00 gate: mechanically validate the UX ledger seeded by UX-00.
 *
 * Checks docs/v1/ux/UX-LEDGER.csv and .md for the invariants the
 * V1-UX-01 program depends on:
 *   - exactly 90 areas, IDs 1..90, unique
 *   - every row carries an RC4 status (preserved provenance), a primary
 *     UX lane from the program vocabulary, and a UX-00 verdict from the
 *     enforced vocabulary
 *   - surface counts agree with the surface inventory's area mapping
 *     (a row may legitimately carry 0 surfaces — backend-only areas)
 *   - the MD rendering agrees with the CSV on verdict and lane per area
 *
 * Exits 0 when the ledger is sound, 1 with a failure list otherwise.
 * Run directly: `node scripts/check-v1-ux-ledger.mjs`.
 */
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url).pathname
const csvPath = `${root}docs/v1/ux/UX-LEDGER.csv`
const mdPath = `${root}docs/v1/ux/UX-LEDGER.md`
const inventoryPath = `${root}docs/v1/ux/UX-SURFACE-INVENTORY.csv`

const failures = []
const fail = (msg) => failures.push(msg)

/** Minimal CSV parser: quoted fields, embedded commas/newlines, CRLF or LF. */
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  const src = text.replace(/^﻿/, '')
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
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field.length || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.length > 1 || r[0] !== '')
}

function toObjects(rows) {
  const header = rows[0]
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

const VERDICTS = new Set(['BASELINED', 'BASELINED-WITH-FINDINGS', 'STATIC-ONLY', 'NOT-MEASURED'])
const LANES = new Set([
  'UX-01',
  'UX-02',
  'UX-03',
  'UX-04',
  'UX-05',
  'UX-06',
  'UX-07',
  'UX-08',
  'UX-09',
  'UX-10',
  'UX-11',
  'UX-12',
  'UX-13',
  'UX-14',
  'UX-15',
  'UX-16',
  'UX-17',
])

const ledger = toObjects(parseCsv(readFileSync(csvPath, 'utf8')))
if (ledger.length !== 90) fail(`UX ledger has ${ledger.length} rows, expected 90`)
const seen = new Set()
for (const row of ledger) {
  const area = Number(row.area)
  if (!Number.isInteger(area) || area < 1 || area > 90) fail(`bad area id: ${row.area}`)
  if (seen.has(area)) fail(`duplicate area id: ${area}`)
  seen.add(area)
  if (!row.rc4_status) fail(`area ${area}: missing rc4_status`)
  if (!LANES.has(row.primary_ux_lane)) fail(`area ${area}: bad primary lane ${row.primary_ux_lane}`)
  if (!VERDICTS.has(row.ux00_baseline_verdict))
    fail(`area ${area}: bad verdict ${row.ux00_baseline_verdict}`)
}
for (let a = 1; a <= 90; a++) if (!seen.has(a)) fail(`missing area ${a}`)

// Surface counts vs the inventory's area mapping.
const inventory = toObjects(parseCsv(readFileSync(inventoryPath, 'utf8')))
const invCounts = new Map()
for (const s of inventory) {
  for (const part of String(s.rc4_areas).split(';')) {
    const n = Number(part.trim())
    if (Number.isInteger(n) && n >= 1 && n <= 90) invCounts.set(n, (invCounts.get(n) ?? 0) + 1)
  }
}
for (const row of ledger) {
  const area = Number(row.area)
  const declared = (String(row.surface_ids).match(/S\d{3}/g) ?? []).length
  if (Number(row.surface_count) !== declared)
    fail(`area ${area}: surface_count ${row.surface_count} != surface_ids count ${declared}`)
  const inv = invCounts.get(area) ?? 0
  if (inv !== declared)
    fail(`area ${area}: ledger surfaces ${declared} != inventory mapping ${inv}`)
}

// MD agreement: each MD table row must carry the same verdict + lane.
const md = readFileSync(mdPath, 'utf8')
const mdRows = new Map()
for (const line of md.split('\n')) {
  if (!line.startsWith('|')) continue
  const cells = line.split('|').map((c) => c.trim())
  // cells: ['', area, name, rc4, surfaces, lane, verdict, findings, '']
  if (cells.length < 8 || !/^\d+$/.test(cells[1])) continue
  mdRows.set(Number(cells[1]), {
    lane: cells[5],
    verdict: cells[6],
    surfaces: Number(cells[4]),
  })
}
if (mdRows.size !== 90) fail(`UX ledger MD has ${mdRows.size} area rows, expected 90`)
for (const row of ledger) {
  const area = Number(row.area)
  const mdRow = mdRows.get(area)
  if (!mdRow) {
    fail(`area ${area}: missing from MD`)
    continue
  }
  if (mdRow.verdict !== row.ux00_baseline_verdict)
    fail(`area ${area}: MD verdict ${mdRow.verdict} != CSV ${row.ux00_baseline_verdict}`)
  if (mdRow.lane !== row.primary_ux_lane)
    fail(`area ${area}: MD lane ${mdRow.lane} != CSV ${row.primary_ux_lane}`)
  if (mdRow.surfaces !== Number(row.surface_count))
    fail(`area ${area}: MD surfaces ${mdRow.surfaces} != CSV ${row.surface_count}`)
}

if (failures.length) {
  console.error(`UX ledger check FAILED (${failures.length}):`)
  for (const f of failures) console.error(` - ${f}`)
  process.exit(1)
}
console.log('UX ledger check passed: 90 areas, verdicts/lanes/surface counts agree (CSV + MD).')
