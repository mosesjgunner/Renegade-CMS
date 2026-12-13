/**
 * SITE-03 CX-03 — launch control center contracts.
 *
 * Pure types and gate logic for the one customer-facing surface that
 * joins the existing check engines (quality findings store, DISC-05
 * rendered audit, indexing, publish state, canonical forms, starter
 * provenance, HTTPS diagnosis). Nothing in this file talks to Payload;
 * the payload-backed join lives in ./service.
 *
 * The gate's honesty rules (CX-03 exit criteria):
 * - A publication_blocking finding can never be acknowledged away.
 *   The quality contract already refuses waive/ignore for blocking
 *   findings; this gate additionally counts a blocking finding that
 *   somehow carries an `ignored` status as STILL blocking, so an
 *   ignore recorded through any other surface cannot silently clear
 *   a launch. Blocking findings clear only by resolution — the
 *   underlying problem fixed and a re-scan no longer detecting it.
 * - Derived configuration checks (origin, launch switch, robots) are
 *   computed live at report time and never persisted, so they can
 *   never go stale in a store.
 */

export type LaunchSeverity = 'informational' | 'warning' | 'publication_blocking'
export type LaunchFindingStatus = 'open' | 'uncertain' | 'ignored' | 'waived' | 'resolved'
export type LaunchFindingSource = 'launch-preflight' | 'rendered-audit' | 'content-quality'

export type LaunchFindingView = Readonly<{
  id: string
  source: LaunchFindingSource
  severity: LaunchSeverity
  status: LaunchFindingStatus
  /** Plain-language statement of what is wrong (the engine's message). */
  message: string
  /** What to do about it, when the engine recorded one. */
  remediation?: string
  /** The public route or record the finding is about, when known. */
  route?: string
  /** Link to the surface that owns the repair. */
  repairUrl?: string
  firstSeenAt?: string
  lastSeenAt?: string
  ignoredReason?: string
  /** True when the engine itself flagged the evidence as uncertain. */
  uncertain: boolean
}>

export type DerivedCheck = Readonly<{
  id: 'public-origin' | 'launch-switch' | 'indexing' | 'sitemap' | 'site-icon-social'
  label: string
  state: 'pass' | 'attention' | 'unknown'
  detail: string
  repairUrl?: string
}>

export type PendingChange = Readonly<{
  layoutId: string
  name?: string
  path: string
  surface: string
  kind: 'never-published' | 'unpublished-edits'
  revision: number
  publishedRevision: number | null
  builderUrl: string
}>

export type FormHealth = Readonly<{
  id: string
  name: string
  publicPath?: string
  referencedBy: readonly string[]
  intakeConfigured: boolean
  live: boolean
  liveProblem?: string
  repairUrl: string
}>

export type DomainHealth = Readonly<{
  origin: string
  /** Which configuration layer supplied the origin. */
  source: string
  state: 'not-configured' | 'attention' | 'handoff' | 'observed-ok' | 'unknown'
  findings: readonly { code: string; explanation: string; nextAction: string }[]
  note: string
  repairUrl: string
}>

export type LaunchReport = Readonly<{
  site: { id: string; name: string }
  mode: 'prelaunch' | 'live'
  generatedAt: string
  lastPreflightAt: string | null
  state: 'blocked' | 'attention' | 'ready'
  counts: {
    blocking: number
    advisoriesOpen: number
    acknowledged: number
    resolved: number
  }
  /** Active findings (open/uncertain/ignored), blocking first. */
  findings: readonly LaunchFindingView[]
  /** Advisory findings the owner has acknowledged (ignored/waived). */
  acknowledged: readonly LaunchFindingView[]
  checks: readonly DerivedCheck[]
  pages: {
    published: number
    drafts: number
    pendingChanges: readonly PendingChange[]
  }
  forms: readonly FormHealth[]
  indexing: {
    sitemapUrls: number | null
    robotsDisallowsAll: boolean
    note: string
    centerUrl: string
  }
  domain: DomainHealth
  postLaunch: {
    lastRenderedAuditAt: string | null
    heldSubmissions: number | null
    failedIndexingEvents: number | null
    restoreDrill: { label: string; href: string; note: string }
  }
}>

const BLOCKING_STATUSES: readonly LaunchFindingStatus[] = ['open', 'uncertain', 'ignored']
const OPEN_STATUSES: readonly LaunchFindingStatus[] = ['open', 'uncertain']

/** A blocking finding blocks until it is resolved — never by acknowledgement. */
export const isBlockingFinding = (finding: Pick<LaunchFindingView, 'severity' | 'status'>) =>
  finding.severity === 'publication_blocking' && BLOCKING_STATUSES.includes(finding.status)

export const isOpenAdvisory = (finding: Pick<LaunchFindingView, 'severity' | 'status'>) =>
  finding.severity !== 'publication_blocking' && OPEN_STATUSES.includes(finding.status)

export const isAcknowledged = (finding: Pick<LaunchFindingView, 'severity' | 'status'>) =>
  finding.severity !== 'publication_blocking' &&
  (finding.status === 'ignored' || finding.status === 'waived')

/**
 * The launch gate. `blocked` while any blocking finding is active;
 * `attention` while advisories are open or a derived check needs the
 * owner — including a check whose state is `unknown`: a check that
 * could not run (a failed read) is not a pass, so it can never leave
 * the report claiming `ready`. Otherwise `ready`. There is
 * deliberately no input by which a caller can force `ready` past an
 * active blocking finding.
 */
export function computeLaunchState(input: {
  findings: readonly Pick<LaunchFindingView, 'severity' | 'status'>[]
  checks: readonly Pick<DerivedCheck, 'state'>[]
}): { state: LaunchReport['state']; blocking: number; advisoriesOpen: number } {
  const blocking = input.findings.filter(isBlockingFinding).length
  const advisoriesOpen = input.findings.filter(isOpenAdvisory).length
  const checkNeedsAttention = input.checks.some(
    (check) => check.state === 'attention' || check.state === 'unknown',
  )
  return {
    blocking,
    advisoriesOpen,
    state:
      blocking > 0 ? 'blocked' : advisoriesOpen > 0 || checkNeedsAttention ? 'attention' : 'ready',
  }
}

/** Engine label for a persisted quality issue, by its producer target type. */
export const sourceForTargetType = (targetType: string): LaunchFindingSource =>
  targetType === 'rendered_audit'
    ? 'rendered-audit'
    : targetType === 'site'
      ? 'launch-preflight'
      : 'content-quality'

export const SOURCE_LABELS: Record<LaunchFindingSource, string> = {
  'launch-preflight': 'Launch preflight',
  'rendered-audit': 'Rendered audit',
  'content-quality': 'Content quality scan',
}
