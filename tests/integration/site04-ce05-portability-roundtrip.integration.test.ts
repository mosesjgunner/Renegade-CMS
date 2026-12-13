/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-04 CE-05 — migration/portability reality, SITE-side legs.
 *
 * The round-trip a real owner would run, through the canonical
 * portability tools only (src/scripts/portability.ts — the operator
 * CLI, not a test-only path):
 *
 *   build the F01 fixture on site A -> a genuine inquiry through the
 *   installed quote form (a submission + a lead contact, the way
 *   CE-07 proved the funnel) -> CLI export (encrypted archive)
 *   -> CLI preflight against an empty site (writes nothing)
 *   -> CLI import --apply into a site on a FRESH INSTANCE (its own
 *   migrated database) -> verify the new instance carries A's site.
 *
 * The fresh-instance shape is not a test convenience: the format's
 * identity-collision policy is instance-wide, so importing a site
 * back into the instance it was exported from aborts by design
 * (observed in this lane: every record identity-collided with its
 * own source, created 0, nothing overwritten — the non-destructive
 * policy working as ruled). Cross-instance is the supported restore.
 *
 * CE05-01 / CE05-02 are FIXED (fix/ce05-portability, the first
 * enforcement of the owner's pack-up-and-move principle):
 *
 * - CE05-01: the portable format now carries form-definitions,
 *   form-schemas, form-submissions and contacts. Under the owner's
 *   Dec 12, 2026 ruling, personal data (submissions + contacts)
 *   travels BY DEFAULT; the export's `--exclude-personal-data`
 *   uncheck leaves it behind, and the export report, the archive
 *   manifest and the import report all state the exact counts
 *   either way. This suite asserts both directions.
 * - CE05-02: starter-installed media assets carry a real checksum
 *   (recorded by the installer from the actual bytes; the exporter
 *   recomputes one for assets installed before that), so import
 *   byte-verification passes and the restored site keeps its kit
 *   imagery — with the verified digest written onto the restored
 *   records.
 *
 * The converter legs (WordPress source -> staged draft) run on the
 * dots' MIG converter as it exists and are covered by PRE-05; the
 * activation-wiring leg waits on PX-12's unhold (owner/counterparty
 * decision) and is NOT RUN here.
 */
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { runFormActions, submitPublicForm } from '../../src/modules/audience/service'
import { restorePortableArchive } from '../../src/modules/portability/contracts'
import { exportPortableSite } from '../../src/modules/portability/site-export'
import { installStarter } from '../../src/modules/starters/service'

const run = promisify(execFile)

let payload: Payload
const suffix = randomUUID().slice(0, 8)
const scratchDir = path.resolve(`scratch/site04-ce05-${suffix}`)
const archiveFile = path.join(scratchDir, 'f01-archive.json')
const excludedArchiveFile = path.join(scratchDir, 'f01-archive-excluded.json')
const archiveKey = randomBytes(32).toString('hex')
const visitorEmail = `ce05-visitor-${suffix}@example.test`

const makeSite = async (label: string) => {
  const site = (await payload.create({
    collection: 'sites',
    data: {
      name: `CE05 ${label} ${suffix}`,
      slug: `ce05-${label}-${suffix}`,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
    overrideAccess: true,
  } as never)) as Record<string, any>
  return String(site.id)
}

const countFor = async (collection: string, siteId: string) =>
  (
    await payload.count({
      collection: collection as never,
      where: { site: { equals: siteId } } as never,
      overrideAccess: true,
    } as never)
  ).totalDocs

const runCli = async (
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  allowFailure = false,
) => {
  try {
    const { stdout } = await run('npx', ['tsx', 'src/scripts/portability.ts', ...args], {
      cwd: process.cwd(),
      env,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 600_000,
    })
    return stdout
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message: string }
    // The import CLI exits 1 when its report carries failed rows —
    // a report, not a crash. Callers asserting on the report opt in.
    if (allowFailure && failure.stdout) return failure.stdout
    throw new Error(
      `portability CLI failed (${args[0]}):\nSTDOUT:\n${failure.stdout ?? ''}\nSTDERR:\n${failure.stderr ?? failure.message}`,
    )
  }
}

/** Run a one-off tsx script (written under scratch/) against a chosen
 * database — the second instance's legs of the round-trip. */
const runScript = async (file: string, env: NodeJS.ProcessEnv) => {
  const { stdout } = await run('npx', ['tsx', file], {
    cwd: process.cwd(),
    env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 600_000,
  })
  return stdout
}

/** The CLI prints its report as one pretty-printed JSON object; other
 * log lines are single-line. The report starts at a lone "{" line. */
const parseReport = (stdout: string) => {
  const lines = stdout.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] === '{') {
      try {
        return JSON.parse(lines.slice(i).join('\n'))
      } catch {
        // keep scanning upward
      }
    }
  }
  throw new Error('No JSON report found in portability CLI output.')
}

describe('SITE-04 CE-05 — export/restore round-trip via the canonical CLI', () => {
  let sourceSiteId: string
  let targetSiteId: string
  let census: Record<string, number>
  let censusTotal: number
  let restored: Record<string, unknown> | null = null

  /** The restore target is a FRESH INSTANCE (its own database): the
   * portability format's identity-collision policy is instance-wide,
   * so importing a site into the instance it was exported from
   * aborts by design (observed in this lane's first attempt — every
   * record collided with its own source; created 0, nothing
   * overwritten). Cross-instance is the supported restore shape. */
  const freshDbUrl = (() => {
    const url = new URL(process.env.DATABASE_URL ?? '')
    url.pathname = '/site04ce05fresh_release_acceptance'
    return url.toString()
  })()
  const freshEnv = {
    ...process.env,
    DATABASE_URL: freshDbUrl,
    INTEGRATION_DATABASE_URL: freshDbUrl,
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    mkdirSync(scratchDir, { recursive: true })
    sourceSiteId = await makeSite('source')
    const installed = await installStarter(payload, {
      siteId: sourceSiteId,
      starterId: 'local-services',
    })
    expect(installed.success).toBe(true)

    // The genuine inquiry (the CE-07 pattern): the installed quote
    // form submits and its intake actions record the lead — so the
    // source site holds a real form-submission and a real contact
    // before anything is exported.
    const forms = await payload.find({
      collection: 'form-definitions',
      where: { and: [{ site: { equals: sourceSiteId } }, { name: { equals: 'Quote Request' } }] },
      limit: 1,
      overrideAccess: true,
    } as never)
    const formDef = forms.docs[0] as any
    expect(formDef).toBeDefined()
    const loaded = await loadPublicForm(payload, String(formDef.id), sourceSiteId)
    expect(loaded).not.toBeNull()
    const submitted = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: {
        name: 'Robin Homeowner',
        email: visitorEmail,
        service: 'Bathroom remodel',
        details: 'CE-05 synthetic inquiry: the lead that must survive the move.',
        consent: true,
      },
      siteId: sourceSiteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `ce05-${suffix}`,
    })
    expect(submitted.errors).toBeUndefined()
    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states.every((state) => state.status === 'completed')).toBe(true)

    // The census the restore will be judged against: the export
    // function's own manifest (the CLI wraps this same function).
    const manifest = await exportPortableSite(payload, sourceSiteId)
    census = {}
    for (const record of manifest.records) {
      census[record.collection] = (census[record.collection] ?? 0) + 1
    }
    censusTotal = Object.values(census).reduce((a, b) => a + b, 0)
    expect(census['content']).toBeGreaterThan(3)
    expect(census['page-layouts']).toBeGreaterThan(8)
    // CE05-01: the default export carries the whole audience chain —
    // the definition, its schema, the inquiry's submission and the
    // lead contact it created.
    expect(census['form-definitions']).toBeGreaterThanOrEqual(1)
    expect(census['form-schemas']).toBeGreaterThanOrEqual(1)
    expect(census['form-submissions']).toBe(1)
    expect(census['contacts']).toBeGreaterThanOrEqual(1)
    expect(manifest.personalData?.included).toBe(true)
    expect(manifest.personalData?.exported).toEqual({
      'form-definitions': census['form-definitions'],
      'form-schemas': census['form-schemas'],
      'form-submissions': census['form-submissions'],
      contacts: census['contacts'],
    })
    expect(manifest.personalData?.excludedByChoice).toEqual({
      'form-submissions': 0,
      contacts: 0,
    })

    // The owner's uncheck, at the service layer: definitions and
    // schemas still travel, personal data does not, and the manifest
    // states the exact excluded counts.
    const excluded = await exportPortableSite(payload, sourceSiteId, {
      includePersonalData: false,
    })
    const excludedCensus: Record<string, number> = {}
    for (const record of excluded.records) {
      excludedCensus[record.collection] = (excludedCensus[record.collection] ?? 0) + 1
    }
    expect(excludedCensus['form-definitions']).toBe(census['form-definitions'])
    expect(excludedCensus['form-schemas']).toBe(census['form-schemas'])
    expect(excludedCensus['form-submissions']).toBeUndefined()
    expect(excludedCensus['contacts']).toBeUndefined()
    expect(excluded.personalData?.included).toBe(false)
    expect(excluded.personalData?.excludedByChoice).toEqual({
      'form-submissions': census['form-submissions'],
      contacts: census['contacts'],
    })

    targetSiteId = await makeSite('target')
  }, 600_000)

  afterAll(async () => {
    await payload.db.destroy?.().catch(() => undefined)
  })

  it('exports the fixture site to an encrypted archive through the CLI', async () => {
    const stdout = await runCli([
      'export',
      '--site-id',
      sourceSiteId,
      '--file',
      archiveFile,
      '--key',
      archiveKey,
    ])
    const report = parseReport(stdout)
    expect(report.state).toBe('completed')
    expect(report.records).toBe(censusTotal)
    // The export report states the personal-data counts out loud.
    expect(report.personalData?.included).toBe(true)
    expect(report.personalData?.exported).toEqual({
      'form-definitions': census['form-definitions'],
      'form-schemas': census['form-schemas'],
      'form-submissions': census['form-submissions'],
      contacts: census['contacts'],
    })
    expect(report.personalData?.excludedByChoice).toEqual({ 'form-submissions': 0, contacts: 0 })
    expect(existsSync(archiveFile)).toBe(true)
    expect(statSync(archiveFile).size).toBeGreaterThan(10_000)
  }, 900_000)

  it('exports with --exclude-personal-data: personal data stays behind, counts stated', async () => {
    const stdout = await runCli([
      'export',
      '--site-id',
      sourceSiteId,
      '--file',
      excludedArchiveFile,
      '--key',
      archiveKey,
      '--exclude-personal-data',
    ])
    const report = parseReport(stdout)
    expect(report.state).toBe('completed')
    expect(report.records).toBe(
      censusTotal - (census['form-submissions'] ?? 0) - (census['contacts'] ?? 0),
    )
    expect(report.personalData?.included).toBe(false)
    expect(report.personalData?.excludedByChoice).toEqual({
      'form-submissions': census['form-submissions'],
      contacts: census['contacts'],
    })
    // The archive itself proves the uncheck: decrypted, it carries
    // the form and its schema but no submission and no contact.
    const archive = JSON.parse(readFileSync(excludedArchiveFile, 'utf8'))
    const manifest = restorePortableArchive(archive, Buffer.from(archiveKey, 'hex'))
    const carried = new Set(manifest.records.map((record) => record.collection))
    expect(carried.has('form-definitions')).toBe(true)
    expect(carried.has('form-schemas')).toBe(true)
    expect(carried.has('form-submissions')).toBe(false)
    expect(carried.has('contacts')).toBe(false)
    expect(manifest.personalData?.excludedByChoice).toEqual({
      'form-submissions': census['form-submissions'],
      contacts: census['contacts'],
    })
  }, 900_000)

  it('preflight against the fresh target writes nothing', async () => {
    const stdout = await runCli([
      'preflight',
      '--target-site-id',
      targetSiteId,
      '--file',
      archiveFile,
      '--key',
      archiveKey,
    ])
    const report = parseReport(stdout)
    expect(report.state).toBe('preflight')
    expect(report.dryRun).toBe(true)
    expect(await countFor('content', targetSiteId)).toBe(0)
    expect(await countFor('page-layouts', targetSiteId)).toBe(0)
  }, 900_000)

  it('import --apply restores the portable site onto a fresh instance', async () => {
    // Fresh instance: its own database, migrated, one empty site.
    const adminUrl = new URL(process.env.DATABASE_URL ?? '')
    adminUrl.pathname = '/postgres'
    // A genuinely fresh instance per run: last run's restored site
    // would otherwise collide on the format's instance-wide unique
    // keys (member emails, slugs) exactly as a real second restore
    // into a lived-in instance would refuse.
    await run(
      'psql',
      [
        adminUrl.toString(),
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        'DROP DATABASE IF EXISTS site04ce05fresh_release_acceptance',
        '-c',
        'CREATE DATABASE site04ce05fresh_release_acceptance',
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    )
    await run('npx', ['tsx', 'src/scripts/run-migrations.ts'], {
      cwd: process.cwd(),
      env: freshEnv,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 600_000,
    })

    const makeSiteFile = path.join(scratchDir, 'make-site.ts')
    writeFileSync(
      makeSiteFile,
      [
        `import { getPayload } from 'payload'`,
        `import config from '../../src/payload.config'`,
        `const payload = await getPayload({ config })`,
        `const site = (await payload.create({`,
        `  collection: 'sites',`,
        `  data: {`,
        `    name: process.env.CE05_SITE_NAME,`,
        `    slug: process.env.CE05_SITE_SLUG,`,
        `    lifecycle: 'active',`,
        `    communityRegistrationPolicy: 'open',`,
        `    commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],`,
        `  },`,
        `  overrideAccess: true,`,
        `} as never)) as { id: string }`,
        `console.log('CE05SITE ' + JSON.stringify({ siteId: String(site.id) }))`,
        `process.exit(0)`,
        ``,
      ].join('\n'),
    )
    const made = await runScript(makeSiteFile, {
      ...freshEnv,
      CE05_SITE_NAME: `CE05 restored ${suffix}`,
      CE05_SITE_SLUG: `ce05-restored-${suffix}`,
    })
    const freshSiteId = JSON.parse(
      made
        .split('\n')
        .find((line) => line.startsWith('CE05SITE '))!
        .slice('CE05SITE '.length),
    ).siteId as string

    const stdout = await runCli(
      [
        'import',
        '--target-site-id',
        freshSiteId,
        '--file',
        archiveFile,
        '--key',
        archiveKey,
        '--apply',
      ],
      freshEnv,
      true,
    )
    const report = parseReport(stdout)
    expect(report.validationErrors ?? []).toEqual([])
    // CE05-02 FIXED: no failed rows at all — the kit media assets now
    // verify and restore alongside everything else.
    expect(report.failedRows ?? []).toEqual([])
    // The import report states exact per-collection restored counts.
    expect(report.collectionCounts?.['media-assets']?.created).toBe(census['media-assets'])
    expect(report.collectionCounts?.['form-definitions']?.created).toBe(census['form-definitions'])
    expect(report.collectionCounts?.['form-submissions']?.created).toBe(census['form-submissions'])
    expect(report.collectionCounts?.['contacts']?.created).toBe(census['contacts'])
    // And it repeats the archive's personal-data statement.
    expect(report.personalData?.included).toBe(true)
    expect(report.personalData?.excludedByChoice).toEqual({ 'form-submissions': 0, contacts: 0 })

    const verifyFile = path.join(scratchDir, 'verify-site.ts')
    writeFileSync(
      verifyFile,
      [
        `import { getPayload } from 'payload'`,
        `import config from '../../src/payload.config'`,
        `const payload = await getPayload({ config })`,
        `const siteId = process.env.CE05_SITE_ID as string`,
        `const count = async (collection: string) =>`,
        `  (await payload.count({ collection: collection as never, where: { site: { equals: siteId } } as never, overrideAccess: true } as never)).totalDocs`,
        `const forms = await payload.find({ collection: 'form-definitions', where: { site: { equals: siteId } } as never, limit: 10, overrideAccess: true } as never)`,
        `const formIds = (forms.docs as any[]).map((doc) => String(doc.id))`,
        `const schemas = formIds.length`,
        `  ? (await payload.count({ collection: 'form-schemas', where: { form: { in: formIds } } as never, overrideAccess: true } as never)).totalDocs`,
        `  : 0`,
        `const assets = await payload.find({ collection: 'media-assets', where: { site: { equals: siteId } } as never, limit: 50, overrideAccess: true } as never)`,
        `const contacts = await payload.find({ collection: 'contacts', where: { site: { equals: siteId } } as never, limit: 50, overrideAccess: true } as never)`,
        `const submissions = await payload.find({ collection: 'form-submissions', where: { site: { equals: siteId } } as never, limit: 50, overrideAccess: true } as never)`,
        `const about = await payload.find({ collection: 'content', where: { and: [{ site: { equals: siteId } }, { slug: { equals: 'about' } }] } as never, limit: 1, overrideAccess: true } as never)`,
        `console.log('CE05VERIFY ' + JSON.stringify({`,
        `  content: await count('content'),`,
        `  layouts: await count('page-layouts'),`,
        `  mediaAssets: await count('media-assets'),`,
        `  mediaChecksums: (assets.docs as any[]).filter((doc) => typeof doc.checksum === 'string' && doc.checksum.startsWith('sha256:')).length,`,
        `  forms: await count('form-definitions'),`,
        `  schemas,`,
        `  submissions: await count('form-submissions'),`,
        `  contacts: await count('contacts'),`,
        `  formActiveSchema: (() => { const raw = (forms.docs[0] as any)?.activeSchema; const id = raw && typeof raw === 'object' ? raw.id : raw; return id ? String(id) : null })(),`,
        `  contactEmail: (contacts.docs as any[]).map((doc) => doc.email).find((email) => typeof email === 'string') ?? null,`,
        `  submissionFormLinked: (submissions.docs as any[]).every((doc) => formIds.includes(String(doc.form && typeof doc.form === 'object' ? doc.form.id : doc.form))),`,
        `  aboutTitle: (about.docs[0] as { title?: string } | undefined)?.title ?? null,`,
        `}))`,
        `process.exit(0)`,
        ``,
      ].join('\n'),
    )
    const verified = await runScript(verifyFile, { ...freshEnv, CE05_SITE_ID: freshSiteId })
    restored = JSON.parse(
      verified
        .split('\n')
        .find((line) => line.startsWith('CE05VERIFY '))!
        .slice('CE05VERIFY '.length),
    )

    // Per-collection restore fidelity against the export census:
    // everything restores completely, media included (CE05-02).
    expect(restored!.content).toBe(census['content'])
    expect(restored!.layouts).toBe(census['page-layouts'])
    expect(restored!.mediaAssets).toBe(census['media-assets'])
    // Every restored asset carries the verified checksum.
    expect(restored!.mediaChecksums).toBe(census['media-assets'])
    // A known piece of the fixture's content crossed over intact.
    expect(restored!.aboutTitle).toBe('About Hartwell Home Repair')
  }, 900_000)

  it('CE05-01 FIXED: the restored site carries the lead form, its inquiry and its contact', async () => {
    expect(restored).not.toBeNull()
    // The form itself — the site's primary CTA — exists on the new
    // instance, with its published schema and the active-schema
    // pointer restored.
    expect(restored!.forms).toBe(census['form-definitions'])
    expect(restored!.schemas).toBe(census['form-schemas'])
    expect(restored!.formActiveSchema).not.toBeNull()
    // The personal data travelled by default: the inquiry's
    // submission (still linked to the restored form) and the lead
    // contact it created.
    expect(restored!.submissions).toBe(census['form-submissions'])
    expect(restored!.submissionFormLinked).toBe(true)
    expect(restored!.contacts).toBe(census['contacts'])
    expect(restored!.contactEmail).toBe(visitorEmail)
  }, 120_000)
})
