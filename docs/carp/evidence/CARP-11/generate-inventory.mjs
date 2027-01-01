/**
 * CARP-11 prep — remaining encode/job callsite inventory generator.
 *
 * Mechanical snapshot over a git ref (default HEAD) of every surface
 * CARP-11's boundary enforcement will have to disposition:
 *   - Sharp call lines and importers (image encode/decode)
 *   - FFmpeg resolver importers and their spawn/execFile lines
 *   - Registered Payload task slugs (the job surface)
 *   - Enqueue callsites: the CARP-02 guarded wrapper vs raw jobs.queue
 *
 * The script records facts only; the human classification of each
 * callsite (executor context, disposition) lives in PREP.md beside
 * the generated inventory.json.
 *
 * Run from a repo checkout:
 *   node docs/carp/evidence/CARP-11/generate-inventory.mjs [git-ref]
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ref = process.argv[2] ?? 'HEAD'
const grep = (pattern, flags = ['-n']) => {
  try {
    return execFileSync('git', ['grep', ...flags, pattern, ref, '--', 'src'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(`${ref}:`, ''))
  } catch {
    return [] // git grep exits 1 on no matches
  }
}

const sha = execFileSync('git', ['rev-parse', ref], { encoding: 'utf8' }).trim()
const isSourceFile = (file) => /\.(ts|tsx)$/.test(file) && !file.includes('.test.')

const groupLines = (lines) => {
  const grouped = {}
  for (const line of lines) {
    const match = /^([^:]+):(\d+):/.exec(line)
    if (!match) continue
    const [, file, lineNo] = match
    if (!isSourceFile(file)) continue
    ;(grouped[file] ??= []).push(Number(lineNo))
  }
  return Object.entries(grouped)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, lineNumbers]) => ({ file, lines: lineNumbers }))
}

const sharpCallLines = groupLines(grep('sharp('))
const sharpImporters = grep("from 'sharp'", ['-l']).filter(isSourceFile).sort()
const ffmpegResolverImporters = grep('resolveFfmpegBinary\\|resolveFfprobeBinary', ['-l'])
  .filter(isSourceFile)
  .sort()
const ffmpegSpawnLines = groupLines(
  ffmpegResolverImporters.flatMap((file) =>
    grep('spawn(\\|execFile(', ['-n']).filter((line) => line.startsWith(`${file}:`)),
  ),
)
// Task slugs with their registering file, from tasks.ts files only.
const taskSlugFiles = {}
for (const line of grep("slug: '")) {
  const match = /^([^:]+):(\d+):.*slug: '([a-z0-9-]+)'/.exec(line)
  if (!match) continue
  const [, file, , slug] = match
  if (!file.endsWith('tasks.ts')) continue
  ;(taskSlugFiles[slug] ??= []).push(file)
}
const guardedEnqueueFiles = grep('queueJobGuarded', ['-l']).filter(isSourceFile).sort()
const rawJobsQueueLines = grep('jobs\\.queue(').filter((line) => {
  const file = line.split(':')[0]
  return isSourceFile(file)
})

const inventory = {
  lane: 'CARP-11 prep — remaining encode/job callsite inventory',
  generatedFromSha: sha,
  generator: 'docs/carp/evidence/CARP-11/generate-inventory.mjs',
  counts: {
    sharpFiles: sharpCallLines.length,
    sharpCallLines: sharpCallLines.reduce((sum, entry) => sum + entry.lines.length, 0),
    ffmpegResolverFiles: ffmpegResolverImporters.length,
    taskSlugs: Object.keys(taskSlugFiles).length,
    guardedEnqueueFiles: guardedEnqueueFiles.length,
    rawJobsQueueLines: rawJobsQueueLines.length,
  },
  sharp: sharpCallLines,
  sharpImporters,
  ffmpegResolverImporters,
  ffmpegSpawnLines,
  taskSlugs: taskSlugFiles,
  guardedEnqueueFiles,
  rawJobsQueueLines,
}

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), 'inventory.json')
writeFileSync(target, `${JSON.stringify(inventory, null, 2)}\n`)
console.log(`wrote ${target}`)
console.log(JSON.stringify(inventory.counts))
