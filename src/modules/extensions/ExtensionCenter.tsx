'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * EXTENSION-PRO A06 — the Extension Center.
 *
 * One searchable catalog over the four mechanisms the platform keeps
 * distinct: native modules (deployment-scoped registrations), extensions
 * and independently released packages (lifecycle records + package
 * runtime pointers), connectors (stored connection documents) and
 * themes (bundled renderers + staged theme packages). Everything shown
 * comes from POST /api/admin/integrations `center.list`, which reads
 * the real registries and stores; every action goes back through the
 * same route, where authority is checked server-side — this component
 * only explains, it never grants.
 */

type GrantDiffEntry = {
  permission: string
  inCatalogue: boolean
  inPolicy: boolean
  reviewed: boolean
  granted: boolean
  state:
    | 'granted'
    | 'reviewed-not-granted'
    | 'not-reviewed'
    | 'outside-policy'
    | 'outside-catalogue'
}

type AuditEntry = { id: string; action: string; outcome: string; occurredAt: string }

type ExtensionItem = {
  kind: 'extension'
  key: string
  label: string
  family: string
  source: string
  state: string
  diagnostics: string[]
  currentVersion: string | null
  candidateVersion: string
  updateAvailable: boolean
  provides: string[]
  requires: string[]
  grantDiff: { entries: GrantDiffEntry[]; digestBound: boolean; allGranted: boolean }
  dependencies: string[]
  budget: {
    baseline: string
    peak: string
    separateWorker: boolean
    externalProvider: boolean
    concurrency: number
    degradedMode: string
  }
  health: { status: string; detail?: string } | null
  restartRequired: boolean
  generation: number
  reviewedBy: string | null
  reviewedAt: string | null
  uninstallPolicy: 'retain' | 'archive' | 'export' | 'delete-confirmed'
  config: Record<string, unknown>
  configSchema: { version: number }
  lastExportAt: string | null
  capabilities: string[]
  canRollback: boolean
  packagePointer: { release: string; digest: string; activatedAt: string } | null
  audit: AuditEntry[]
}

type ModuleItem = {
  kind: 'module'
  key: string
  label: string
  requestedState: string
  registeredState: string
  effectiveState: string
  drift: boolean
  dependencies: string[]
  dependencyClosure: string[]
  missingDependencies: string[]
  counts: { collections: number; globals: number; tasks: number }
}

type ConnectorItem = {
  kind: 'connector'
  key: string
  collection: string
  group: string
  providerKey: string
  label: string
  state: string
  health: string
  scopes: string[]
  hasVaultReference: boolean
}

type ThemeItem = {
  kind: 'theme'
  key: string
  label: string
  source: string
  version: string | null
  renderer: string | null
  compatible: boolean
  digest: string | null
  error: string | null
}

type CenterItem = ExtensionItem | ModuleItem | ConnectorItem | ThemeItem

type ModulePlan = {
  current: string[]
  requested: string[]
  restartRequired: boolean
  restartReason: string
  migrationRequired: boolean
  migrationReason: string
  diagnostics: { severity: string; code: string; message: string }[]
  profileFileConfigured: boolean
  profileFileError: string | null
  export: string
}

type CenterResponse = {
  canOperate: boolean
  role: string | null
  items: CenterItem[]
  modulePlan: ModulePlan
  deploymentPolicy: string[]
}

type Notice = { error: string; reason?: string; recovery?: string }

const API = '/api/admin/integrations'

const chip =
  'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300'

function download(filename: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function ExtensionCenter() {
  const [data, setData] = useState<CenterResponse | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | CenterItem['kind']>('all')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const response = await fetch(API, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'center.list' }),
    })
    const body = (await response.json()) as CenterResponse & { error?: string }
    if (!response.ok) throw new Error(body.error ?? 'The Extension Center is unavailable.')
    setData(body)
  }, [])

  useEffect(() => {
    load().catch((error) =>
      setNotice({ error: error instanceof Error ? error.message : 'Failed to load.' }),
    )
  }, [load])

  const call = useCallback(
    async (label: string, body: Record<string, unknown>): Promise<any | null> => {
      setBusy(label)
      setNotice(null)
      try {
        const response = await fetch(API, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const parsed = await response.json()
        if (!response.ok) {
          setNotice({
            error: parsed.error ?? 'The action was refused.',
            reason: parsed.reason,
            recovery: parsed.recovery,
          })
          return null
        }
        await load()
        return parsed
      } catch (error) {
        setNotice({ error: error instanceof Error ? error.message : 'The action failed.' })
        return null
      } finally {
        setBusy(null)
      }
    },
    [load],
  )

  const items = useMemo(() => {
    if (!data) return []
    const needle = query.trim().toLowerCase()
    return data.items.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      if (!needle) return true
      return (
        item.key.toLowerCase().includes(needle) ||
        item.label.toLowerCase().includes(needle) ||
        item.kind.includes(needle)
      )
    })
  }, [data, query, kindFilter])

  if (!data) {
    return (
      <section className="surface-card p-5" aria-label="Extension Center">
        <p className="text-sm text-stone-600 dark:text-stone-400">
          {notice ? notice.error : 'Loading the Extension Center…'}
        </p>
      </section>
    )
  }

  const extensions = items.filter((item): item is ExtensionItem => item.kind === 'extension')
  const modules = items.filter((item): item is ModuleItem => item.kind === 'module')
  const connectors = items.filter((item): item is ConnectorItem => item.kind === 'connector')
  const themes = items.filter((item): item is ThemeItem => item.kind === 'theme')

  return (
    <div className="space-y-6">
      {!data.canOperate ? (
        <section className="surface-card p-4" aria-label="Read-only access">
          <p className="text-sm">
            You can inspect everything in the Extension Center. Deployment changes — installs,
            permission reviews, module profiles — are operator-only, because they change what code
            runs for every site. The server enforces this; ask the deployment operator (the global
            owner) to make a change.
          </p>
        </section>
      ) : null}

      {notice ? (
        <section className="surface-card p-4 space-y-1" role="alert" aria-label="Action result">
          <p className="text-sm font-semibold text-red-700 dark:text-red-300">{notice.error}</p>
          {notice.reason ? <p className="text-sm">Why: {notice.reason}</p> : null}
          {notice.recovery ? <p className="text-sm">What to do: {notice.recovery}</p> : null}
        </section>
      ) : null}

      <section className="surface-card p-4 space-y-3" aria-label="Search and filter">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grow min-w-52">
            <label htmlFor="extension-center-search" className="text-sm font-medium block mb-1">
              Search the Extension Center
            </label>
            <input
              id="extension-center-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name, key, provider…"
              className="w-full rounded border border-stone-300 dark:border-stone-700 bg-transparent px-3 py-2 text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => load().catch(() => undefined)}
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-2 text-sm"
          >
            Refresh
          </button>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by kind">
          {(
            [
              ['all', 'All'],
              ['module', 'Native modules'],
              ['extension', 'Extensions & packages'],
              ['connector', 'Connectors'],
              ['theme', 'Themes'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={kindFilter === value}
              onClick={() => setKindFilter(value)}
              className={`rounded-full px-3 py-1 text-sm border ${
                kindFilter === value
                  ? 'border-stone-800 dark:border-stone-200 font-semibold'
                  : 'border-stone-300 dark:border-stone-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {modules.length > 0 ? (
        <ModuleSection
          modules={modules}
          plan={data.modulePlan}
          canOperate={data.canOperate}
          busy={busy}
          call={call}
        />
      ) : null}

      {extensions.length > 0 ? (
        <section className="space-y-3" aria-label="Extensions and packages">
          <h2 className="text-lg font-semibold">Extensions &amp; packages</h2>
          {extensions.map((item) => (
            <ExtensionCard
              key={item.key}
              item={item}
              canOperate={data.canOperate}
              busy={busy}
              call={call}
            />
          ))}
        </section>
      ) : null}

      {connectors.length > 0 ? (
        <section className="space-y-3" aria-label="Connectors">
          <h2 className="text-lg font-semibold">Connectors</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {connectors.map((item) => (
              <article
                key={`${item.collection}:${item.key}`}
                className="surface-card p-4 space-y-1"
              >
                <h3 className="font-medium">{item.label}</h3>
                <p className="text-xs text-stone-500">
                  {item.group} · {item.providerKey} · {item.collection}
                </p>
                <p className="flex gap-2">
                  <span className={chip}>{item.state}</span>
                  <span className={chip}>health: {item.health}</span>
                  <span className={chip}>
                    {item.hasVaultReference ? 'vault reference held' : 'no vault reference'}
                  </span>
                </p>
                {item.scopes.length ? (
                  <p className="text-xs">Scopes: {item.scopes.join(', ')}</p>
                ) : null}
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {themes.length > 0 ? (
        <section className="space-y-3" aria-label="Themes">
          <h2 className="text-lg font-semibold">Themes</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {themes.map((item) => (
              <article key={item.key} className="surface-card p-4 space-y-1">
                <h3 className="font-medium">{item.label}</h3>
                <p className="text-xs text-stone-500">
                  {item.source}
                  {item.version ? ` · v${item.version}` : ''}
                  {item.renderer ? ` · renderer ${item.renderer}` : ''}
                </p>
                <p className="flex gap-2">
                  <span className={chip}>{item.compatible ? 'compatible' : 'incompatible'}</span>
                  {item.digest ? <span className={chip}>digest {item.digest}</span> : null}
                </p>
                {item.error ? (
                  <p className="text-xs text-red-700 dark:text-red-300">{item.error}</p>
                ) : null}
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {items.length === 0 ? (
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Nothing matches that search. The catalog itself is complete — try a different term.
        </p>
      ) : null}
    </div>
  )
}

function ModuleSection({
  modules,
  plan,
  canOperate,
  busy,
  call,
}: {
  modules: ModuleItem[]
  plan: ModulePlan
  canOperate: boolean
  busy: string | null
  call: (label: string, body: Record<string, unknown>) => Promise<any | null>
}) {
  const [draft, setDraft] = useState(plan.requested.join(','))
  const [acceptMissing, setAcceptMissing] = useState(false)
  const [planResult, setPlanResult] = useState<string | null>(null)

  return (
    <section className="space-y-3" aria-label="Native modules">
      <h2 className="text-lg font-semibold">Native modules</h2>
      <div className="surface-card p-4 space-y-2">
        <p className="text-sm">
          Running profile: {plan.current.join(', ') || 'floor (none)'} · Staged profile:{' '}
          {plan.requested.join(', ') || 'floor (none)'}
        </p>
        <p className="text-sm">
          {plan.restartRequired
            ? `Restart required — ${plan.restartReason}`
            : 'No restart required.'}{' '}
          {plan.migrationRequired
            ? `Migration required — ${plan.migrationReason}`
            : plan.migrationReason}
        </p>
        {!plan.profileFileConfigured ? (
          <p className="text-sm text-stone-600 dark:text-stone-400">
            No managed profile file is configured on this deployment (RENEGADE_MODULE_PROFILE_FILE
            is unset), so applies are unavailable here; profiles can still be planned and exported,
            and self-hosts can apply with the CLI.
          </p>
        ) : null}
        {plan.profileFileError ? (
          <p className="text-sm text-red-700 dark:text-red-300">
            The staged profile file could not be read: {plan.profileFileError}
          </p>
        ) : null}
        {plan.diagnostics.map((diagnostic, index) => (
          <p key={index} className="text-sm text-red-700 dark:text-red-300">
            {diagnostic.message}
          </p>
        ))}
        <div className="flex flex-wrap items-end gap-2 pt-1">
          <div className="grow min-w-52">
            <label htmlFor="module-profile-draft" className="text-sm font-medium block mb-1">
              Profile to plan or apply (comma-separated module ids, or “all”)
            </label>
            <input
              id="module-profile-draft"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              className="w-full rounded border border-stone-300 dark:border-stone-700 bg-transparent px-3 py-2 text-sm"
            />
          </div>
          <button
            type="button"
            disabled={busy !== null}
            onClick={async () => {
              const result = await call('plan', { action: 'center.modules.plan', modules: draft })
              if (result?.plan) {
                const diff = result.plan.diff
                setPlanResult(
                  `Plan: +modules [${diff.addedModules.join(', ')}] −modules [${diff.removedModules.join(', ')}], ` +
                    `+${diff.addedCollections.length} collections, −${diff.removedCollections.length} collections. ` +
                    (result.plan.restartRequired
                      ? 'A restart is required to register it.'
                      : 'No restart required.'),
                )
              }
            }}
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-2 text-sm"
          >
            Plan
          </button>
          <button
            type="button"
            disabled={busy !== null || !canOperate || !plan.profileFileConfigured}
            title={
              !canOperate
                ? 'Operator-only'
                : !plan.profileFileConfigured
                  ? 'No managed profile file configured'
                  : undefined
            }
            onClick={() =>
              call('apply', {
                action: 'center.modules.apply',
                modules: draft,
                acceptMissingDependencies: acceptMissing,
              })
            }
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-2 text-sm"
          >
            Apply profile
          </button>
          <button
            type="button"
            disabled={busy !== null || !canOperate || !plan.profileFileConfigured}
            onClick={() => call('module-rollback', { action: 'center.modules.rollback' })}
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-2 text-sm"
          >
            Roll back profile
          </button>
          <button
            type="button"
            onClick={async () => {
              const result = await call('module-export', {
                action: 'center.modules.export',
                modules: draft,
              })
              if (result?.export) download('module-profile.json', result.export, 'application/json')
            }}
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-2 text-sm"
          >
            Export profile
          </button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={acceptMissing}
            onChange={(event) => setAcceptMissing(event.target.checked)}
          />
          Accept missing dependencies (the gate will prune the dangling fields, and the plan names
          them)
        </label>
        {planResult ? <p className="text-sm">{planResult}</p> : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {modules.map((item) => (
          <article key={item.key} className="surface-card p-4 space-y-1">
            <h3 className="font-medium">{item.label}</h3>
            <p className="flex flex-wrap gap-2">
              <span className={chip}>requested: {item.requestedState}</span>
              <span className={chip}>registered: {item.registeredState}</span>
              <span className={chip}>
                {item.drift ? 'drift — restart pending' : `effective: ${item.effectiveState}`}
              </span>
            </p>
            <p className="text-xs">
              {item.counts.collections} collections · {item.counts.globals} globals ·{' '}
              {item.counts.tasks} tasks
            </p>
            {item.dependencies.length ? (
              <p className="text-xs">Depends on: {item.dependencies.join(', ')}</p>
            ) : null}
            {item.missingDependencies.length ? (
              <p className="text-xs text-red-700 dark:text-red-300">
                Missing dependencies: {item.missingDependencies.join(', ')}
              </p>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  )
}

function ExtensionCard({
  item,
  canOperate,
  busy,
  call,
}: {
  item: ExtensionItem
  canOperate: boolean
  busy: string | null
  call: (label: string, body: Record<string, unknown>) => Promise<any | null>
}) {
  const [reviewSelection, setReviewSelection] = useState<string[]>(
    item.grantDiff.entries.filter((entry) => entry.reviewed).map((entry) => entry.permission),
  )
  const [configDraft, setConfigDraft] = useState<string | null>(null)
  const [deleteChosen, setDeleteChosen] = useState(false)
  const [deleteConfirmed, setDeleteConfirmed] = useState(false)

  const act = (label: string, body: Record<string, unknown>) =>
    call(`${item.key}:${label}`, { ...body, key: item.key })
  const disabled = busy !== null || !canOperate

  return (
    <article className="surface-card p-4 space-y-3" aria-label={`Extension ${item.label}`}>
      <header className="space-y-1">
        <h3 className="font-medium">{item.label}</h3>
        <p className="text-xs text-stone-500">
          {item.family} · source: {item.source} · current: {item.currentVersion ?? 'not installed'}{' '}
          · candidate: {item.candidateVersion}
          {item.updateAvailable ? ' · update available' : ''}
          {item.packagePointer ? ` · running release ${item.packagePointer.release}` : ''}
        </p>
        <p className="flex flex-wrap gap-2">
          <span className={chip}>{item.state}</span>
          <span className={chip}>health: {item.health?.status ?? 'not checked'}</span>
          {item.restartRequired ? <span className={chip}>restart required</span> : null}
          <span className={chip}>generation {item.generation}</span>
        </p>
      </header>

      {item.diagnostics.length ? (
        <ul className="text-sm text-red-700 dark:text-red-300 list-disc pl-5">
          {item.diagnostics.map((diagnostic, index) => (
            <li key={index}>{diagnostic}</li>
          ))}
        </ul>
      ) : null}

      <div className="text-sm space-y-1">
        <p>Provides: {item.provides.join(', ') || '—'}</p>
        <p>Requires: {item.requires.join(', ') || '—'}</p>
        <p>Dependencies: {item.dependencies.join(', ') || '—'}</p>
        <p>
          Resource use: baseline {item.budget.baseline}, peak {item.budget.peak}, concurrency{' '}
          {item.budget.concurrency}
          {item.budget.separateWorker ? ', separate worker process' : ''}
          {item.budget.externalProvider ? ', external provider' : ''}. Degraded mode:{' '}
          {item.budget.degradedMode}
        </p>
        <p>Live capabilities: {item.capabilities.join(', ') || 'none (not enabled)'}</p>
      </div>

      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">Permission review (grant diff)</legend>
        <p className="text-xs text-stone-500">
          A permission is granted only where the frozen catalogue, deployment policy and a recorded
          review intersect
          {item.grantDiff.digestBound
            ? ''
            : ' — and the recorded review no longer matches this manifest’s digest'}
          . Reviewed by {item.reviewedBy ?? '—'}
          {item.reviewedAt ? ` at ${item.reviewedAt}` : ''}.
        </p>
        {item.grantDiff.entries.length === 0 ? (
          <p className="text-sm">This extension requests no host permissions.</p>
        ) : (
          <ul className="space-y-1">
            {item.grantDiff.entries.map((entry) => (
              <li key={entry.permission} className="flex flex-wrap items-center gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={reviewSelection.includes(entry.permission)}
                    onChange={(event) =>
                      setReviewSelection((selection) =>
                        event.target.checked
                          ? [...selection, entry.permission]
                          : selection.filter((permission) => permission !== entry.permission),
                      )
                    }
                  />
                  <span className="font-mono text-xs">{entry.permission}</span>
                </label>
                <span className={chip}>{entry.state}</span>
                <span className="text-xs text-stone-500">
                  catalogue: {entry.inCatalogue ? 'yes' : 'no'} · policy:{' '}
                  {entry.inPolicy ? 'yes' : 'no'}
                </span>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={() => act('review', { action: 'extensions.review', approved: reviewSelection })}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
        >
          Save recorded review
        </button>
      </fieldset>

      <div className="space-y-1">
        <p className="text-sm font-medium">
          Configuration (schema version {item.configSchema.version})
        </p>
        {configDraft === null ? (
          <>
            <pre className="text-xs overflow-x-auto rounded bg-stone-100 dark:bg-stone-900 p-2">
              {JSON.stringify(item.config, null, 2)}
            </pre>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setConfigDraft(JSON.stringify(item.config, null, 2))}
              className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
            >
              Edit configuration
            </button>
          </>
        ) : (
          <>
            <label className="block text-sm">
              <span className="sr-only">Configuration JSON for {item.label}</span>
              <textarea
                value={configDraft}
                onChange={(event) => setConfigDraft(event.target.value)}
                rows={6}
                className="w-full rounded border border-stone-300 dark:border-stone-700 bg-transparent px-3 py-2 font-mono text-xs"
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={async () => {
                  let parsed: unknown
                  try {
                    parsed = JSON.parse(configDraft)
                  } catch {
                    parsed = null
                  }
                  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    setConfigDraft(configDraft)
                    return
                  }
                  const result = await act('configure', {
                    action: 'extensions.configure',
                    config: parsed,
                  })
                  if (result) setConfigDraft(null)
                }}
                className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
              >
                Save configuration
              </button>
              <button
                type="button"
                onClick={() => setConfigDraft(null)}
                className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => act('install', { action: 'extensions.install' })}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
        >
          Install (staged)
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => act('enable', { action: 'extensions.enable' })}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
        >
          Enable
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => act('disable', { action: 'extensions.disable' })}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
          title="Disable keeps the record, configuration and data — it only unregisters the extension."
        >
          Disable (keeps data)
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => act('upgrade', { action: 'extensions.upgrade' })}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
        >
          Upgrade
        </button>
        {item.canRollback ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => act('rollback', { action: 'extensions.rollback' })}
            className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
          >
            Roll back package
          </button>
        ) : null}
        <button
          type="button"
          disabled={disabled}
          onClick={async () => {
            const result = await act('export', { action: 'extensions.export' })
            if (result?.export)
              download(
                `${item.key}-export.json`,
                JSON.stringify(result.export, null, 2),
                'application/json',
              )
          }}
          className="rounded border border-stone-300 dark:border-stone-700 px-3 py-1.5 text-sm"
        >
          Export
        </button>
      </div>

      <div className="space-y-1 border-t border-stone-200 dark:border-stone-800 pt-2">
        <p className="text-sm font-medium">Uninstall — policy: {item.uninstallPolicy}</p>
        <p className="text-xs text-stone-500">
          {item.uninstallPolicy === 'retain'
            ? 'Retain: the registration is removed; the extension’s data is kept.'
            : item.uninstallPolicy === 'archive'
              ? 'Archive: the registration is removed; the extension’s data is archived, not deleted.'
              : item.uninstallPolicy === 'export'
                ? `Export: an export must complete first. ${item.lastExportAt ? `Last export: ${item.lastExportAt}.` : 'No export on record yet.'}`
                : 'Delete: uninstalling deletes the extension’s data. Delete must be chosen explicitly and confirmed separately — it is never the default.'}
        </p>
        {item.uninstallPolicy === 'delete-confirmed' ? (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={disabled}
                checked={deleteChosen}
                onChange={(event) => setDeleteChosen(event.target.checked)}
              />
              I choose to delete this extension’s data
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={disabled || !deleteChosen}
                checked={deleteConfirmed}
                onChange={(event) => setDeleteConfirmed(event.target.checked)}
              />
              I confirm the deletion (separate confirmation)
            </label>
          </>
        ) : null}
        <button
          type="button"
          disabled={
            disabled ||
            (item.uninstallPolicy === 'delete-confirmed' && !(deleteChosen && deleteConfirmed)) ||
            (item.uninstallPolicy === 'export' && !item.lastExportAt)
          }
          onClick={() =>
            act('uninstall', {
              action: 'extensions.uninstall',
              ...(item.uninstallPolicy === 'delete-confirmed'
                ? { mode: 'delete', confirmDelete: deleteConfirmed }
                : {}),
            })
          }
          className="rounded border border-red-300 dark:border-red-800 px-3 py-1.5 text-sm"
        >
          Uninstall
        </button>
      </div>

      {item.audit.length ? (
        <details>
          <summary className="text-sm font-medium cursor-pointer">
            Audit history ({item.audit.length})
          </summary>
          <ul className="text-xs space-y-0.5 pt-1">
            {item.audit.map((entry) => (
              <li key={entry.id}>
                {entry.occurredAt} — {entry.action} — {entry.outcome}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  )
}
