'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * CSI-05A Migration Center — the guided generic-import workspace
 * (CSI-05 §3 steps 1–7 for the CSV/JSON adapter). All state lives
 * server-side in the migration ledger; this component is a thin
 * operator surface over /api/migration/center/*. Closing the browser
 * never abandons a run: runs execute as durable jobs and this page
 * simply re-reads their checkpointed state.
 *
 * The destination field lists below mirror the engine allowlist in
 * src/modules/portability/migration/contracts.ts
 * (MIGRATION_DESTINATION_FIELDS) — the server re-validates every
 * mapping, so this copy is presentation only.
 */

const KINDS = ['member', 'suppression', 'post', 'forum-section', 'forum', 'topic', 'reply'] as const
/**
 * Registered migration adapters (CSI-05B registry,
 * src/modules/portability/migration/adapters.ts). The project's
 * source system IS the adapter's register key; 'custom' keeps the
 * free-text source system for unregistered sources, which the
 * generic adapter serves exactly as before.
 */
const ADAPTER_CHOICES = [
  { key: 'json-csv', label: 'Generic CSV/JSON export' },
  { key: 'facebook-groups', label: 'Facebook Groups — assisted (supplied bundle)' },
  { key: 'bbpress', label: 'bbPress — owner-supplied structured export' },
  { key: 'discourse', label: 'Discourse — owner-supplied structured export' },
  { key: 'phpbb', label: 'phpBB — owner-supplied structured export' },
  { key: 'ghost', label: 'Ghost — native JSON export' },
  { key: 'custom', label: 'Other source system (generic adapter)' },
] as const
const FACEBOOK_BUNDLE_KIND = 'facebook-group-bundle'
const BBPRESS_BUNDLE_KIND = 'bbpress-bundle'
const DISCOURSE_BUNDLE_KIND = 'discourse-bundle'
const PHPBB_BUNDLE_KIND = 'phpbb-bundle'
const GHOST_BUNDLE_KIND = 'ghost-export-bundle'
const BUNDLE_KINDS: readonly string[] = [
  FACEBOOK_BUNDLE_KIND,
  BBPRESS_BUNDLE_KIND,
  DISCOURSE_BUNDLE_KIND,
  PHPBB_BUNDLE_KIND,
  GHOST_BUNDLE_KIND,
]
const BUNDLE_LABELS: Record<string, string> = {
  [FACEBOOK_BUNDLE_KIND]: 'Facebook Groups bundle',
  [BBPRESS_BUNDLE_KIND]: 'bbPress export',
  [DISCOURSE_BUNDLE_KIND]: 'Discourse export',
  [PHPBB_BUNDLE_KIND]: 'phpBB export',
  [GHOST_BUNDLE_KIND]: 'Ghost export',
}
const DESTINATION_FIELDS: Record<string, string[]> = {
  suppression: ['externalId', 'email', 'reason', 'occurredAt'],
  member: ['externalId', 'email', 'displayName', 'consentState', 'createdAt'],
  post: [
    'externalId',
    'title',
    'body',
    'excerpt',
    'slug',
    'authorRef',
    'legacyUrl',
    'createdAt',
    'tags',
  ],
  'forum-section': ['externalId', 'name', 'slug', 'description', 'sortOrder'],
  forum: ['externalId', 'name', 'slug', 'description', 'sectionRef', 'parentRef', 'sortOrder'],
  topic: ['externalId', 'title', 'body', 'forumRef', 'authorRef', 'visibility', 'createdAt'],
  reply: ['externalId', 'body', 'topicRef', 'parentRef', 'authorRef', 'createdAt'],
}
const TRANSFORMS = [
  'copy',
  'date',
  'slug',
  'email',
  'consent',
  'number',
  'boolean',
  'list',
] as const

type Mapping = { source: string; target: string; transform: string }
type Artifact = {
  id: string
  format: string
  recordKind: string
  rowCount: number
  headers: string[]
  sourceChecksum: string
}
type Plan = {
  id: string
  version: number
  status: string
  conflictPolicy: string
  fingerprint: string
  dryRunReport: {
    totals: Record<string, number>
    importable: number
    delta?: {
      isDelta: boolean
      new: number
      changed: number
      unchanged: number
      missingFromSource: number
      missing: { recordType: string; externalId: string }[]
    }
    invalid: { message: string }[]
    duplicates: { message: string }[]
    unsupported: { message: string }[]
    conflicts: { message: string }[]
    consent: { subscribedWithEvidence: number; unsubscribed: number; unknown: number }
    rightsFlags: { message: string }[]
  }
}
type Run = {
  id: string
  planId: string
  status: string
  counts: Record<string, number>
  checkpoint: { completedSourceIds: string[]; failedRows: { sourceId: string; message: string }[] }
  publishedAt: string | null
}
type ManualTask = {
  id: string
  kind: string
  title: string
  detail: string
  copy?: string
  status: string
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const body = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`)
  return body
}

export default function MigrationCenter({ sites }: { sites: { id: string; name: string }[] }) {
  const [siteId, setSiteId] = useState(sites[0]?.id ?? '')
  const [projects, setProjects] = useState<
    { id: string; sourceSystem: string; sourceInstance: string }[]
  >([])
  const [projectId, setProjectId] = useState('')
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [manualTasks, setManualTasks] = useState<ManualTask[]>([])
  const [adapterChoice, setAdapterChoice] = useState<string>('json-csv')
  const [mappings, setMappings] = useState<Record<string, Mapping[]>>({})
  const [conflictPolicy, setConflictPolicy] = useState('skip')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const projectForm = useRef<HTMLFormElement>(null)
  const uploadForm = useRef<HTMLFormElement>(null)

  const refreshProjects = useCallback(async () => {
    if (!siteId) return
    const data = await api<{ projects: typeof projects }>(
      `/api/migration/center/projects?siteId=${encodeURIComponent(siteId)}`,
    )
    setProjects(data.projects)
  }, [siteId])

  const refreshProject = useCallback(async () => {
    if (!projectId) return
    const data = await api<{
      artifacts: Artifact[]
      plans: Plan[]
      runs: Run[]
      manualTasks: ManualTask[]
    }>(`/api/migration/center/projects/${projectId}`)
    setArtifacts(data.artifacts)
    setPlans(data.plans)
    setRuns(data.runs)
    setManualTasks(data.manualTasks ?? [])
  }, [projectId])

  useEffect(() => {
    refreshProjects().catch(() => undefined)
  }, [refreshProjects])
  useEffect(() => {
    refreshProject().catch(() => undefined)
  }, [refreshProject])
  useEffect(() => {
    if (!runs.some((run) => run.status === 'running' || run.status === 'queued')) return
    const timer = setInterval(() => refreshProject().catch(() => undefined), 4000)
    return () => clearInterval(timer)
  }, [runs, refreshProject])

  const act = async (work: () => Promise<void>, done: string) => {
    setBusy(true)
    setMessage('')
    try {
      await work()
      setMessage(done)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Something failed.')
    } finally {
      setBusy(false)
    }
  }

  const latestPlan = plans[0]
  const activeRun = runs[0]
  const currentProject = projects.find((project) => project.id === projectId)
  const isFacebookProject = currentProject?.sourceSystem === 'facebook-groups'
  const isBbPressProject = currentProject?.sourceSystem === 'bbpress'
  const isDiscourseProject = currentProject?.sourceSystem === 'discourse'
  const isPhpbbProject = currentProject?.sourceSystem === 'phpbb'
  const isGhostProject = currentProject?.sourceSystem === 'ghost'
  const projectBundleKind = isFacebookProject
    ? FACEBOOK_BUNDLE_KIND
    : isBbPressProject
      ? BBPRESS_BUNDLE_KIND
      : isDiscourseProject
        ? DISCOURSE_BUNDLE_KIND
        : isPhpbbProject
          ? PHPBB_BUNDLE_KIND
          : isGhostProject
            ? GHOST_BUNDLE_KIND
            : null

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-6">
      <header>
        <h1 className="text-2xl font-semibold">Migration Center</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Bring a community home from a lawful export — CSV or JSON, an assisted Facebook Groups
          migration from material the group owner supplies, a bbPress forum community from a
          structured export its owner assembles (bbPress only — not a WordPress migration), a
          Discourse community from a structured export its admin assembles, a phpBB board from a
          structured export its owner assembles, or your own site&apos;s native Ghost export.
          Imports land staged, never published, and members arrive as invitation candidates only: no
          accounts, no roles, no subscriptions are created by an import, and nothing is sent.
          Passwords, hashes and session material are refused outright. Facebook Groups has no member
          extraction and no posting API: what cannot be automated becomes a manual handoff task with
          ready copy, never a fake delivery.
        </p>
      </header>
      {message && (
        <p role="status" className="rounded border border-neutral-300 bg-neutral-50 p-3 text-sm">
          {message}
        </p>
      )}

      <section aria-label="Step 1: project" className="space-y-3">
        <h2 className="text-lg font-medium">1 · Project &amp; destination</h2>
        <label className="block text-sm">
          Destination site
          <select
            className="mt-1 block w-full rounded border p-2"
            value={siteId}
            onChange={(event) => {
              setSiteId(event.target.value)
              setProjectId('')
            }}
          >
            {sites.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
              </option>
            ))}
          </select>
        </label>
        <form
          ref={projectForm}
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            void act(async () => {
              const data = await api<{ project: { id: string } }>(
                '/api/migration/center/projects',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    siteId,
                    sourceSystem:
                      adapterChoice === 'custom' ? form.get('sourceSystem') : adapterChoice,
                    sourceInstance: form.get('sourceInstance'),
                    purpose: form.get('purpose'),
                    authorizationNote: form.get('authorizationNote'),
                  }),
                },
              )
              await refreshProjects()
              setProjectId(data.project.id)
            }, 'Project created.')
          }}
        >
          <label className="block text-sm">
            Source (migration adapter)
            <select
              className="mt-1 block w-full rounded border p-2"
              value={adapterChoice}
              onChange={(event) => setAdapterChoice(event.target.value)}
            >
              {ADAPTER_CHOICES.map((choice) => (
                <option key={choice.key} value={choice.key}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          {adapterChoice === 'custom' && (
            <label className="block text-sm">
              Source system name
              <input
                name="sourceSystem"
                required
                placeholder="e.g. discourse, facebook-archive, generic"
                className="mt-1 block w-full rounded border p-2"
              />
            </label>
          )}
          {adapterChoice === 'facebook-groups' && (
            <p className="text-sm text-neutral-600 sm:col-span-2">
              Assisted workflow: supply one JSON bundle with your group description and rules, the
              Space layout to recreate, your own posts, any member posts contributed with their
              recorded consent, and invitation candidates you are entitled to contact. There is no
              member extraction, no scraping and no session material — files containing secrets are
              refused.
            </p>
          )}
          {adapterChoice === 'bbpress' && (
            <p className="text-sm text-neutral-600 sm:col-span-2">
              Supply one structured JSON export assembled from your WordPress admin tooling (WP-CLI
              or equivalent): bbPress forums, topics, replies and users. Do not upload a WXR file —
              it is XML and is refused. This moves bbPress forum data only, not the WordPress site.
              Credential material refuses the file, and every imported user arrives as a
              NOT-subscribed invitation candidate.
            </p>
          )}
          {adapterChoice === 'discourse' && (
            <p className="text-sm text-neutral-600 sm:col-span-2">
              Supply one structured JSON export assembled from your Discourse admin tooling (Data
              Explorer or equivalent): categories, topics, posts and users. Do not upload a
              Discourse admin backup — it is a database dump and is refused. Private messages are
              excluded, credential material refuses the file, and every imported user arrives as a
              NOT-subscribed invitation candidate.
            </p>
          )}
          {adapterChoice === 'phpbb' && (
            <p className="text-sm text-neutral-600 sm:col-span-2">
              Supply one structured JSON export assembled from your own board&apos;s data:
              categories, forums, topics, posts, users and attachments. Do not upload a phpBB backup
              — it is a database dump and is refused. Password hashes, session keys and other
              credential material refuse the file before any dry run, and every imported user
              arrives as an invitation candidate — subscribed only where you recorded an explicit
              opt-in.
            </p>
          )}
          {adapterChoice === 'ghost' && (
            <p className="text-sm text-neutral-600 sm:col-span-2">
              Native export workflow: upload the JSON export from your own Ghost Admin (Settings →
              Labs → Export). No Ghost credentials are ever asked for, and a file containing API
              keys, tokens or session material is refused. Posts and pages arrive as draft articles
              with their tags preserved; authors are attribution only; members become invitation
              candidates only — only an explicit opt-in in the export counts as consent evidence,
              and everyone else arrives NOT subscribed.
            </p>
          )}
          <label className="block text-sm">
            Source instance
            <input
              name="sourceInstance"
              required
              placeholder="e.g. community.example.org"
              className="mt-1 block w-full rounded border p-2"
            />
          </label>
          <label className="block text-sm">
            Purpose
            <input name="purpose" className="mt-1 block w-full rounded border p-2" />
          </label>
          <label className="block text-sm">
            Authorization note (why this export is yours to move)
            <input name="authorizationNote" className="mt-1 block w-full rounded border p-2" />
          </label>
          <button
            disabled={busy}
            className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
          >
            Create project
          </button>
        </form>
        {projects.length > 0 && (
          <label className="block text-sm">
            Open project
            <select
              className="mt-1 block w-full rounded border p-2"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              <option value="">Choose…</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.sourceSystem} · {project.sourceInstance}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      {projectId && (
        <>
          <section aria-label="Step 2: upload" className="space-y-3">
            <h2 className="text-lg font-medium">2 · Upload &amp; inspect</h2>
            <p className="text-sm text-neutral-600">
              {projectBundleKind
                ? `Upload the single supplied export (record kind: ${projectBundleKind}). The adapter splits it into its declared datasets — structure, members, topics, replies and suppressions for the forum adapters; posts, articles and candidates for Ghost — before the same dry run and approval gate — nothing bypasses it.`
                : 'One file per record kind. Archives and XML/HTML are refused — upload the CSV or JSON export itself.'}{' '}
              Files are inspected as hostile input and expire after 30 days.
            </p>
            <form
              ref={uploadForm}
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                const form = new FormData(event.currentTarget)
                void act(async () => {
                  const response = await fetch(
                    `/api/migration/center/projects/${projectId}/artifacts`,
                    { method: 'POST', body: form },
                  )
                  const body = (await response.json().catch(() => ({}))) as { error?: string }
                  if (!response.ok) throw new Error(body.error ?? 'Upload failed.')
                  await refreshProject()
                }, 'Artifact inspected and stored.')
              }}
            >
              <label className="block text-sm">
                Record kind
                <select name="kind" className="mt-1 block rounded border p-2">
                  {(projectBundleKind ? [projectBundleKind, ...KINDS] : [...KINDS]).map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                Export file (.csv or .json)
                <input
                  name="file"
                  type="file"
                  accept=".csv,.json"
                  required
                  className="mt-1 block"
                />
              </label>
              <button
                disabled={busy}
                className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              >
                Upload &amp; inspect
              </button>
            </form>
            <ul className="space-y-1 text-sm">
              {artifacts.map((artifact) => (
                <li key={artifact.id}>
                  {artifact.recordKind} · {artifact.format} · {artifact.rowCount} rows ·{' '}
                  {artifact.headers.length} columns
                </li>
              ))}
            </ul>
          </section>

          <section aria-label="Step 3 and 4: mapping and dry run" className="space-y-3">
            <h2 className="text-lg font-medium">3 · Map columns &amp; 4 · Dry run</h2>
            {artifacts.map((artifact) => {
              if (BUNDLE_KINDS.includes(artifact.recordKind))
                return (
                  <div key={artifact.id} className="rounded border p-3 text-sm">
                    <p className="font-medium">
                      {BUNDLE_LABELS[artifact.recordKind] ?? 'Adapter bundle'} ({artifact.rowCount}{' '}
                      source records)
                    </p>
                    <p className="mt-1 text-neutral-600">
                      The adapter supplies its own mapping for the export&apos;s declared datasets
                      (forum adapters: structure, members, topics, replies and suppressions; Ghost:
                      posts, articles and candidates) — no column mapping is needed. The dry run
                      below shows exactly what will be imported, rejected or left unresolved before
                      anything is approved.
                    </p>
                  </div>
                )
              const rows = mappings[artifact.id] ?? []
              const setRows = (next: Mapping[]) =>
                setMappings((current) => ({ ...current, [artifact.id]: next }))
              return (
                <fieldset key={artifact.id} className="space-y-2 rounded border p-3">
                  <legend className="px-1 text-sm font-medium">
                    {artifact.recordKind} ({artifact.rowCount} rows)
                  </legend>
                  {rows.map((mapping, index) => (
                    <div key={index} className="flex flex-wrap gap-2">
                      <select
                        aria-label="Source column"
                        className="rounded border p-1 text-sm"
                        value={mapping.source}
                        onChange={(event) =>
                          setRows(
                            rows.map((row, i) =>
                              i === index ? { ...row, source: event.target.value } : row,
                            ),
                          )
                        }
                      >
                        <option value="">Source column…</option>
                        {artifact.headers.map((header) => (
                          <option key={header} value={header}>
                            {header}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Destination field"
                        className="rounded border p-1 text-sm"
                        value={mapping.target}
                        onChange={(event) =>
                          setRows(
                            rows.map((row, i) =>
                              i === index ? { ...row, target: event.target.value } : row,
                            ),
                          )
                        }
                      >
                        <option value="">Destination…</option>
                        {(DESTINATION_FIELDS[artifact.recordKind] ?? []).map((field) => (
                          <option key={field} value={field}>
                            {field}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Transform"
                        className="rounded border p-1 text-sm"
                        value={mapping.transform}
                        onChange={(event) =>
                          setRows(
                            rows.map((row, i) =>
                              i === index ? { ...row, transform: event.target.value } : row,
                            ),
                          )
                        }
                      >
                        {TRANSFORMS.map((transform) => (
                          <option key={transform} value={transform}>
                            {transform}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="text-sm underline"
                        onClick={() => setRows(rows.filter((_, i) => i !== index))}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="text-sm underline"
                    onClick={() =>
                      setRows([...rows, { source: '', target: '', transform: 'copy' }])
                    }
                  >
                    Add mapping
                  </button>
                </fieldset>
              )
            })}
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-sm">
                Conflict policy{' '}
                <select
                  className="rounded border p-1"
                  value={conflictPolicy}
                  onChange={(event) => setConflictPolicy(event.target.value)}
                >
                  <option value="skip">skip (leave existing untouched)</option>
                  <option value="update">update (approved; never over local edits)</option>
                  <option value="copy">copy (flag for review)</option>
                  <option value="manual-review">manual review</option>
                </select>
              </label>
              <button
                disabled={busy || artifacts.length === 0}
                className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
                onClick={() =>
                  void act(async () => {
                    await api(`/api/migration/center/projects/${projectId}/plans`, {
                      method: 'POST',
                      body: JSON.stringify({
                        datasets: artifacts
                          .filter(
                            (artifact) =>
                              BUNDLE_KINDS.includes(artifact.recordKind) ||
                              (mappings[artifact.id] ?? []).length > 0,
                          )
                          .map((artifact) => ({
                            artifactId: artifact.id,
                            mappings: mappings[artifact.id] ?? [],
                          })),
                        conflictPolicy,
                      }),
                    })
                    await refreshProject()
                  }, 'Dry run complete — zero canonical writes were made. Review the report, then approve the pinned plan.')
                }
              >
                Run dry run (build plan)
              </button>
            </div>
            {latestPlan && (
              <div className="space-y-1 rounded border p-3 text-sm" aria-label="Dry run report">
                <p>
                  Plan v{latestPlan.version} · {latestPlan.status} · policy{' '}
                  {latestPlan.conflictPolicy}
                  {latestPlan.dryRunReport.delta?.isDelta && (
                    <>
                      {' '}
                      · <strong>Delta sync</strong> (this project has a prior completed run)
                    </>
                  )}
                </p>
                {latestPlan.dryRunReport.delta && (
                  <p>
                    Delta counts — new {latestPlan.dryRunReport.delta.new} · changed{' '}
                    {latestPlan.dryRunReport.delta.changed} · unchanged{' '}
                    {latestPlan.dryRunReport.delta.unchanged} · missing from source{' '}
                    {latestPlan.dryRunReport.delta.missingFromSource} (reported only — never
                    deleted, never staged)
                  </p>
                )}
                {latestPlan.dryRunReport.delta &&
                  latestPlan.dryRunReport.delta.missing.length > 0 && (
                    <details>
                      <summary>
                        Missing from source ({latestPlan.dryRunReport.delta.missing.length})
                      </summary>
                      <ul className="list-disc pl-5">
                        {latestPlan.dryRunReport.delta.missing.slice(0, 50).map((record) => (
                          <li key={`${record.recordType}:${record.externalId}`}>
                            {record.recordType} {record.externalId}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                <p>
                  Totals:{' '}
                  {Object.entries(latestPlan.dryRunReport.totals)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(' · ') || 'none'}{' '}
                  · importable {latestPlan.dryRunReport.importable}
                </p>
                <p>
                  Consent — subscribed with evidence:{' '}
                  {latestPlan.dryRunReport.consent.subscribedWithEvidence} · unsubscribed:{' '}
                  {latestPlan.dryRunReport.consent.unsubscribed} · unknown (not subscribed):{' '}
                  {latestPlan.dryRunReport.consent.unknown}
                </p>
                {(
                  ['invalid', 'duplicates', 'unsupported', 'conflicts', 'rightsFlags'] as const
                ).map(
                  (key) =>
                    latestPlan.dryRunReport[key].length > 0 && (
                      <details key={key}>
                        <summary>
                          {key} ({latestPlan.dryRunReport[key].length})
                        </summary>
                        <ul className="list-disc pl-5">
                          {latestPlan.dryRunReport[key].slice(0, 50).map((issue, index) => (
                            <li key={index}>{issue.message}</li>
                          ))}
                        </ul>
                      </details>
                    ),
                )}
              </div>
            )}
          </section>

          <section aria-label="Step 5 and 6: approve and run" className="space-y-3">
            <h2 className="text-lg font-medium">5 · Approve &amp; 6 · Run</h2>
            <div className="flex flex-wrap gap-3">
              <button
                disabled={busy || !latestPlan || latestPlan.status !== 'draft'}
                className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
                onClick={() =>
                  void act(async () => {
                    await api(`/api/migration/center/plans/${latestPlan!.id}/approve`, {
                      method: 'POST',
                    })
                    await refreshProject()
                  }, 'Plan approved and pinned. It can now run exactly as dry-run.')
                }
              >
                Approve plan (import approval)
              </button>
              <button
                disabled={busy || !latestPlan || latestPlan.status !== 'approved'}
                className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
                onClick={() =>
                  void act(async () => {
                    await api(`/api/migration/center/plans/${latestPlan!.id}/runs`, {
                      method: 'POST',
                    })
                    await refreshProject()
                  }, 'Run started. Progress is durable — you can close this page.')
                }
              >
                Start run
              </button>
            </div>
            {runs.map((run) => (
              <div key={run.id} className="space-y-1 rounded border p-3 text-sm">
                <p>
                  Run {run.id.slice(0, 8)} · <strong>{run.status}</strong> · created{' '}
                  {run.counts.created ?? 0} · updated {run.counts.updated ?? 0} · skipped{' '}
                  {run.counts.skipped ?? 0} · conflicts {run.counts.conflicts ?? 0} · failed{' '}
                  {run.counts.failed ?? 0} · checkpoint {run.checkpoint.completedSourceIds.length}/
                  {run.counts.total ?? '?'}
                </p>
                <div className="flex gap-2">
                  {(['pause', 'resume', 'cancel'] as const).map((action) => (
                    <button
                      key={action}
                      disabled={busy}
                      className="rounded border px-3 py-1 text-sm disabled:opacity-50"
                      onClick={() =>
                        void act(async () => {
                          await api(`/api/migration/center/runs/${run.id}/control`, {
                            method: 'POST',
                            body: JSON.stringify({ action }),
                          })
                          await refreshProject()
                        }, `Run ${action} recorded.`)
                      }
                    >
                      {action}
                    </button>
                  ))}
                </div>
                {run.checkpoint.failedRows.length > 0 && (
                  <details>
                    <summary>Failed / conflicted rows ({run.checkpoint.failedRows.length})</summary>
                    <ul className="list-disc pl-5">
                      {run.checkpoint.failedRows.slice(0, 50).map((row, index) => (
                        <li key={index}>
                          {row.sourceId}: {row.message}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
          </section>

          <section aria-label="Step 7: review and publish" className="space-y-3">
            <h2 className="text-lg font-medium">7 · Review &amp; publish</h2>
            <p className="text-sm text-neutral-600">
              Imported posts sit as drafts and topics in the moderation review queue. Publishing is
              a separate approval from importing. Invitation sends are not part of this slice:
              imported members remain unsent invitation candidates.
            </p>
            <button
              disabled={
                busy ||
                !activeRun ||
                activeRun.status !== 'completed' ||
                Boolean(activeRun.publishedAt)
              }
              className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              onClick={() =>
                void act(async () => {
                  await api(`/api/migration/center/runs/${activeRun!.id}/publish`, {
                    method: 'POST',
                  })
                  await refreshProject()
                }, 'Publish approval recorded; staged records are now live at their planned visibility.')
              }
            >
              {activeRun
                ? `Approve publish for run ${activeRun.id.slice(0, 8)} (this run only)`
                : 'Approve publish for the latest completed run'}
            </button>
            {activeRun?.publishedAt && (
              <p className="text-sm">Published at {activeRun.publishedAt}.</p>
            )}
          </section>

          {manualTasks.some(
            (task) => task.kind === 'cutover' || task.kind === 'cutover-reversal',
          ) && (
            <section aria-label="Cutover checklist" className="space-y-3">
              <h2 className="text-lg font-medium">Cutover checklist &amp; reversal procedure</h2>
              <p className="text-sm text-neutral-600">
                The cutover sequence and the manual way back, persisted as manual tasks for this
                plan. Working a task is an operator attestation — this page never changes DNS, never
                performs a cutover, and never deletes anything. No real domain&apos;s DNS is touched
                until the rehearsal record exists and is signed off.
              </p>
              <ul className="space-y-2">
                {manualTasks
                  .filter((task) => task.kind === 'cutover' || task.kind === 'cutover-reversal')
                  .map((task) => (
                    <li key={task.id} className="rounded border p-3 text-sm">
                      <p className="font-medium">
                        {task.title} · <span className="text-neutral-500">{task.status}</span>
                      </p>
                      <p className="mt-1 text-neutral-600">{task.detail}</p>
                    </li>
                  ))}
              </ul>
            </section>
          )}

          {manualTasks.filter((task) => task.kind !== 'cutover' && task.kind !== 'cutover-reversal')
            .length > 0 && (
            <section aria-label="Manual handoff tasks" className="space-y-3">
              <h2 className="text-lg font-medium">Manual handoff tasks</h2>
              <p className="text-sm text-neutral-600">
                Steps with no supported automated path, raised by this project&apos;s adapter. Each
                is a to-do for a human — completing one is never recorded as a provider-verified
                delivery, and invitation sending is a separate approved step that is not part of
                this import.
              </p>
              <ul className="space-y-2">
                {manualTasks
                  .filter((task) => task.kind !== 'cutover' && task.kind !== 'cutover-reversal')
                  .map((task) => (
                    <li key={task.id} className="rounded border p-3 text-sm">
                      <p className="font-medium">
                        {task.title} · <span className="text-neutral-500">{task.status}</span>
                      </p>
                      <p className="mt-1 text-neutral-600">{task.detail}</p>
                      {task.copy && (
                        <blockquote className="mt-2 rounded bg-neutral-50 p-2">
                          {task.copy}
                        </blockquote>
                      )}
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}
