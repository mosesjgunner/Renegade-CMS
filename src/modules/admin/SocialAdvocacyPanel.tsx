'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * SOI-10 — advocacy panel, mounted inside the Social Command
 * Center under analytics (charter §8 SOI-10; gates A34–A35).
 *
 * The honesty rules are the UI: the program is off until the
 * owner turns it on; only approved, public items render as
 * shareable, with the refusal reasons printed for the rest;
 * a recorded share is labeled as what it is — an advocate took
 * a share card — never as a delivered post or a conversion;
 * conversions appear only in the labeled first-party section
 * (ACQ-01F); there is no per-person leaderboard here and none
 * is offered. Opt-out is one click and takes effect
 * immediately. Nothing on this panel posts to anyone's
 * personal account or sends an external-platform DM.
 */

type Item = {
  id: string
  title: string
  destinationKind: string
  destinationPath: string
  status: string
  visibility: string
  shareable: boolean
  reasons: string[]
}

type Report = {
  advocates: { optedIn: number; optedOut: number }
  shares: { recorded: number; note: string }
  trackedVisits: number | null
  handoffs: { offered: number; initiated: number; participated: number }
  firstPartyNote: string
}

type Data = {
  settings: { enabled: boolean; staffAdvocatesEnabled: boolean; memberAdvocatesEnabled: boolean }
  items: Item[]
  report: Report
}

export default function SocialAdvocacyPanel() {
  const [data, setData] = useState<Data | null>(null)
  const [siteId, setSiteId] = useState<string>('')
  const [notice, setNotice] = useState<string>('')

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        siteId
          ? `/api/admin/social/advocacy?siteId=${encodeURIComponent(siteId)}`
          : '/api/admin/social/advocacy',
      )
      if (!response.ok) return
      const json = (await response.json()) as Data & { report?: { siteId?: string } }
      setData(json)
      if (!siteId && json.report?.siteId) setSiteId(json.report.siteId)
    } catch {
      // Fail-soft: the command center stays usable when advocacy is down.
    }
  }, [siteId])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!siteId) return
    try {
      const response = await fetch('/api/admin/social/advocacy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, siteId, ...extra }),
      })
      const json = await response.json().catch(() => ({}))
      if (!response.ok) {
        setNotice(typeof json.error === 'string' ? json.error : 'Action failed.')
        return
      }
      setNotice(
        action === 'opt-out'
          ? 'Opted out — effective immediately. No new share can be recorded for this participant.'
          : action === 'record-share'
            ? 'Share recorded. This records that the advocate took the share card — it is not proof of a delivered post.'
            : 'Saved.',
      )
      await load()
    } catch {
      setNotice('Action failed.')
    }
  }

  if (!data) return null
  const { settings, items, report } = data

  return (
    <section aria-label="Advocacy" style={{ marginTop: 24 }}>
      <h2>Advocacy</h2>
      <p>
        Voluntary staff and member sharing of approved public content. Participation is opt-in,
        opt-out is immediate, nobody&rsquo;s personal account is connected or posted to, and there
        are no quotas and no leaderboard.
      </p>
      <label>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => void act('settings', { enabled: event.target.checked })}
        />{' '}
        Advocacy program enabled for this site
      </label>{' '}
      <label>
        <input
          type="checkbox"
          checked={settings.staffAdvocatesEnabled}
          onChange={(event) =>
            void act('settings', { staffAdvocatesEnabled: event.target.checked })
          }
        />{' '}
        Staff advocates
      </label>{' '}
      <label>
        <input
          type="checkbox"
          checked={settings.memberAdvocatesEnabled}
          onChange={(event) =>
            void act('settings', { memberAdvocatesEnabled: event.target.checked })
          }
        />{' '}
        Member advocates
      </label>
      {notice ? <p role="status">{notice}</p> : null}
      <h3>Library</h3>
      {items.length === 0 ? (
        <p>No advocacy items yet. Add approved public content in the Advocacy Items collection.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <strong>{item.title}</strong> — {item.destinationKind} → {item.destinationPath} (
              {item.status}, {item.visibility}){' '}
              {item.shareable ? (
                <span>Shareable</span>
              ) : (
                <span>Not shareable: {item.reasons.join(', ')}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <h3>Conversion and member activation</h3>
      <p>
        Advocates opted in: {report.advocates.optedIn} · opted out: {report.advocates.optedOut}
      </p>
      <p>
        Shares recorded: {report.shares.recorded}. {report.shares.note}
      </p>
      <p>
        Tracked visits from advocacy links:{' '}
        {report.trackedVisits === null
          ? 'unavailable (no advocacy links yet)'
          : report.trackedVisits}
      </p>
      <p>
        Handoffs — offered: {report.handoffs.offered} · visitor-initiated:{' '}
        {report.handoffs.initiated} · participated: {report.handoffs.participated}. A handoff never
        consents anyone to email marketing; consent is earned only in the native signup flow.
      </p>
      <p>{report.firstPartyNote}</p>
    </section>
  )
}
