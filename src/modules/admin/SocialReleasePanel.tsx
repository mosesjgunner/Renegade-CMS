'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-12 — the release panel: workspace Overview, onboarding
 * wizard, supported network/action matrix and the Settings
 * surface (demo mode, kill switch, schedule / retention /
 * alert-cap defaults), mounted at the head of the Social
 * Command Center (charter §8 SOI-12, §10; gates A39–A44).
 *
 * The honesty rules are the UI here too: a demo site is marked
 * DEMO in heavy type wherever its figures appear; the matrix
 * never claims a live-tested date that does not exist (A43 is
 * blocked on owner-supplied accounts); the Ads row reads HELD —
 * SOI-11 is off and not built, so there is no ad surface to
 * open; the kill switch says plainly that releasing it does not
 * resume held work. No plan/tier control exists on this panel:
 * whether the $8/$14 plan limits are ever enforced inside the
 * product is an open owner decision, and the software ships
 * ungated.
 */

type Settings = {
  siteId: string
  demoModeEnabled: boolean
  operationsPaused: boolean
  operationsPausedAt: string | null
  onboardingCompletedAt: string | null
  inboundPollIntervalMinutes: number
  inboundEnvelopeRetentionDays: number
  defaultAlertDailyCap: number
}

type Overview = {
  siteId: string
  demoMode: boolean
  operationsPaused: boolean
  accounts: Array<{
    id: string
    displayName: string
    network: string
    credentialHealth: string
    effectiveActions: string[]
    blockedActions: number
  }>
  unresolvedConversations: number
  unknownActions: number
  heldQueueItems: number
  nextScheduled: Array<{ id: string; scheduledFor: string | null; status: string }>
  activeListeningStreams: number
}

type MatrixRow = {
  network: string
  displayName: string
  accountType: string
  publish: string
  inbound: string
  liveTestedDate: string | null
  limitations: string
}

type Data = {
  overview: Overview
  settings: Settings
  onboardingSteps: Array<{ id: string; title: string; body: string }>
  capabilityMatrix: MatrixRow[]
}

const sectionTitle: React.CSSProperties = {
  fontSize: '13px',
  fontWeight: 700,
  color: '#1e293b',
  margin: '14px 0 6px',
}

export default function SocialReleasePanel() {
  const [data, setData] = useState<Data | null>(null)
  const [siteId, setSiteId] = useState<string>('')
  const [notice, setNotice] = useState<string>('')
  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizardStep, setWizardStep] = useState(0)
  const [form, setForm] = useState({ poll: '5', retention: '30', alertCap: '5' })

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        siteId
          ? `/api/admin/social/release?siteId=${encodeURIComponent(siteId)}`
          : '/api/admin/social/release',
      )
      if (!response.ok) return
      const json = (await response.json()) as Data
      setData(json)
      if (!siteId && json.overview?.siteId) setSiteId(json.overview.siteId)
      setForm({
        poll: String(json.settings.inboundPollIntervalMinutes),
        retention: String(json.settings.inboundEnvelopeRetentionDays),
        alertCap: String(json.settings.defaultAlertDailyCap),
      })
    } catch {
      // Fail-soft: the command center stays usable when the release surface is down.
    }
  }, [siteId])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!siteId) return
    try {
      const response = await fetch('/api/admin/social/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, siteId, ...extra }),
      })
      const json = await response.json().catch(() => ({}))
      if (!response.ok) {
        setNotice(typeof json.error === 'string' ? json.error : 'That did not work.')
        return
      }
      if (action === 'kill-switch-engage')
        setNotice(
          `Kill switch ON. ${Number(json.heldItems ?? 0)} pending item(s) held in place — nothing was rerouted.`,
        )
      if (action === 'kill-switch-release')
        setNotice(
          `Kill switch off. ${Number(json.stillHeldItems ?? 0)} item(s) are still held — resume them deliberately from the publishing panel when you are ready.`,
        )
      if (action === 'settings') setNotice('Settings saved.')
      if (action === 'complete-onboarding') {
        setNotice('Onboarding recorded as completed for this site.')
        setWizardOpen(false)
      }
      await load()
    } catch {
      setNotice('That did not work — check your connection and try again.')
    }
  }

  if (!data) return null
  const { overview, settings, onboardingSteps, capabilityMatrix } = data
  const step = onboardingSteps[Math.min(wizardStep, onboardingSteps.length - 1)]

  return (
    <section aria-label="Social operations overview and release settings">
      {overview.demoMode && (
        <div
          role="alert"
          style={{
            background: '#fef3c7',
            border: '2px solid #d97706',
            borderRadius: '8px',
            padding: '10px 14px',
            fontWeight: 700,
            color: '#92400e',
            marginBottom: '12px',
          }}
        >
          DEMO MODE — this site is a demonstration site. Its figures are demo fixtures, are labeled
          demo everywhere they appear, and are never mixed into a live site’s analytics.
        </div>
      )}
      {overview.operationsPaused && (
        <div
          role="alert"
          style={{
            background: '#fee2e2',
            border: '2px solid #dc2626',
            borderRadius: '8px',
            padding: '10px 14px',
            fontWeight: 700,
            color: '#991b1b',
            marginBottom: '12px',
          }}
        >
          OPERATIONS PAUSED — the incident kill switch is on for this site. Pending posts are held
          in place; nothing sends until you release the switch and resume them deliberately.
        </div>
      )}

      <h3 style={sectionTitle}>Overview</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px', fontSize: '13px' }}>
        <span>
          <strong>{overview.unresolvedConversations}</strong> unresolved inbox
        </span>
        <span>
          <strong>{overview.unknownActions}</strong> unknown (unreconciled) actions
        </span>
        <span>
          <strong>{overview.heldQueueItems}</strong> held queue items
        </span>
        <span>
          <strong>{overview.activeListeningStreams}</strong> active listening streams
        </span>
        <span>
          <strong>{overview.accounts.length}</strong> connected accounts
        </span>
      </div>
      {overview.nextScheduled.length > 0 && (
        <p style={{ fontSize: '12px', color: '#475569', margin: '6px 0 0' }}>
          Next scheduled:{' '}
          {overview.nextScheduled
            .map((item) => `${item.scheduledFor ?? 'unscheduled'} (${item.status})`)
            .join(' · ')}
        </p>
      )}
      <ul style={{ fontSize: '12px', color: '#334155', margin: '8px 0 0', paddingLeft: '18px' }}>
        {overview.accounts.map((account) => (
          <li key={account.id}>
            {account.displayName} ({account.network}) — credentials: {account.credentialHealth};
            live actions: {account.effectiveActions.join(', ') || 'none'}; {account.blockedActions}{' '}
            action(s) unavailable (reasons in the inbound panel)
          </li>
        ))}
      </ul>

      <h3 style={sectionTitle}>Getting started</h3>
      {!settings.onboardingCompletedAt && !wizardOpen && (
        <p style={{ fontSize: '13px' }}>
          New to this workspace?{' '}
          <button type="button" onClick={() => setWizardOpen(true)}>
            Walk through the onboarding wizard
          </button>{' '}
          — eight short steps on connecting accounts, what each connection can do, scopes, cost,
          privacy, diagnostics, provider app review and disconnecting.
        </p>
      )}
      {settings.onboardingCompletedAt && !wizardOpen && (
        <p style={{ fontSize: '13px' }}>
          Onboarding completed {settings.onboardingCompletedAt}.{' '}
          <button type="button" onClick={() => setWizardOpen(true)}>
            Review it again
          </button>
        </p>
      )}
      {wizardOpen && step && (
        <div
          style={{
            border: '1px solid #cbd5e1',
            borderRadius: '8px',
            padding: '12px 14px',
            fontSize: '13px',
          }}
        >
          <strong>
            Step {wizardStep + 1} of {onboardingSteps.length}: {step.title}
          </strong>
          <p>{step.body}</p>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              disabled={wizardStep === 0}
              onClick={() => setWizardStep((value) => Math.max(0, value - 1))}
            >
              Back
            </button>
            {wizardStep < onboardingSteps.length - 1 ? (
              <button
                type="button"
                onClick={() =>
                  setWizardStep((value) => Math.min(onboardingSteps.length - 1, value + 1))
                }
              >
                Next
              </button>
            ) : (
              <button type="button" onClick={() => void act('complete-onboarding')}>
                Finish — mark onboarding complete
              </button>
            )}
            <button type="button" onClick={() => setWizardOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      <h3 style={sectionTitle}>Supported networks and actions</h3>
      <p style={{ fontSize: '12px', color: '#475569', margin: '0 0 6px' }}>
        States are what the code proves in harness. Nothing here is live-verified: live provider
        smoke (gate A43) needs owner-supplied test accounts and is recorded as blocked until then —
        harness evidence is never dressed up as live proof.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ fontSize: '12px', borderCollapse: 'collapse', minWidth: '640px' }}>
          <thead>
            <tr>
              {['Network', 'Account type', 'Publish', 'Inbound', 'Live-tested', 'Limitations'].map(
                (head) => (
                  <th
                    key={head}
                    style={{
                      textAlign: 'left',
                      borderBottom: '1px solid #cbd5e1',
                      padding: '4px 8px 4px 0',
                    }}
                  >
                    {head}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {capabilityMatrix.map((row) => (
              <tr key={row.network}>
                <td style={{ padding: '4px 8px 4px 0', fontWeight: 600 }}>{row.displayName}</td>
                <td style={{ padding: '4px 8px 4px 0' }}>{row.accountType}</td>
                <td style={{ padding: '4px 8px 4px 0' }}>{row.publish}</td>
                <td style={{ padding: '4px 8px 4px 0' }}>{row.inbound}</td>
                <td style={{ padding: '4px 8px 4px 0' }}>
                  {row.liveTestedDate ?? 'not live-tested'}
                </td>
                <td style={{ padding: '4px 8px 4px 0' }}>{row.limitations || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 style={sectionTitle} id="social-settings">
        Settings
      </h3>
      <div style={{ fontSize: '13px', display: 'grid', gap: '8px', maxWidth: '560px' }}>
        <label>
          Inbound poll interval (minutes) — the account schedule{' '}
          <input
            value={form.poll}
            onChange={(event) => setForm({ ...form, poll: event.target.value })}
            inputMode="numeric"
            style={{ width: '70px' }}
          />
        </label>
        <label>
          Inbound envelope retention (days) — can only shorten the stamped expiry{' '}
          <input
            value={form.retention}
            onChange={(event) => setForm({ ...form, retention: event.target.value })}
            inputMode="numeric"
            style={{ width: '70px' }}
          />
        </label>
        <label>
          Default daily alert cap for new listening streams{' '}
          <input
            value={form.alertCap}
            onChange={(event) => setForm({ ...form, alertCap: event.target.value })}
            inputMode="numeric"
            style={{ width: '70px' }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.demoModeEnabled}
            onChange={(event) => void act('settings', { demoModeEnabled: event.target.checked })}
          />{' '}
          Demo fixture mode for this site (visibly marked; never mixed into live analytics)
        </label>
        <div>
          <button
            type="button"
            onClick={() =>
              void act('settings', {
                inboundPollIntervalMinutes: Number(form.poll),
                inboundEnvelopeRetentionDays: Number(form.retention),
                defaultAlertDailyCap: Number(form.alertCap),
              })
            }
          >
            Save settings
          </button>
        </div>
        <p style={{ fontSize: '12px', color: '#475569', margin: 0 }}>
          Budgets live where they already live and are not duplicated here: per-account transport
          budgets (inbound panel) and the X read cap (analytics settings). Per-stream alert caps
          live on each stream. There is no plan/tier gate in this software — that question is an
          open owner decision, recorded in the release report.
        </p>
        <div>
          {settings.operationsPaused ? (
            <button type="button" onClick={() => void act('kill-switch-release')}>
              Release the kill switch (held items stay held)
            </button>
          ) : (
            <button type="button" onClick={() => void act('kill-switch-engage')}>
              Engage the incident kill switch (hold all pending posts for this site)
            </button>
          )}
        </div>
      </div>
      {notice && (
        <p role="status" style={{ fontSize: '13px', color: '#065f46' }}>
          {notice}
        </p>
      )}
    </section>
  )
}
