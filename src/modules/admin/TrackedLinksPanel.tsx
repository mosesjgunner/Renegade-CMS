'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * ACQ-01C — the tracked-links panel, mounted in the Social Command
 * Center (charter §6: first-party destination and link-routing
 * tools). A thin client over /api/admin/social/links: create a
 * tracked link for a same-site target, copy its `/go/<key>` path,
 * export a QR code for print (a distinct `qr` channel link to the
 * same target), revoke or retire a link, and materialize a landing
 * preset as a draft page layout. The panel publishes nothing —
 * landing presets land as drafts in the existing page editor.
 */

type LinkRow = {
  id: string
  key: string
  path: string
  targetPath: string
  channel: string | null
  status: string
  visitCount: number
  campaignKey: string | null
}

type Preset = { id: string; label: string }

export default function TrackedLinksPanel() {
  const [links, setLinks] = useState<LinkRow[]>([])
  const [presets, setPresets] = useState<Preset[]>([])
  const [targetPath, setTargetPath] = useState('')
  const [channel, setChannel] = useState('')
  const [message, setMessage] = useState('')
  const [qrSvg, setQrSvg] = useState('')
  const [presetId, setPresetId] = useState('')
  const [landingPath, setLandingPath] = useState('')
  const [landingTitle, setLandingTitle] = useState('')

  const load = useCallback(async () => {
    const response = await fetch('/api/admin/social/links', { credentials: 'same-origin' })
    if (!response.ok) return
    const data = (await response.json()) as { links: LinkRow[]; presets: Preset[] }
    setLinks(data.links ?? [])
    setPresets(data.presets ?? [])
    if (!presetId && data.presets?.length) setPresetId(data.presets[0].id)
  }, [presetId])

  useEffect(() => {
    void load()
  }, [load])

  const post = async (body: Record<string, unknown>) => {
    const response = await fetch('/api/admin/social/links', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok) {
      setMessage(String(data.error ?? 'The request failed.'))
      return null
    }
    return data
  }

  const create = async () => {
    const created = await post({
      action: 'create',
      targetPath,
      channel: channel || undefined,
    })
    if (created) {
      setMessage(`Tracked link created: ${String(created.path)} → ${String(created.targetPath)}`)
      setTargetPath('')
      setChannel('')
      void load()
    }
  }

  const qr = async (link: LinkRow) => {
    const result = await post({ action: 'qr', targetPath: link.targetPath })
    if (result) {
      setQrSvg(String(result.svg ?? ''))
      setMessage(`QR code for ${String(result.url)} — print uses the distinct qr channel.`)
    }
  }

  const setStatus = async (link: LinkRow, action: 'revoke' | 'retire' | 'reactivate') => {
    const updated = await post({ action, linkId: link.id })
    if (updated) {
      setMessage(`Link ${link.key} is now ${String(updated.status)}.`)
      void load()
    }
  }

  const landing = async () => {
    const created = await post({
      action: 'landing',
      presetId,
      path: landingPath,
      title: landingTitle,
    })
    if (created) {
      setMessage(
        `Landing preset '${String(created.presetId)}' created as a draft layout at ${String(created.path)} — publish it in the page editor when ready.`,
      )
      setLandingPath('')
      setLandingTitle('')
    }
  }

  return (
    <section aria-label="Tracked links and destinations">
      <h3>First-party links &amp; destinations</h3>
      <p>
        Tracked links live on this site’s own domain and resolve only to the same-site target stored
        for them. Revoked, retired and expired links stop resolving immediately. Visit counts
        exclude bots, crawlers and prefetches, and store no visitor identifier.
      </p>
      <div>
        <label>
          Target path{' '}
          <input
            value={targetPath}
            onChange={(event) => setTargetPath(event.target.value)}
            placeholder="/articles/welcome"
          />
        </label>{' '}
        <label>
          Channel{' '}
          <input
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
            placeholder="instagram-bio"
          />
        </label>{' '}
        <button type="button" onClick={() => void create()} disabled={!targetPath}>
          Create tracked link
        </button>
      </div>
      {links.length ? (
        <ul>
          {links.map((link) => (
            <li key={link.id}>
              <code>{link.path}</code> → {link.targetPath} · {link.status} · {link.visitCount}{' '}
              visits
              {link.channel ? ` · ${link.channel}` : ''}
              {link.campaignKey ? ` · campaign ${link.campaignKey}` : ''}{' '}
              <button type="button" onClick={() => void qr(link)}>
                QR
              </button>{' '}
              {link.status === 'active' ? (
                <>
                  <button type="button" onClick={() => void setStatus(link, 'revoke')}>
                    Revoke
                  </button>{' '}
                  <button type="button" onClick={() => void setStatus(link, 'retire')}>
                    Retire
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => void setStatus(link, 'reactivate')}>
                  Reactivate
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No tracked links yet.</p>
      )}
      {qrSvg ? (
        <div
          aria-label="QR code"
          dangerouslySetInnerHTML={{ __html: qrSvg }}
          style={{ width: 256, height: 256 }}
        />
      ) : null}
      <div>
        <label>
          Landing preset{' '}
          <select value={presetId} onChange={(event) => setPresetId(event.target.value)}>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Path{' '}
          <input
            value={landingPath}
            onChange={(event) => setLandingPath(event.target.value)}
            placeholder="/visit"
          />
        </label>{' '}
        <label>
          Title{' '}
          <input
            value={landingTitle}
            onChange={(event) => setLandingTitle(event.target.value)}
            placeholder="Visit us"
          />
        </label>{' '}
        <button
          type="button"
          onClick={() => void landing()}
          disabled={!presetId || !landingPath || !landingTitle}
        >
          Create draft landing page
        </button>
      </div>
      {message ? <p role="status">{message}</p> : null}
    </section>
  )
}
