/**
 * SITE-03 CX-03 — launch control center service.
 *
 * The join, not a new engine. `runLaunchPreflight` evaluates the small
 * set of launch rules no existing engine owns (still-pristine starter
 * content, form intake configuration, form liveness on published
 * pages, the staging-exposure tripwire, a missing homepage) and
 * persists them through the quality findings store, so acknowledgement
 * (ignore-with-reason / owner waiver) reuses the quality service and
 * its contract — publication_blocking findings cannot be waived or
 * ignored there either.
 *
 * `buildLaunchReport` reads current state from every engine and
 * derives the launch verdict. It never writes. Derived configuration
 * checks come from `resolveSiteSettings` at read time; the domain leg
 * runs the operations HTTPS diagnosis for the self-host case only and
 * reports handoff states, never a verification the install cannot
 * honestly make (see DESIGN.md).
 */
import type { Payload } from 'payload'

import { loadPublicForm, validateIntakeActions } from '../audience/form-runtime'
import { resolveSiteSettings } from '../core/site-settings'
import {
  createNodeDnsProbe,
  createNodeTlsProbe,
  diagnoseHttps,
  type HttpsDiagnosis,
} from '../operations/https-diagnosis'
import { layoutBlocksDeep } from '../presentation/composition'
import { readPublishedPresentation } from '../presentation/snapshots'
import type { QualityFinding } from '../quality/contracts'
import { ignoreQualityIssue, persistQualityFindings, waiveQualityIssue } from '../quality/service'
import { getAllIndexableDiscoveryDocuments } from '../public/discovery'
import { contentMatchesInstallChecksum, isStarterProvenance } from '../starters/provenance'
import { blocksMatch, starterBaselineBlocks } from '../starters/service'
import {
  computeLaunchState,
  isAcknowledged,
  isBlockingFinding,
  sourceForTargetType,
  type DerivedCheck,
  type DomainHealth,
  type FormHealth,
  type LaunchFindingView,
  type LaunchReport,
  type PendingChange,
} from './contracts'

type Doc = Record<string, unknown>

const idOf = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'object' && value !== null && 'id' in value) {
    const id = (value as { id: unknown }).id
    return typeof id === 'string' || typeof id === 'number' ? String(id) : ''
  }
  return ''
}
const docsOf = (value: unknown): Doc[] => {
  if (
    typeof value === 'object' &&
    value !== null &&
    'docs' in value &&
    Array.isArray((value as { docs: unknown }).docs)
  )
    return (value as { docs: Doc[] }).docs
  return []
}
const hasCollection = (payload: Payload, slug: string) =>
  Boolean((payload as unknown as { collections?: Record<string, unknown> }).collections?.[slug])

async function findAll(
  payload: Payload,
  collection: string,
  where: Record<string, unknown>,
  limit = 500,
): Promise<Doc[]> {
  if (!hasCollection(payload, collection)) return []
  return docsOf(
    await payload.find({
      collection: collection as never,
      where,
      depth: 0,
      limit,
      overrideAccess: true,
    } as never),
  )
}

const GLOBAL_SLOTS = ['header', 'footer', 'announcement', 'cta']

/** The blocks a layout actually publishes (its frozen snapshot, never draft state). */
function publishedBlocksOf(layout: Doc): Record<string, unknown>[] {
  const presentation = readPublishedPresentation(layout.publishedPresentation)
  if (!presentation) return []
  const slot = GLOBAL_SLOTS.includes(String(layout.slot)) ? String(layout.slot) : 'main'
  const blocks =
    presentation.document.slots[slot as keyof typeof presentation.document.slots] ??
    presentation.document.slots.main ??
    []
  return blocks as unknown as Record<string, unknown>[]
}

const FORM_COMPONENTS = new Set(['publisher.form', 'publisher.contact-form-placeholder'])

/** Form ids referenced by a published layout's blocks, containers included. */
function formReferencesOf(layout: Doc): string[] {
  const blocks = publishedBlocksOf(layout)
  const ids = new Set<string>()
  for (const block of layoutBlocksDeep(blocks as never)) {
    if (!FORM_COMPONENTS.has(String((block as Doc).component))) continue
    const props = (block as Doc).props as Doc | undefined
    const reference = props?.form
    const id = idOf(reference)
    if (id) ids.add(id)
  }
  return [...ids]
}

/** Why a public form cannot load, in the owner's words (mirrors loadPublicForm's checks). */
async function formLiveProblem(payload: Payload, form: Doc): Promise<string | null> {
  const loaded = await loadPublicForm(payload, idOf(form.id), idOf(form.site)).catch(() => null)
  if (loaded) return null
  if (!idOf(form.activeSchema)) return 'no form schema is selected as the active version'
  if (['manual-burn', 'tombstone', 'archive'].includes(String(form.retentionMode)))
    return `its retention mode (${String(form.retentionMode)}) prevents public use`
  if (
    form.retentionMode === 'expire-at' &&
    (!form.retentionExpiresAt || Date.parse(String(form.retentionExpiresAt)) <= Date.now())
  )
    return 'its retention expiry has passed'
  const schema = hasCollection(payload, 'form-schemas')
    ? (((await payload
        .findByID({
          collection: 'form-schemas' as never,
          id: idOf(form.activeSchema),
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)) as unknown as Doc | null) ?? null)
    : null
  if (schema && idOf(schema.form) !== idOf(form.id))
    return 'the active schema belongs to a different form'
  if (schema && schema.state !== 'published') return 'its active schema is not published yet'
  return 'it failed public validation (check the schema fields and consent text)'
}

export type LaunchPreflightSummary = {
  scanId: string
  created: number
  updated: number
  reopened: number
  resolved: number
  findings: number
}

/**
 * Evaluate the launch-owned rules for one site and persist them through
 * the quality store under a `launch_preflight` scan. Re-running is the
 * refresh: findings that no longer reproduce resolve automatically,
 * through the store's own sweep — never by hand.
 */
export async function runLaunchPreflight(
  payload: Payload,
  input: { siteId: string; now?: Date },
): Promise<LaunchPreflightSummary> {
  const now = input.now ?? new Date()
  const findings: QualityFinding[] = []

  const layouts = await findAll(payload, 'page-layouts', { site: { equals: input.siteId } })
  const publishedLayouts = layouts.filter((layout) => layout.status === 'published')

  // -- Still-pristine starter content --------------------------------
  const publishedContent = await findAll(payload, 'content', {
    and: [{ site: { equals: input.siteId } }, { status: { in: ['published', 'updated'] } }],
  })
  for (const doc of publishedContent) {
    if (!isStarterProvenance(doc.importSourceSystem)) continue
    if (contentMatchesInstallChecksum(doc) !== true) continue
    findings.push({
      rule: 'launch-placeholder-content',
      severity: 'publication_blocking',
      message: `The published page "${String(doc.title ?? doc.canonicalPath ?? 'Untitled')}" still shows the starter example content exactly as it was installed.`,
      remediation:
        'Replace the example content with your own, or unpublish the page until it is ready.',
      location: `content:${idOf(doc.id)}`,
      repairUrl: `/admin/collections/content/${idOf(doc.id)}`,
    })
  }
  for (const layout of publishedLayouts) {
    const baseline = starterBaselineBlocks(layout as { revisionHistory?: unknown })
    if (!baseline) continue
    const published = publishedBlocksOf(layout)
    if (!published.length || !blocksMatch(published, baseline)) continue
    findings.push({
      rule: 'launch-placeholder-content',
      severity: 'publication_blocking',
      message: `The published page "${String(layout.name ?? layout.path)}" still shows the starter example layout exactly as it was installed.`,
      remediation: 'Make the page your own in the builder, or unpublish it until it is ready.',
      location: `layout:${idOf(layout.id)}`,
      repairUrl: `/builder/${idOf(layout.id)}`,
    })
  }

  // -- Forms: intake configuration and liveness ----------------------
  const referencedBy = new Map<string, string[]>()
  for (const layout of publishedLayouts)
    for (const formId of formReferencesOf(layout)) {
      const list = referencedBy.get(formId) ?? []
      list.push(String(layout.path))
      referencedBy.set(formId, list)
    }
  const forms = await findAll(payload, 'form-definitions', {
    and: [{ site: { equals: input.siteId } }, { visibility: { equals: 'public' } }],
  })
  for (const form of forms) {
    const formId = idOf(form.id)
    const actions = Array.isArray(form.actions) ? form.actions : []
    const intakeProblem =
      validateIntakeActions(form.actions ?? []) !== true
        ? String(validateIntakeActions(form.actions ?? []))
        : actions.length === 0
          ? 'no intake action is configured'
          : null
    if (intakeProblem) {
      findings.push({
        rule: 'launch-form-intake-missing',
        severity: 'publication_blocking',
        message: `The form "${String(form.name ?? formId)}" can accept submissions, but ${intakeProblem} — submissions would arrive with nowhere for you to see them.`,
        remediation:
          'Add an intake action (create a contact and/or an intake task) to the form so every submission lands somewhere you can act on.',
        location: `form:${formId}`,
        repairUrl: `/admin/collections/form-definitions/${formId}`,
      })
      continue
    }
    const problem = await formLiveProblem(payload, form)
    if (problem) {
      findings.push({
        rule: 'launch-form-not-live',
        severity: 'publication_blocking',
        message: `The form "${String(form.name ?? formId)}" is not live: ${problem}. Pages that include it show visitors an unavailable form.`,
        remediation: 'Fix the form configuration, then re-run the launch checks.',
        location: `form:${formId}`,
        repairUrl: `/admin/collections/form-definitions/${formId}`,
      })
    }
  }

  // -- Staging-exposure tripwire --------------------------------------
  // Drafts must be invisible to anonymous reads. This asks the
  // collection's own access control (no override, no user) — if a
  // draft ever comes back, the launch blocks.
  const draftIds = layouts
    .filter((layout) => layout.status !== 'published')
    .map((layout) => idOf(layout.id))
    .filter(Boolean)
  if (draftIds.length && hasCollection(payload, 'page-layouts')) {
    const exposed = docsOf(
      await payload.find({
        collection: 'page-layouts' as never,
        where: {
          and: [{ site: { equals: input.siteId } }, { id: { in: draftIds } }],
        },
        depth: 0,
        limit: 500,
        overrideAccess: false,
      } as never),
    )
    for (const layout of exposed)
      findings.push({
        rule: 'launch-staging-exposure',
        severity: 'publication_blocking',
        message: `The unpublished page "${String(layout.name ?? layout.path)}" can be read by anonymous visitors. Drafts must never be public.`,
        remediation:
          'This is an access-control failure, not a content problem: keep the page unpublished and report it before launching.',
        location: `layout:${idOf(layout.id)}`,
        repairUrl: `/admin/collections/page-layouts/${idOf(layout.id)}`,
      })
  }

  // -- Homepage --------------------------------------------------------
  const publishedPages = publishedLayouts.filter(
    (layout) => layout.surface === 'page' || !layout.surface,
  )
  if (publishedPages.length > 0 && !publishedPages.some((layout) => layout.path === '/'))
    findings.push({
      rule: 'launch-homepage-missing',
      severity: 'warning',
      message:
        'Pages are published, but none of them is the homepage (/). Visitors arriving at the domain root will not reach them.',
      remediation: 'Publish a page at the path / or set the homepage in site settings.',
      location: 'site:home',
      repairUrl: '/admin/collections/page-layouts',
    })

  const scan = (await payload.create({
    collection: 'quality-scans' as never,
    data: {
      site: input.siteId,
      targetType: 'site',
      targetId: input.siteId,
      status: 'completed',
      startedAt: now.toISOString(),
      completedAt: now.toISOString(),
      summary: { type: 'launch_preflight', findings: findings.length },
    },
    overrideAccess: true,
  } as never)) as unknown as Doc
  const summary = await persistQualityFindings(payload, { scan, findings, now })
  return { scanId: String(scan.id), ...summary }
}

export type HttpsProbe = (origin: string) => Promise<HttpsDiagnosis>

const realHttpsProbe: HttpsProbe = (origin) =>
  diagnoseHttps(
    {
      publicOrigin: origin,
      // The install does not hold the operator's expected public
      // addresses, so DNS correctness cannot be verified from here —
      // the diagnosis says exactly that instead of guessing.
      expectedAddresses: [],
      proxy: { proxyMode: 'direct', trustedProxyHops: 0 },
    },
    { dnsProbe: createNodeDnsProbe(), tlsProbe: createNodeTlsProbe() },
  )

async function domainHealth(
  origin: string,
  source: string,
  probe: HttpsProbe,
): Promise<DomainHealth> {
  const repairUrl = '/admin/globals/site-settings'
  const isHttps = origin.startsWith('https://')
  const isLocal = /localhost|127\.0\.0\.1|\[::1\]/i.test(origin)
  if (!isHttps || isLocal || source === 'default')
    return {
      origin,
      source,
      state: 'not-configured',
      findings: [],
      note: 'No public HTTPS origin is configured for this site yet. Until one is, this section cannot check the domain — set the canonical origin in site settings once the site has its real address.',
      repairUrl,
    }
  const diagnosis = await probe(origin).catch(() => null)
  if (!diagnosis)
    return {
      origin,
      source,
      state: 'unknown',
      findings: [],
      note: 'The domain check could not run from this install. If DNS and hosting are managed elsewhere, confirm the records there — this install cannot verify them for you.',
      repairUrl,
    }
  const findings = diagnosis.findings.map((finding) => ({
    code: finding.code,
    explanation: finding.explanation,
    nextAction: finding.nextAction,
  }))
  const unverifiable = findings.some((finding) => finding.code === 'DNS_EXPECTED_ADDRESS_UNKNOWN')
  return {
    origin,
    source,
    state: findings.length === 0 ? 'observed-ok' : unverifiable ? 'handoff' : 'attention',
    findings,
    note: unverifiable
      ? 'Renegade can see the DNS answers from here, but only you or your host can confirm the address this domain should point to. Treat this as a handoff checklist, not a verification.'
      : findings.length === 0
        ? 'DNS, certificate and proxy checks passed from this install at check time. That proves what was observed here — keep an eye on it after launch.'
        : 'These findings come from checking the public domain from this install. If DNS or hosting is managed elsewhere, hand the next actions to whoever manages it.',
    repairUrl,
  }
}

function normalizeIssue(issue: Doc): LaunchFindingView {
  const remediation =
    typeof issue.remediation === 'object' && issue.remediation !== null
      ? (issue.remediation as Doc)
      : null
  const severity = ['informational', 'warning', 'publication_blocking'].includes(
    String(issue.severity),
  )
    ? (String(issue.severity) as LaunchFindingView['severity'])
    : 'warning'
  const status = ['open', 'resolved', 'ignored', 'waived', 'uncertain'].includes(
    String(issue.status),
  )
    ? (String(issue.status) as LaunchFindingView['status'])
    : 'open'
  return {
    id: String(issue.id),
    source: sourceForTargetType(String(issue.targetType ?? '')),
    severity,
    status,
    message: String(issue.message ?? ''),
    ...(typeof remediation?.text === 'string' ? { remediation: remediation.text } : {}),
    route:
      String(issue.targetType) === 'rendered_audit'
        ? String(issue.targetId ?? '')
        : typeof remediation?.location === 'string'
          ? remediation.location
          : undefined,
    ...(typeof issue.repairUrl === 'string' && issue.repairUrl
      ? { repairUrl: issue.repairUrl }
      : {}),
    ...(typeof issue.firstSeenAt === 'string' ? { firstSeenAt: issue.firstSeenAt } : {}),
    ...(typeof issue.lastSeenAt === 'string' ? { lastSeenAt: issue.lastSeenAt } : {}),
    ...(typeof issue.ignoredReason === 'string' && issue.ignoredReason
      ? { ignoredReason: issue.ignoredReason }
      : {}),
    uncertain: status === 'uncertain',
  }
}

/** The full launch report for one site. Reads only; never writes. */
export async function buildLaunchReport(
  payload: Payload,
  input: { siteId: string; now?: Date; httpsProbe?: HttpsProbe },
): Promise<LaunchReport> {
  const now = input.now ?? new Date()
  const site = hasCollection(payload, 'sites')
    ? (((await payload
        .findByID({
          collection: 'sites' as never,
          id: input.siteId,
          depth: 0,
          overrideAccess: true,
        } as never)
        .catch(() => null)) as unknown as Doc | null) ?? null)
    : null

  const settings = await resolveSiteSettings(payload)
  const origin = settings.canonicalOriginsBySite[input.siteId] || settings.canonicalOrigin
  const originSource = settings.canonicalOriginsBySite[input.siteId]
    ? 'configured'
    : settings.canonicalOriginSource

  const layouts = await findAll(payload, 'page-layouts', { site: { equals: input.siteId } })
  const publishedLayouts = layouts.filter((layout) => layout.status === 'published')
  const publishedPages = publishedLayouts.filter(
    (layout) => layout.surface === 'page' || !layout.surface,
  )
  const pendingChanges: PendingChange[] = []
  for (const layout of layouts) {
    const surface = String(layout.surface ?? 'page')
    if (surface !== 'page' && surface !== 'global') continue
    const revision = Number(layout.revision ?? 1)
    const publishedRevision =
      typeof layout.publishedRevision === 'number' ? layout.publishedRevision : null
    if (layout.status !== 'published' && publishedRevision === null)
      pendingChanges.push({
        layoutId: idOf(layout.id),
        name: typeof layout.name === 'string' ? layout.name : undefined,
        path: String(layout.path),
        surface,
        kind: 'never-published',
        revision,
        publishedRevision,
        builderUrl: `/builder/${idOf(layout.id)}`,
      })
    else if (publishedRevision !== null && revision > publishedRevision)
      pendingChanges.push({
        layoutId: idOf(layout.id),
        name: typeof layout.name === 'string' ? layout.name : undefined,
        path: String(layout.path),
        surface,
        kind: 'unpublished-edits',
        revision,
        publishedRevision,
        builderUrl: `/builder/${idOf(layout.id)}`,
      })
  }

  const issues = await findAll(payload, 'quality-issues', { site: { equals: input.siteId } }, 1000)
  const views = issues.map(normalizeIssue)
  const active = views.filter((view) => view.status !== 'resolved')
  const findings = active
    .filter((view) => !isAcknowledged(view))
    .sort((a, b) => {
      const rank = (view: LaunchFindingView) =>
        isBlockingFinding(view) ? 0 : view.severity === 'warning' ? 1 : 2
      return rank(a) - rank(b)
    })
  const acknowledged = active.filter(isAcknowledged)
  const resolvedCount = views.length - active.length

  const checks: DerivedCheck[] = [
    {
      id: 'public-origin',
      label: 'Public address',
      state:
        originSource === 'default' || /localhost|127\.0\.0\.1/i.test(origin) ? 'attention' : 'pass',
      detail:
        originSource === 'default' || /localhost|127\.0\.0\.1/i.test(origin)
          ? `The site's public address is still the local default (${origin}). Set the real canonical address before launch.`
          : `Public address is ${origin} (from ${originSource === 'configured' ? 'site settings' : originSource}).`,
      repairUrl: '/admin/globals/site-settings',
    },
    {
      id: 'launch-switch',
      label: 'Launch switch',
      state: settings.launchState === 'live' ? 'pass' : 'attention',
      detail:
        settings.launchState === 'live'
          ? 'The site is marked live.'
          : `The site is marked "${settings.launchState}". Until it is live, search engines are told to stay away and the sitemap stays empty.`,
      repairUrl: '/admin/globals/site-settings',
    },
    {
      id: 'indexing',
      label: 'Search indexing',
      state: settings.indexingMode === 'noindex' ? 'attention' : 'pass',
      detail:
        settings.indexingMode === 'noindex'
          ? 'Indexing is switched off (noindex). The site will not appear in search results.'
          : 'Indexing is on.',
      repairUrl: '/admin/globals/site-settings',
    },
    {
      // SITE-02 PX-15 (CX-02 fold, shared with PX-13): the launch
      // checklist leg for the site icon / social image. Settings carry
      // all three assets (logo, favicon, default social image); the
      // resolver now surfaces the favicon alongside the other two
      // (PX-15). Pass when any is set — this check judges presence,
      // not rendering; the frontend shell emitting the icon is
      // starter work (PX-13).
      id: 'site-icon-social',
      label: 'Site icon and social image',
      state:
        settings.logoUrl || settings.defaultSocialImageUrl || settings.faviconUrl
          ? 'pass'
          : 'attention',
      detail:
        settings.logoUrl || settings.defaultSocialImageUrl || settings.faviconUrl
          ? `Site identity assets are set (${[
              settings.logoUrl ? 'logo' : null,
              settings.faviconUrl ? 'favicon' : null,
              settings.defaultSocialImageUrl ? 'default social image' : null,
            ]
              .filter(Boolean)
              .join(', ')}).`
          : 'No site logo, favicon, or default social image is set. The site will launch without an icon and shares will have no image to show.',
      repairUrl: '/admin/globals/site-settings',
    },
  ]

  // Sitemap size. getAllIndexableDiscoveryDocuments already honors the
  // launch switch and indexing mode (it returns [] until the site is
  // live and indexable), so interpret the count through those settings
  // instead of treating an intentionally-empty sitemap as a defect.
  let sitemapUrls: number | null = null
  try {
    sitemapUrls = (await getAllIndexableDiscoveryDocuments(payload, input.siteId)).length
  } catch {
    sitemapUrls = null
  }
  checks.push({
    id: 'sitemap',
    label: 'Sitemap',
    state:
      sitemapUrls === null
        ? 'unknown'
        : sitemapUrls === 0 && settings.launchState === 'live' && publishedPages.length > 0
          ? 'attention'
          : 'pass',
    detail:
      sitemapUrls === null
        ? 'The sitemap could not be read from here.'
        : sitemapUrls === 0
          ? settings.launchState !== 'live'
            ? 'The sitemap is empty until the site is marked live — expected before launch.'
            : 'The sitemap is empty even though pages are published. Check indexing and page visibility.'
          : `The sitemap lists ${sitemapUrls} public URL${sitemapUrls === 1 ? '' : 's'}.`,
    repairUrl: '/admin/indexing',
  })

  const gate = computeLaunchState({ findings: active, checks })

  // Forms health (live read; the persisted findings above are the
  // preflight's snapshot of the same facts).
  const referencedBy = new Map<string, string[]>()
  for (const layout of publishedLayouts)
    for (const formId of formReferencesOf(layout)) {
      const list = referencedBy.get(formId) ?? []
      list.push(String(layout.path))
      referencedBy.set(formId, list)
    }
  const formDocs = await findAll(payload, 'form-definitions', {
    and: [{ site: { equals: input.siteId } }, { visibility: { equals: 'public' } }],
  })
  const forms: FormHealth[] = []
  for (const form of formDocs) {
    const formId = idOf(form.id)
    const actions = Array.isArray(form.actions) ? form.actions : []
    const intakeConfigured =
      validateIntakeActions(form.actions ?? []) === true && actions.length > 0
    const problem = intakeConfigured ? await formLiveProblem(payload, form) : null
    forms.push({
      id: formId,
      name: String(form.name ?? formId),
      publicPath: typeof form.publicPath === 'string' ? form.publicPath : undefined,
      referencedBy: referencedBy.get(formId) ?? [],
      intakeConfigured,
      live: intakeConfigured && problem === null,
      ...(problem ? { liveProblem: problem } : {}),
      repairUrl: `/admin/collections/form-definitions/${formId}`,
    })
  }

  // Preflight / audit recency.
  const scans = await findAll(payload, 'quality-scans', { site: { equals: input.siteId } }, 200)
  const scanTime = (scan: Doc) =>
    typeof scan.completedAt === 'string'
      ? scan.completedAt
      : typeof scan.createdAt === 'string'
        ? scan.createdAt
        : ''
  const preflightScans = scans
    .filter(
      (scan) =>
        typeof scan.summary === 'object' &&
        scan.summary !== null &&
        (scan.summary as Doc).type === 'launch_preflight',
    )
    .sort((a, b) => scanTime(b).localeCompare(scanTime(a)))
  const auditScans = scans
    .filter(
      (scan) =>
        typeof scan.summary === 'object' &&
        scan.summary !== null &&
        (scan.summary as Doc).type === 'rendered_audit',
    )
    .sort((a, b) => scanTime(b).localeCompare(scanTime(a)))

  // Post-launch health inputs (CX-06 fold-in): held submissions and
  // failed indexing events. Missing collections read as null (unknown),
  // never as zero.
  let heldSubmissions: number | null = null
  if (hasCollection(payload, 'form-submissions')) {
    const held = (await payload.find({
      collection: 'form-submissions' as never,
      where: {
        and: [{ site: { equals: input.siteId } }, { status: { equals: 'held' } }],
      },
      depth: 0,
      limit: 0,
      overrideAccess: true,
    } as never)) as unknown as { totalDocs?: number }
    heldSubmissions = typeof held.totalDocs === 'number' ? held.totalDocs : null
  }
  let failedIndexingEvents: number | null = null
  if (hasCollection(payload, 'execution-events')) {
    const events = await findAll(payload, 'execution-events', {
      and: [
        { eventType: { equals: 'discovery.indexing.changed' } },
        { site: { equals: input.siteId } },
      ],
    })
    failedIndexingEvents = events.filter((event) => {
      const eventPayload = event.payload as Doc | undefined
      return String(eventPayload?.indexingState ?? '') === 'failed'
    }).length
  }

  return {
    site: { id: input.siteId, name: String(site?.name ?? 'Site') },
    mode: publishedPages.length > 0 ? 'live' : 'prelaunch',
    generatedAt: now.toISOString(),
    lastPreflightAt: preflightScans.length ? scanTime(preflightScans[0]) || null : null,
    state: gate.state,
    counts: {
      blocking: gate.blocking,
      advisoriesOpen: gate.advisoriesOpen,
      acknowledged: acknowledged.length,
      resolved: resolvedCount,
    },
    findings,
    acknowledged,
    checks,
    pages: {
      published: publishedPages.length,
      drafts: layouts.filter((layout) => layout.status !== 'published').length,
      pendingChanges,
    },
    forms,
    indexing: {
      sitemapUrls,
      robotsDisallowsAll: settings.launchState !== 'live' || settings.indexingMode === 'noindex',
      note:
        settings.launchState !== 'live' || settings.indexingMode === 'noindex'
          ? 'Robots currently tells crawlers to stay away from the whole site (pre-launch or noindex). That is the safe default until the site is live and indexing is on.'
          : 'Robots allows crawling and points crawlers at the sitemap.',
      centerUrl: '/admin/indexing',
    },
    domain: await domainHealth(origin, originSource, input.httpsProbe ?? realHttpsProbe),
    postLaunch: {
      lastRenderedAuditAt: auditScans.length ? scanTime(auditScans[0]) || null : null,
      heldSubmissions,
      failedIndexingEvents,
      restoreDrill: {
        label: 'Backup & restore rehearsal',
        href: '/admin/operations',
        note: 'Restore drills are operator tooling (HARD-09 rehearsals). Run one from Operations before you depend on it — this surface does not run drills itself.',
      },
    },
  }
}

/**
 * Acknowledge an advisory finding. Delegates to the quality service,
 * whose contract refuses blocking findings and requires a reason —
 * the launch surface adds no path around either rule.
 */
export async function acknowledgeLaunchFinding(
  payload: Payload,
  input: {
    issueId: string
    actorId: string
    actorRole: 'owner' | 'staff'
    mode: 'ignore' | 'waive'
    reason: string
    expiresAt?: string
  },
) {
  if (input.mode === 'waive') {
    if (!input.expiresAt) throw new Error('A waiver requires an expiry date.')
    return waiveQualityIssue(payload, {
      issueId: input.issueId,
      actorId: input.actorId,
      actorRole: input.actorRole,
      reason: input.reason,
      expiresAt: input.expiresAt,
    })
  }
  return ignoreQualityIssue(payload, {
    issueId: input.issueId,
    actorRole: input.actorRole,
    reason: input.reason,
  })
}
