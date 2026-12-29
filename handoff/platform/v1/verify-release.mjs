// EXTENSION-PRO A12 — local verifier for the platform v1 release record.
//
// Usage: node verify-release.mjs [handoffRoot]
//   handoffRoot defaults to the workspace root (the directory
//   whose handoff/ tree holds platform/v1, three levels up).
//   Run it from any directory; it reads only files under handoffRoot.
//
// It checks, mechanically:
//   1. every artifact named in release.json exists and its SHA-256
//      matches the recorded digest (a non-hex digest is a failure);
//   2. the B09 report exists, its digest matches release.json, its
//      own index verifies, and its verdict is PASS;
//   3. the rc6 candidate record (candidates.json in A11-rc6)
//      agrees with release.json on commit, product version,
//      archive digest and migration count, and the A11-rc6 index
//      verifies;
//   4. every required evidence ID in release.json is present in
//      the B09 report with a recorded result;
//   5. the recorded plugin version pairs have descriptor files in
//      their handoff release directories.
//
// Verdict: prints PASS only when all checks pass AND the owner
// performance exception is recorded in release.json; otherwise
// prints HOLD with every reason. Exit 0 iff PASS.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(process.argv[2] ?? join(here, '..', '..', '..'))
const failures = []
const notes = []
const fail = (m) => failures.push(m)
const ok = (m) => notes.push(m)

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'))
const verifyIndex = (dirRel) => {
  const idxPath = join(root, dirRel, 'index.sha256')
  if (!existsSync(idxPath)) return fail(`missing index: ${dirRel}/index.sha256`)
  let bad = 0
  for (const line of readFileSync(idxPath, 'utf8').split('\n').filter(Boolean)) {
    const m = line.match(/^([0-9a-f]{64})  (.+)$/)
    if (!m) {
      bad++
      continue
    }
    const p = join(root, dirRel, m[2])
    if (!existsSync(p) || sha256(p) !== m[1]) bad++
  }
  if (bad) fail(`${dirRel}/index.sha256: ${bad} entries fail verification`)
  else ok(`${dirRel}/index.sha256 verifies`)
}

const releasePath = join(here, 'release.json')
if (!existsSync(releasePath)) {
  console.log('HOLD — release.json missing')
  process.exit(1)
}
const release = JSON.parse(readFileSync(releasePath, 'utf8'))

// 1. Artifacts
for (const a of release.artifacts ?? []) {
  if (!/^[0-9a-f]{64}$/.test(a.sha256 ?? '')) {
    fail(`artifact ${a.path}: digest is not a SHA-256 (placeholder?)`)
    continue
  }
  const p = join(root, a.path)
  if (!existsSync(p)) {
    fail(`artifact missing: ${a.path}`)
    continue
  }
  if (sha256(p) !== a.sha256) fail(`artifact digest mismatch: ${a.path}`)
}
ok(`artifacts checked: ${(release.artifacts ?? []).length}`)

// 2. B09 report + index
const b09 = release.b09Report
const b09Path = join(root, b09.path)
if (!existsSync(b09Path)) fail(`B09 report missing: ${b09.path}`)
else {
  if (sha256(b09Path) !== b09.sha256) fail('B09 report digest mismatch')
  const report = readJson(b09.path)
  if (report.verdict !== 'PASS') fail(`B09 verdict is ${report.verdict}, not PASS`)
  if (report.candidateOfRecord?.commit !== release.cms.commit)
    fail('B09 candidate commit does not match release commit')
  // 4. Required evidence IDs
  const cellIds = new Set((report.cells ?? []).map((c) => c.id))
  const extra = { rebuildFromDocumentation: report.rebuildFromDocumentation?.result }
  for (const id of release.requiredEvidenceIds ?? []) {
    if (id === 'rebuildFromDocumentation') {
      if (extra.rebuildFromDocumentation !== 'PASS')
        fail('evidence missing/failed: rebuildFromDocumentation')
    } else if (!cellIds.has(id)) fail(`evidence missing from B09 report: ${id}`)
  }
  ok('B09 report digest, verdict and required evidence IDs verified')
}
verifyIndex('handoff/B/B09')

// 3. Candidate record agreement + rc6 index
const cand = readJson('handoff/A/A11-rc6/candidates.json')
const rc6 = (cand.candidates ?? []).find((c) => c.label === 'renegade-cms-extpro-rc6')
if (!rc6) fail('candidates.json has no rc6 entry')
else {
  if (rc6.commit !== release.cms.commit) fail('rc6 commit mismatch vs release.json')
  if (rc6.productVersion !== release.cms.productVersion) fail('rc6 product version mismatch')
  if (rc6.archiveSha256 !== release.cms.buildDigests.candidateOfRecord.sha256)
    fail('rc6 archive digest mismatch')
  if (rc6.migrations !== release.databaseRevisions.rc6) fail('rc6 migration count mismatch')
  ok('candidates.json agrees with release.json (commit, version, digest, migrations)')
}
verifyIndex('handoff/A/A11-rc6')

// 5. Plugin pairs have descriptors on record
const pairs = [
  [
    'handoff/B/B05-fix-3/releases',
    'example.workshops',
    release.pluginVersionPairs['example.workshops'].P,
  ],
  [
    'handoff/B/B05-fix-3/releases',
    'example.workshops',
    release.pluginVersionPairs['example.workshops']['P+1'],
  ],
  [
    'handoff/B/B05-fix-4/releases',
    'example.reading-guide',
    release.pluginVersionPairs['example.reading-guide'].P,
  ],
  [
    'handoff/B/B05-fix-4/releases',
    'example.reading-guide',
    release.pluginVersionPairs['example.reading-guide']['P+1'],
  ],
]
for (const [dir, key, v] of pairs) {
  if (!existsSync(join(root, dir, `${key}-${v}.descriptor.json`)))
    fail(`descriptor missing: ${dir}/${key}-${v}.descriptor.json`)
}
ok('plugin version pairs have descriptors on record')

// Owner exception gate
const exception = release.ownerException?.performance
if (!exception)
  fail(
    'owner performance exception not recorded (workbook rule: a failed threshold needs correction or an explicit documented owner exception for performance only)',
  )

for (const n of notes) console.log(`  ok  ${n}`)
if (failures.length) {
  console.log(`\nHOLD — ${failures.length} reason(s):`)
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
console.log('\nPASS — release record verified; owner exception on record.')
