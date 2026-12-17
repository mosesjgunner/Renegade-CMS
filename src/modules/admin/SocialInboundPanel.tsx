'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-02 — inbound capability + sync health panel for the Social
 * Command Center (CONTRACTS §1/§6 diagnostics).
 *
 * Per connected account: the per-action inbound capability snapshot
 * with the honest reason for every blocked action (a publishing
 * connection is never shown as an inbox grant), the sync
 * checkpoints with last success / last complete coverage (stale
 * reads as stale), and a Verify button that re-runs the account
 * verification on the server. Data comes from
 * /api/admin/social/inbound; nothing here computes capability
 * locally, so the panel cannot drift from the server's evaluation.
 */

type CapabilityCell = {
  documented: boolean
  granted: boolean
  operatorPermitted: boolean
  policyClear: boolean
  effective: boolean
  safeFailureReason: string | null
}

type Checkpoint = {
  stream: string
  status: string
  lastSuccessAt: string | null
  lastCompleteCoverageAt: string | null
  nextRunAt: string | null
  backlog: number
  lastError: { message?: string } | null
}

type AccountRow = {
  id: string
  displayName: string | null
  network: string | null
  externalAccountId: string | null
  credentialHealth: string | null
  inboundCapabilities: Record<string, CapabilityCell>
  inboundVerification: { checkedAt?: string; credentialsResolved?: boolean }
  syncCheckpoints: Checkpoint[]
}

const ACTION_LABELS: Record<string, string> = {
  read: 'Read',
  replyPublic: 'Public reply',
  replyPrivate: 'Private reply',
  moderate: 'Moderate',
  search: 'Search',
  readMetrics: 'Metrics',
  paidSpend: 'Paid spend',
}

export default function SocialInboundPanel() {
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [verifying, setVerifying] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/social/inbound')
      if (!res.ok) throw new Error(`Inbound state failed to load (${res.status}).`)
      const data = (await res.json()) as { accounts: AccountRow[] }
      setAccounts(data.accounts ?? [])
      setError(null)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Inbound state failed to load.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const verify = async (accountId: string) => {
    setVerifying(accountId)
    try {
      const res = await fetch('/api/admin/social/inbound', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'verify-account', accountId }),
      })
      if (!res.ok) throw new Error(`Verification failed (${res.status}).`)
      await load()
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Verification failed.')
    } finally {
      setVerifying(null)
    }
  }

  return (
    <details
      data-testid="social-inbound-panel"
      style={{
        backgroundColor: '#ffffff',
        borderRadius: '12px',
        border: '1px solid #e5e7eb',
        padding: '16px',
        marginTop: '24px',
      }}
    >
      <summary style={{ fontSize: '14px', fontWeight: 600, color: '#111827', cursor: 'pointer' }}>
        Inbound — capability checks &amp; sync health
      </summary>
      <p style={{ fontSize: '12px', color: '#6b7280', margin: '8px 0 12px 0' }}>
        What each connection may actually do inbound, evaluated on the server as documented ∩
        granted ∩ operator-permitted ∩ policy ∩ budget. A publishing connection is not an inbox
        grant; blocked actions name their reason. Sync coverage shows its last complete pass — stale
        reads as stale, never as current.
      </p>
      {error ? (
        <p style={{ fontSize: '13px', color: '#b91c1c' }}>{error}</p>
      ) : accounts.length === 0 ? (
        <p style={{ fontSize: '13px', color: '#6b7280' }}>No connected accounts to report on.</p>
      ) : (
        accounts.map((account) => (
          <div
            key={account.id}
            data-testid={`social-inbound-account-${account.id}`}
            style={{ borderTop: '1px solid #f3f4f6', padding: '12px 0' }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
              }}
            >
              <strong style={{ fontSize: '13px', color: '#111827' }}>
                {account.displayName ?? account.externalAccountId ?? account.id} ·{' '}
                {account.network ?? 'unknown network'} · health {account.credentialHealth ?? '—'}
              </strong>
              <button
                type="button"
                onClick={() => void verify(account.id)}
                disabled={verifying === account.id}
                style={{
                  fontSize: '12px',
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid #d1d5db',
                  backgroundColor: '#ffffff',
                  cursor: 'pointer',
                }}
              >
                {verifying === account.id ? 'Verifying…' : 'Verify account'}
              </button>
            </div>
            {account.inboundVerification?.checkedAt ? (
              <p style={{ fontSize: '12px', color: '#6b7280', margin: '4px 0' }}>
                Last verified {account.inboundVerification.checkedAt} · credentials resolve on the
                server: {account.inboundVerification.credentialsResolved ? 'yes' : 'no'}
              </p>
            ) : (
              <p style={{ fontSize: '12px', color: '#6b7280', margin: '4px 0' }}>
                Not yet verified inbound.
              </p>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: '#374151' }}>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                      Action
                    </th>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                      Effective
                    </th>
                    <th style={{ padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                      Reason when blocked
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(account.inboundCapabilities).map(([action, cell]) => (
                    <tr key={action}>
                      <td
                        style={{
                          padding: '6px 8px',
                          borderBottom: '1px solid #f3f4f6',
                          fontWeight: 600,
                          color: '#111827',
                        }}
                      >
                        {ACTION_LABELS[action] ?? action}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid #f3f4f6' }}>
                        {cell.effective ? 'Yes' : 'No'}
                      </td>
                      <td style={{ padding: '6px 8px', borderBottom: '1px solid #f3f4f6' }}>
                        {cell.effective ? '—' : (cell.safeFailureReason ?? 'Unavailable.')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {account.syncCheckpoints.length > 0 ? (
              <ul style={{ fontSize: '12px', color: '#374151', margin: '8px 0 0 0' }}>
                {account.syncCheckpoints.map((checkpoint) => (
                  <li key={checkpoint.stream}>
                    Stream {checkpoint.stream}: {checkpoint.status} · last success{' '}
                    {checkpoint.lastSuccessAt ?? 'never'} · last complete coverage{' '}
                    {checkpoint.lastCompleteCoverageAt ?? 'never'}
                    {checkpoint.lastError?.message ? ` · ${checkpoint.lastError.message}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ fontSize: '12px', color: '#6b7280', margin: '8px 0 0 0' }}>
                No sync checkpoints yet — polling has not run for this account.
              </p>
            )}
          </div>
        ))
      )}
    </details>
  )
}
