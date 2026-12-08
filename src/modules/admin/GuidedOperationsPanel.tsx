'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'

import { ConfirmDestructive } from './forms'
import type { BackupCoverage } from '../operations/backup'
import type {
  BackupDestinationConfig,
  HealthItem,
  UpdatePreflight,
} from '../operations/guided-operations'

type BackupRunStatus = {
  state: 'never-run' | 'queued' | 'running' | 'completed' | 'failed' | 'refused'
  jobId: string | null
  queuedAt: string | null
  completedAt: string | null
  backupRoot: string | null
  message: string | null
}

type GuidedResponse = {
  health: HealthItem[]
  backup: {
    status: string
    lastSuccessfulAt: string | null
    lastFailureAt: string | null
    verified: boolean | null
    coverage: BackupCoverage | null
    destinationLabel: string
    destinationConfig: BackupDestinationConfig | null
    keyCustodyExplanation: string
    offHostExplanation: string
    backupRun: BackupRunStatus
  }
  update: UpdatePreflight
  supportBundlePreview: { included: string[]; excluded: string }
  error?: string
}

type RestoreResult = {
  verification: { version: string; migrationCount: number; totalBytes: number; targetRoot: string }
  compatibilityError: string | null
}

const DISMISSED_KEY = 'renegade-health-dismissed'
const readDismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}

const HEALTH_STYLES: Record<HealthItem['state'], string> = {
  healthy: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  attention: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  broken: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
}

function CoverageTable({ coverage }: { coverage: BackupCoverage | null }) {
  if (!coverage) {
    return (
      <p className="text-xs text-stone-500">
        Coverage is not recorded for the last backup yet — run a new backup to record exactly what
        it contains.
      </p>
    )
  }
  const rows: Array<[string, string]> = [
    ['Database', coverage.database ? 'Included' : 'Not included'],
    ['Media & generated files', coverage.media ? 'Included' : 'Not included'],
    [
      'Configuration',
      coverage.configuration === 'non-secret-only'
        ? 'Non-secret settings only (secrets are never backed up)'
        : 'Not included',
    ],
    [
      'Encryption keys',
      coverage.encryptionKeys ? 'Included' : 'Not included — see key custody below',
    ],
    ['Version information', coverage.versionMetadata ? 'Included' : 'Not included'],
  ]
  return (
    <table className="w-full text-sm">
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label} className="border-t border-stone-200 dark:border-stone-800">
            <td className="py-1.5 font-medium pr-3">{label}</td>
            <td className="py-1.5 text-stone-600 dark:text-stone-300">{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default function GuidedOperationsPanel() {
  const [data, setData] = useState<GuidedResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [targetVersion, setTargetVersion] = useState('')
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateMessage, setUpdateMessage] = useState<string | null>(null)
  const [copyMessage, setCopyMessage] = useState<string | null>(null)
  const [kind, setKind] = useState<'local-disk' | 'operator-configured-remote'>('local-disk')
  const [localPath, setLocalPath] = useState('')
  const [remoteType, setRemoteType] = useState('')
  const [destinationMessage, setDestinationMessage] = useState<string | null>(null)
  const [archiveDir, setArchiveDir] = useState('')
  const [restore, setRestore] = useState<(RestoreResult & { archiveDir: string }) | null>(null)
  const [bundlePreview, setBundlePreview] = useState<string | null>(null)
  const [backupRun, setBackupRun] = useState<BackupRunStatus | null>(null)
  const [backupRunMessage, setBackupRunMessage] = useState<string | null>(null)

  const load = useCallback(async (target?: string) => {
    const params = new URLSearchParams()
    const dismissed = readDismissed()
    if (dismissed.length) params.set('dismissed', dismissed.join(','))
    if (target) params.set('targetVersion', target)
    const response = await fetch(`/api/operations/guided?${params}`, {
      credentials: 'same-origin',
    })
    const body = (await response.json()) as GuidedResponse
    if (!response.ok) throw new Error(body.error ?? 'Guided operations are unavailable.')
    setData(body)
    if (body.backup.backupRun) setBackupRun(body.backup.backupRun)
    if (body.backup.destinationConfig) {
      setKind(body.backup.destinationConfig.kind)
      setLocalPath(body.backup.destinationConfig.localPath)
      setRemoteType(body.backup.destinationConfig.remoteType ?? '')
    }
  }, [])

  useEffect(() => {
    load().catch((caught) =>
      setError(caught instanceof Error ? caught.message : 'Guided operations are unavailable.'),
    )
  }, [load])

  // Poll the real job state while a backup run is in flight.
  useEffect(() => {
    if (backupRun?.state !== 'queued' && backupRun?.state !== 'running') return
    const timer = setInterval(() => {
      void (async () => {
        const response = await fetch('/api/operations/backup-run', { credentials: 'same-origin' })
        if (!response.ok) return
        const body = (await response.json()) as { backupRun: BackupRunStatus }
        setBackupRun(body.backupRun)
        if (!['queued', 'running'].includes(body.backupRun.state)) {
          await load(targetVersion || undefined).catch(() => {
            setBackupRunMessage(
              'Could not refresh archive details. Reload the page to check the recorded backup.',
            )
          })
        }
      })().catch(() => {
        setBackupRunMessage(
          'Could not refresh the backup run. It may still be running on the server.',
        )
      })
    }, 3000)
    return () => clearInterval(timer)
  }, [backupRun?.state, load, targetVersion])

  if (error) {
    return (
      <section className="surface-card p-5" aria-label="Guided operations">
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">
          {error}
        </p>
      </section>
    )
  }
  if (!data) {
    return (
      <section className="surface-card p-5" aria-label="Guided operations">
        <p className="text-sm text-stone-500" role="status">
          Checking site health, backups, and update readiness…
        </p>
      </section>
    )
  }

  const displayedRestore = restore?.archiveDir === archiveDir.trim() ? restore : null
  const displayedUpdate = !checkingUpdate && data.update.targetVersion === targetVersion.trim()

  return (
    <div className="space-y-6">
      <nav aria-label="Operations sections" className="flex flex-wrap gap-3 text-sm">
        <a className="underline" href="#site-health">
          Site health
        </a>
        <a className="underline" href="#backups">
          Backups
        </a>
        <a className="underline" href="#recovery">
          Recovery
        </a>
        <a className="underline" href="#site-transfer">
          Import and export
        </a>
        <a className="underline" href="#server-update">
          Server updates
        </a>
        <a className="underline" href="#support-bundle">
          Support diagnostics
        </a>
      </nav>
      <section id="site-health" className="surface-card p-5 space-y-3" aria-label="Site health">
        <h2 className="font-semibold text-base">Site health — in plain terms</h2>
        <ul className="divide-y divide-stone-200 dark:divide-stone-800 text-sm">
          {data.health.map((item) => (
            <li key={item.id} className="py-2.5 flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <p className="font-medium">{item.title}</p>
                <p className="text-xs text-stone-500">{item.impact}</p>
                <p className="text-xs text-stone-500">Next: {item.nextAction}</p>
                {item.dismissedButUnresolved ? (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    You dismissed this tip earlier, but it is still happening — hiding a tip never
                    marks a problem fixed.
                  </p>
                ) : null}
              </div>
              <span className="flex flex-col items-end gap-1">
                <span
                  className={`text-[11px] font-medium px-2 py-0.5 rounded whitespace-nowrap ${HEALTH_STYLES[item.state]}`}
                >
                  {item.state}
                </span>
                <button
                  type="button"
                  className="text-[11px] underline text-stone-500"
                  onClick={() => {
                    const next = [...new Set([...readDismissed(), item.id])]
                    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next))
                    void load(targetVersion || undefined)
                  }}
                >
                  Dismiss tip
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section id="backups" className="surface-card p-5 space-y-3" aria-label="Backups">
        <h2 className="font-semibold text-base">Backups</h2>
        <p className="text-sm">
          Status: <strong>{data.backup.status.replace('_', ' ')}</strong>
          {data.backup.lastSuccessfulAt
            ? ` · Last successful backup ${new Date(data.backup.lastSuccessfulAt).toLocaleString()}`
            : ' · No successful backup recorded yet'}
          {data.backup.verified !== null
            ? ` · Archive checks: ${data.backup.verified ? 'passed' : 'not verified'}`
            : ''}
        </p>
        <p className="text-sm font-medium" role="status">
          Last recorded archive:{' '}
          {data.backup.lastSuccessfulAt ? data.backup.destinationLabel : 'none'}
        </p>
        <p className="text-sm">
          {data.backup.lastFailureAt
            ? `Last recorded failure: ${new Date(data.backup.lastFailureAt).toLocaleString()}`
            : 'No backup failure recorded.'}
        </p>
        <CoverageTable coverage={data.backup.coverage} />
        <p className="text-xs text-stone-600 dark:text-stone-300">
          {data.backup.offHostExplanation}
        </p>
        <p className="text-xs text-stone-600 dark:text-stone-300">
          <strong>About your encryption keys:</strong> {data.backup.keyCustodyExplanation}
        </p>
        <form
          className="space-y-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault()
            void (async () => {
              const response = await fetch('/api/operations/backup-destination', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ kind, localPath, remoteType }),
              })
              const body = (await response.json()) as { error?: string }
              setDestinationMessage(
                response.ok
                  ? 'Backup destination saved.'
                  : (body.error ?? 'That destination could not be saved.'),
              )
              if (response.ok) await load(targetVersion || undefined)
            })()
          }}
        >
          <p className="font-medium">Where backups go</p>
          <label className="block">
            <input
              type="radio"
              name="backup-kind"
              checked={kind === 'local-disk'}
              onChange={() => setKind('local-disk')}
            />{' '}
            This server&apos;s disk (same-disk snapshot — not an off-host backup)
          </label>
          <label className="block">
            <input
              type="radio"
              name="backup-kind"
              checked={kind === 'operator-configured-remote'}
              onChange={() => setKind('operator-configured-remote')}
            />{' '}
            An off-host destination I sync this folder to myself
          </label>
          <label className="block">
            Backup folder on this server
            <input
              className="block w-full border rounded px-2 py-1 mt-1"
              value={localPath}
              onChange={(event) => setLocalPath(event.target.value)}
              placeholder="/srv/renegade-backups"
              required
            />
          </label>
          {kind === 'operator-configured-remote' ? (
            <label className="block">
              Off-host destination type
              <input
                className="block w-full border rounded px-2 py-1 mt-1"
                value={remoteType}
                onChange={(event) => setRemoteType(event.target.value)}
                placeholder="S3 bucket, second server (rsync), …"
                required
              />
            </label>
          ) : null}
          <button type="submit" className="border rounded px-3 py-1">
            Save destination
          </button>
          {destinationMessage ? (
            <p className="text-xs" role="status">
              {destinationMessage}
            </p>
          ) : null}
        </form>
        <div className="space-y-1 text-sm">
          <span className="flex gap-2 items-center">
            <button
              type="button"
              className="border rounded px-3 py-1"
              disabled={backupRun?.state === 'queued' || backupRun?.state === 'running'}
              onClick={() => {
                void (async () => {
                  setBackupRunMessage(null)
                  const response = await fetch('/api/operations/backup-run', {
                    method: 'POST',
                    credentials: 'same-origin',
                  })
                  const body = (await response.json()) as {
                    backupRun?: BackupRunStatus
                    coalesced?: boolean
                    error?: string
                  }
                  if (!response.ok || !body.backupRun) {
                    setBackupRunMessage(body.error ?? 'The backup could not be started.')
                    return
                  }
                  setBackupRun(body.backupRun)
                  setBackupRunMessage(
                    body.coalesced
                      ? 'A backup is already in progress — showing that run instead of starting a second one.'
                      : 'Backup started. This page updates while it runs.',
                  )
                })().catch(() => setBackupRunMessage('The backup could not be started.'))
              }}
            >
              Run backup now
            </button>
            {backupRun && backupRun.state !== 'never-run' ? (
              <span role="status">
                Last run: <strong>{backupRun.state}</strong>
                {backupRun.backupRoot ? ` · ${backupRun.backupRoot}` : ''}
                {backupRun.message ? ` · ${backupRun.message}` : ''}
              </span>
            ) : null}
          </span>
          {backupRunMessage ? (
            <p className="text-xs" role="status">
              {backupRunMessage}
            </p>
          ) : null}
          <p className="text-xs text-stone-500">
            A backup run is an online snapshot: the database is captured consistently, but the site
            keeps serving while it runs. For a maintenance-window backup, or any restore, use the
            server command:{' '}
            <code>
              npm run backup:operational -- --output &quot;&lt;backup-folder&gt;&quot;
              --maintenance-window-confirmed --maintenance-window-confirmed
            </code>
          </p>
        </div>
      </section>

      <section id="recovery" className="surface-card p-5 space-y-3" aria-label="Restore">
        <h2 className="font-semibold text-base">Recovery on a separate installation</h2>
        <p className="text-sm text-stone-600 dark:text-stone-300">
          This screen can check a copy of a backup archive. It does not load the database, recover
          media into a running site, or prove that people can sign in. Restore to an empty, isolated
          installation on the server before moving any traffic.
        </p>
        <label className="block text-sm">
          Backup folder to check
          <input
            className="block w-full border rounded px-2 py-1 mt-1"
            value={archiveDir}
            onChange={(event) => {
              setArchiveDir(event.target.value)
              setRestore(null)
            }}
            placeholder="/srv/renegade-backups/renegade-backup-…"
          />
        </label>
        <ConfirmDestructive
          key={archiveDir.trim()}
          triggerLabel="Check a copy of this archive"
          scope="Backup archive files only"
          consequence="Renegade copies and checks the backup files. This uses local disk space and does not start a site or restore any live data."
          confirmLabel="Check archive copy"
          disabled={!archiveDir.trim()}
          onConfirm={async () => {
            const checkedDir = archiveDir.trim()
            const response = await fetch('/api/operations/restore-fixture', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ archiveDir: checkedDir }),
            })
            const body = (await response.json()) as RestoreResult & { error?: string }
            if (!response.ok)
              throw new Error(body.error ?? 'The archive copy could not be checked.')
            setRestore({ ...body, archiveDir: checkedDir })
          }}
        />
        {displayedRestore ? (
          <div className="text-sm space-y-1" role="status">
            <p>
              Archive checksums match. Version {displayedRestore.verification.version},{' '}
              {displayedRestore.verification.migrationCount} database updates recorded. A running
              site has not been restored.
            </p>
            {displayedRestore.compatibilityError ? (
              <p className="text-red-700 dark:text-red-300">
                {displayedRestore.compatibilityError}
              </p>
            ) : null}
          </div>
        ) : null}
        <p className="text-sm">
          Restore readiness: not verified by this screen. Use the{' '}
          <a
            className="underline"
            href="https://github.com/mosesjgunner/Renegade-CMS/blob/main/docs/OPERATIONAL_BACKUP.md#isolated-restore-rehearsal"
          >
            isolated recovery runbook
          </a>{' '}
          to check a restored site, including content and media. Recovery times depend on that
          rehearsal; no estimate is shown here.
        </p>
      </section>

      <section
        id="site-transfer"
        className="surface-card p-5 space-y-3"
        aria-label="Import and export"
      >
        <h2 className="font-semibold text-base">Import and export a site</h2>
        <p className="text-sm">
          Use a portable archive to transfer one site, not to recover the whole installation. Run a
          dry run against the intended target first. Review collisions, the records they block and
          the planned changes before applying. Portable import has no one-click undo.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          <a
            className="underline"
            href="https://github.com/mosesjgunner/Renegade-CMS/blob/main/docs/IMPORT_EXPORT.md"
          >
            Portable archive commands and collision rules
          </a>
          <Link className="underline" href="/admin/migration">
            Review a WordPress migration
          </Link>
        </div>
      </section>

      <section id="server-update" className="surface-card p-5 space-y-3" aria-label="Update">
        <h2 className="font-semibold text-base">Update</h2>
        <p className="text-sm">
          Installed version: <strong>{data.update.currentVersion}</strong>
          {data.update.targetVersion ? (
            <>
              {' '}
              → Target: <strong>{data.update.targetVersion}</strong>
            </>
          ) : null}
        </p>
        <label className="block text-sm">
          Target version from the release notes
          <span className="flex gap-2 mt-1">
            <input
              className="border rounded px-2 py-1"
              value={targetVersion}
              onChange={(event) => {
                setTargetVersion(event.target.value)
                setUpdateMessage(null)
              }}
              disabled={checkingUpdate}
              placeholder="e.g. 1.1.0"
            />
            <button
              type="button"
              className="border rounded px-3 py-1"
              disabled={!targetVersion.trim() || checkingUpdate}
              onClick={() => {
                setCheckingUpdate(true)
                setUpdateMessage(null)
                void load(targetVersion)
                  .catch(() => {
                    setUpdateMessage('Could not check update readiness. No update was started.')
                  })
                  .finally(() => setCheckingUpdate(false))
              }}
            >
              {checkingUpdate ? 'Checking…' : 'Check readiness'}
            </button>
          </span>
        </label>
        {updateMessage && (
          <p className="text-sm" role="alert">
            {updateMessage}
          </p>
        )}
        {displayedUpdate && !updateMessage && (
          <ul className="text-sm space-y-2">
            {data.update.checks.map((check) => (
              <li key={check.id}>
                <span aria-hidden="true">{check.status === 'pass' ? '✓' : '✗'}</span>{' '}
                <strong>{check.label}</strong> — {check.detail}
                {check.status === 'fail' ? (
                  <span className="block text-xs text-stone-500">Fix: {check.fix}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-stone-600 dark:text-stone-300">
          {data.update.downtimeStatement}
        </p>
        {displayedUpdate && !updateMessage && data.update.ready && data.update.operatorCommand ? (
          <p className="text-sm" role="status">
            Dashboard checks passed. On the server, use this preflight to check the selected backup
            and Compose configuration without stopping writers or applying migrations:{' '}
            <code>{data.update.operatorCommand}</code>
          </p>
        ) : (
          <p className="text-sm" role="status">
            {checkingUpdate
              ? 'Checking dashboard prerequisites.'
              : 'Check the current target and fix any missing prerequisites.'}{' '}
            This screen cannot run an upgrade or monitor a server command.
          </p>
        )}
        <a
          className="text-sm underline"
          href="https://github.com/mosesjgunner/Renegade-CMS/blob/main/docs/OPERATIONAL_BACKUP.md#lifecycle-commands"
        >
          Server update and recovery commands
        </a>
      </section>

      <section
        id="support-bundle"
        className="surface-card p-5 space-y-3"
        aria-label="Support bundle"
      >
        <h2 className="font-semibold text-base">Support bundle</h2>
        <p className="text-sm text-stone-600 dark:text-stone-300">
          A small file with your site&apos;s health summary, for sharing when you ask for help. It
          is built from a fixed list of safe fields only. {data.supportBundlePreview.excluded}
        </p>
        <p className="text-xs text-stone-500">
          Included fields: {data.supportBundlePreview.included.join(', ')}
        </p>
        <span className="flex gap-2">
          <button
            type="button"
            className="border rounded px-3 py-1 text-sm"
            onClick={() => {
              void (async () => {
                const response = await fetch('/api/operations/support-bundle?preview=1', {
                  credentials: 'same-origin',
                })
                if (!response.ok) throw new Error('Unable to load support diagnostics.')
                setBundlePreview(JSON.stringify(await response.json(), null, 2))
                setCopyMessage(null)
              })().catch(() => setCopyMessage('Unable to load support diagnostics.'))
            }}
          >
            Preview exactly what is included
          </button>
          <Link className="border rounded px-3 py-1 text-sm" href="/api/operations/support-bundle">
            Download support bundle
          </Link>
        </span>
        {bundlePreview ? (
          <>
            <pre className="text-[11px] overflow-auto max-h-80 border rounded p-2">
              {bundlePreview}
            </pre>
            <button
              type="button"
              className="border rounded px-3 py-1 text-sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(bundlePreview)
                  setCopyMessage('Sanitized diagnostics copied.')
                } catch {
                  setCopyMessage(
                    'Could not copy automatically. Select the preview or download the file.',
                  )
                }
              }}
            >
              Copy sanitized diagnostics
            </button>
          </>
        ) : null}
        {copyMessage && (
          <p className="text-sm" role="status">
            {copyMessage}
          </p>
        )}
      </section>
    </div>
  )
}
