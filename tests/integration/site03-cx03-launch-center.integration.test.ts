/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-03 CX-03 — launch control center, seeded-blocker acceptance.
 *
 * The CX-00 §5 fixture against the real store: a site is seeded with
 * (a) a broken rendered page persisted by the DISC-05 lifecycle (the
 * audit engine's own persistence path), (b) a published page still
 * carrying pristine starter example content, (c) a published page
 * embedding a form whose definition has no intake action configured,
 * and (d) a draft layout that must never be publicly readable.
 *
 * The launch center must flag (a)–(c) with severity, affected route
 * and a repair link; refuse a "ready" state while any blocker is
 * unacknowledged; refuse to let a blocker be acknowledged away; and
 * assert (d) is not publicly reachable (the preflight's tripwire
 * stays silent and a direct anonymous read returns nothing). Fixing
 * the form and editing the content, then re-running the preflight,
 * resolves exactly those findings — blockers clear by repair, never
 * by acknowledgement.
 *
 * Dedicated database (cx03_release_acceptance) so parallel lanes do
 * not contend on the shared acceptance DB.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

process.env.DATABASE_URL =
  process.env.DATABASE_URL?.replace(/\/[^/]+$/, '/cx03_release_acceptance') ??
  'postgres://renegade:renegade-local-dev@127.0.0.1:5432/cx03_release_acceptance'
process.env.DATABASE_URI = process.env.DATABASE_URL

const { default: config } = await import('../../src/payload.config')
const { getPayload } = await import('payload')
const { migrations } = await import('../../src/migrations')
const { runLaunchPreflight, buildLaunchReport, acknowledgeLaunchFinding } = await import(
  '../../src/modules/site-health/service'
)
const { persistRenderedAuditLifecycle } = await import(
  '../../src/modules/public/discovery-lifecycle'
)
const { exampleContentChecksum } = await import('../../src/modules/starters/provenance')

let payload: Payload
let siteId: string
let formId: string
let contentId: string
const suffix = randomUUID().slice(0, 8)

beforeAll(async () => {
  payload = await getPayload({ config })
  const db = payload.db as Payload['db'] & {
    migrate: (args: { migrations: typeof migrations }) => Promise<void>
  }
  await db.migrate({ migrations })

  const site = (await payload.create({
    collection: 'sites',
    data: { name: `CX-03 Launch Site ${suffix}`, slug: `cx03-${suffix}`, status: 'active' },
    overrideAccess: true,
  } as never)) as any
  siteId = String(site.id)

  // (c) The form: valid published schema, but NO intake action.
  const form = (await payload.create({
    collection: 'form-definitions',
    data: {
      site: siteId,
      name: `CX-03 Contact ${suffix}`,
      title: 'Talk to us',
      template: 'contact',
      publicPath: `/forms/cx03-${suffix}`,
      visibility: 'public',
      settings: {},
      actions: [],
    },
    overrideAccess: true,
  } as never)) as any
  formId = String(form.id)
  const schema = (await payload.create({
    collection: 'form-schemas',
    data: {
      site: siteId,
      form: formId,
      version: 1,
      state: 'published',
      locale: 'en',
      consentText: 'I agree to be contacted about my enquiry.',
      consentRevision: '2026.1',
      schema: {
        version: 1,
        locale: 'en',
        consentText: 'I agree to be contacted about my enquiry.',
        consentRevision: '2026.1',
        fields: [
          { key: 'name', type: 'text', label: 'Your name', required: true },
          { key: 'email', type: 'email', label: 'Email', required: true },
          { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
        ],
      },
    },
    overrideAccess: true,
  } as never)) as any
  await payload.update({
    collection: 'form-definitions',
    id: formId,
    data: { activeSchema: String(schema.id) },
    overrideAccess: true,
  } as never)

  // The published homepage embedding the form.
  await payload.create({
    collection: 'page-layouts',
    data: {
      site: siteId,
      name: 'Home',
      path: '/',
      themeId: 'neutral-starter',
      layoutVersion: 1,
      status: 'published',
      visibility: 'public',
      surface: 'page',
      slot: 'main',
      blocks: [
        {
          id: `cx03-hero-${suffix}`,
          component: 'publisher.rich-content',
          componentVersion: 1,
          props: { title: 'Welcome', body: 'Real words from the owner.' },
        },
        {
          id: `cx03-form-${suffix}`,
          component: 'publisher.form',
          componentVersion: 1,
          props: { form: { id: formId, siteId, label: 'Contact form' } },
        },
      ],
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [{ revision: 1 }],
    },
    overrideAccess: true,
  } as never)

  // (d) A draft layout that must never be publicly readable.
  await payload.create({
    collection: 'page-layouts',
    data: {
      site: siteId,
      name: 'Unannounced',
      path: `/unannounced-${suffix}`,
      themeId: 'neutral-starter',
      layoutVersion: 1,
      status: 'draft',
      visibility: 'public',
      surface: 'page',
      slot: 'main',
      blocks: [
        {
          id: `cx03-draft-${suffix}`,
          component: 'publisher.rich-content',
          componentVersion: 1,
          props: { title: 'Secret', body: 'Not yet.' },
        },
      ],
      unknownBlocks: [],
      revision: 1,
      revisionHistory: [{ revision: 1 }],
    },
    overrideAccess: true,
  } as never)

  // (b) Published content still pristine from its starter install.
  // The hierarchy guard requires a body before publishing; the
  // checksum is taken from the stored document afterwards, exactly
  // the shape an install records (provenance compares stored state).
  const starterBody = {
    root: {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'text', text: 'Starter example body.', version: 1 }],
          version: 1,
        },
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      version: 1,
    },
  }
  const content = (await payload.create({
    collection: 'content',
    data: {
      site: siteId,
      contentType: 'page',
      title: `Example story ${suffix}`,
      slug: `example-story-${suffix}`,
      summary: 'Starter example summary.',
      body: starterBody,
      status: 'published',
      publishedAt: new Date().toISOString(),
      importSourceSystem: 'starter:cx03-fixture',
    },
    overrideAccess: true,
  } as never)) as any
  contentId = String(content.id)
  const stored = (await payload.findByID({
    collection: 'content',
    id: contentId,
    overrideAccess: true,
  } as never)) as any
  await payload.update({
    collection: 'content',
    id: contentId,
    data: {
      importSourceChecksum: exampleContentChecksum({
        title: stored.title,
        summary: stored.summary,
        status: stored.status,
        body: stored.body,
      }),
    },
    overrideAccess: true,
  } as never)

  // (a) A broken rendered page, persisted through the DISC-05
  // lifecycle — the audit engine's own write path.
  const brokenUrl = `http://localhost/missing-${suffix}`
  await persistRenderedAuditLifecycle(
    payload,
    siteId,
    [
      {
        ruleId: 'DISC-05-HTTP-ERROR',
        ruleVersion: '1.0.0',
        severity: 'publication_blocking',
        evidence: 'Rendered request returned HTTP 404.',
        url: brokenUrl,
        repairTarget: 'public-redirects',
      },
    ],
    {
      state: 'complete',
      eligible: 1,
      examined: 1,
      examinedUrls: [brokenUrl],
      complete: true,
      inboundLinksComplete: true,
    },
  )
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('SITE-03 CX-03 — seeded launch blockers', () => {
  it('flags the seeded blockers with route + repair link and refuses a ready state', async () => {
    const summary = await runLaunchPreflight(payload, { siteId })
    // The preflight's own rules: pristine content + form intake.
    // (The DISC-05 blocker was already persisted by the audit engine.)
    expect(summary.findings).toBe(2)

    const report = await buildLaunchReport(payload, { siteId })
    expect(report.state).toBe('blocked')
    expect(report.counts.blocking).toBe(3)

    const bySource = (source: string) => report.findings.filter((f) => f.source === source)
    const preflight = bySource('launch-preflight')
    expect(preflight).toHaveLength(2)
    expect(preflight.every((f) => f.severity === 'publication_blocking')).toBe(true)
    expect(preflight.every((f) => Boolean(f.repairUrl))).toBe(true)
    expect(preflight.map((f) => f.route).sort()).toEqual([`content:${contentId}`, `form:${formId}`])

    const audit = bySource('rendered-audit')
    expect(audit).toHaveLength(1)
    expect(audit[0].route).toContain(`missing-${suffix}`)
    expect(audit[0].repairUrl).toBe('public-redirects')

    // (d) The draft is not publicly reachable — asserted twice: the
    // preflight produced no staging-exposure finding, and a direct
    // anonymous read through the collection's access control is empty.
    expect(report.findings.some((f) => f.message.includes('anonymous visitors'))).toBe(false)
    const anonymous = await payload.find({
      collection: 'page-layouts',
      where: {
        and: [{ site: { equals: siteId } }, { status: { equals: 'draft' } }],
      },
      limit: 10,
      overrideAccess: false,
    } as never)
    expect(anonymous.docs).toHaveLength(0)

    // Post-launch mode on the same surface: the site has a published
    // page, and the audit recency is visible.
    expect(report.mode).toBe('live')
    expect(report.postLaunch.lastRenderedAuditAt).not.toBeNull()
    expect(report.pages.pendingChanges.some((c) => c.kind === 'never-published')).toBe(true)
  })

  it('refuses to acknowledge a blocker away; advisories acknowledge with a reason', async () => {
    const issues = await payload.find({
      collection: 'quality-issues',
      where: {
        and: [{ site: { equals: siteId } }, { severity: { equals: 'publication_blocking' } }],
      },
      limit: 10,
      overrideAccess: true,
    } as never)
    expect(issues.docs.length).toBeGreaterThanOrEqual(3)
    const blocker = issues.docs[0] as any
    await expect(
      acknowledgeLaunchFinding(payload, {
        issueId: String(blocker.id),
        actorId: String(blocker.id),
        actorRole: 'owner',
        mode: 'ignore',
        reason: 'Trying to skip the blocker.',
      }),
    ).rejects.toThrow()
    const after = (await payload.findByID({
      collection: 'quality-issues',
      id: String(blocker.id),
      overrideAccess: true,
    } as never)) as any
    expect(after.status).toBe('open')

    const advisory = (await payload.create({
      collection: 'quality-issues',
      data: {
        site: siteId,
        dedupeKey: `cx03-advisory-${suffix}`,
        targetType: 'document',
        targetId: 'doc-x',
        severity: 'warning',
        status: 'open',
        workflowState: 'new',
        category: 'editorial',
        message: 'Public metadata is missing a title or description.',
        remediation: { text: 'Add a concise public title and description.' },
        firstSeenAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      },
      overrideAccess: true,
    } as never)) as any
    await acknowledgeLaunchFinding(payload, {
      issueId: String(advisory.id),
      actorId: String(advisory.id),
      actorRole: 'owner',
      mode: 'ignore',
      reason: 'The theme supplies the description for this series.',
    })
    const report = await buildLaunchReport(payload, { siteId })
    expect(report.acknowledged.some((f) => f.id === String(advisory.id))).toBe(true)
    expect(report.acknowledged.find((f) => f.id === String(advisory.id))?.ignoredReason).toContain(
      'theme supplies',
    )
  })

  it('clears the preflight blockers by repair on re-run — never by acknowledgement', async () => {
    await payload.update({
      collection: 'form-definitions',
      id: formId,
      data: { actions: [{ type: 'create-task', title: 'Follow up the new lead' }] },
      overrideAccess: true,
    } as never)
    await payload.update({
      collection: 'content',
      id: contentId,
      data: { title: `Our real story ${suffix}` },
      overrideAccess: true,
    } as never)

    const rerun = await runLaunchPreflight(payload, { siteId })
    expect(rerun.findings).toBe(0)
    expect(rerun.resolved).toBe(2)

    const report = await buildLaunchReport(payload, { siteId })
    // Only the audit engine's blocker remains — the launch gate still
    // honors it, because it belongs to the site, not to one engine.
    expect(report.counts.blocking).toBe(1)
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0].source).toBe('rendered-audit')
    expect(report.state).toBe('blocked')
  })
})
