'use client'

import { useEffect, useState } from 'react'

import { ConfirmDestructive } from './forms'

type Pin = { id: string; cid?: string; receipt: string; desired: boolean }

export function PublicReleaseActions({ contentId }: { contentId: string }) {
  const [pins, setPins] = useState<Pin[]>([])
  const [manifest, setManifest] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // The IPFS release is previewed on the server first; the preview's
  // fingerprint is what the operator confirms releasing, so the
  // ConfirmDestructive dialog opens (defaultOpen) once a preview exists
  // and its onConfirm approves exactly that fingerprint.
  const [ipfsPreview, setIpfsPreview] = useState<{ fingerprint: string } | null>(null)

  async function post(path: string, data: Record<string, unknown> = {}) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, contentId }),
    })
    const json = await response.json()
    if (!response.ok) throw new Error(json.error ?? 'Action failed.')
    return json
  }

  const ipfsPath = '/api/admin/public-exports'
  useEffect(() => {
    let live = true
    void fetch(ipfsPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'list', contentId }),
    })
      .then(async (response) => {
        if (live && response.ok) {
          const state = await response.json()
          setPins(state.exports)
          setEnabled(state.enabled)
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [contentId])

  async function action(run: () => Promise<void>) {
    setBusy(true)
    setNotice('')
    try {
      await run()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Action failed.')
    } finally {
      setBusy(false)
    }
  }

  async function refresh() {
    const state = await post(ipfsPath, { action: 'list' })
    setPins(state.exports)
    setEnabled(state.enabled)
  }

  return (
    <section aria-label="Public release proofs">
      <h2>Public release proofs</h2>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void action(async () => {
            const value = await post('/api/admin/workflow/manifests')
            setManifest(value.path)
            setNotice('Manifest issued for the currently published revision.')
          })
        }
      >
        Issue signed text manifest
      </button>
      {manifest && (
        <p>
          <a href={manifest}>Open signed manifest and text</a>
        </p>
      )}
      {enabled && !ipfsPreview && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void action(async () => {
              const preview = await post(ipfsPath, { action: 'preview' })
              setIpfsPreview({ fingerprint: preview.fingerprint })
            })
          }
        >
          Release public hero image to IPFS
        </button>
      )}
      {enabled && ipfsPreview && (
        <ConfirmDestructive
          key={ipfsPreview.fingerprint}
          defaultOpen
          triggerLabel="Release public hero image to IPFS"
          scope="A small copy of this public article’s current hero image, published to IPFS"
          consequence="Other nodes can keep it even if you withdraw it later."
          confirmLabel="Release to IPFS"
          disabled={busy}
          onConfirm={async () => {
            const result = await post(ipfsPath, {
              action: 'approve',
              fingerprint: ipfsPreview.fingerprint,
              acknowledgePermanentCopies: true,
            })
            setNotice(
              result.receipt === 'pinned'
                ? 'Pinned and verified on the configured node only.'
                : 'IPFS result not verified. See the recorded status.',
            )
            setIpfsPreview(null)
            await refresh()
          }}
        />
      )}
      {pins.length > 0 && (
        <ul>
          {pins.map((pin) => (
            <li key={pin.id}>
              {pin.receipt}
              {pin.cid ? ': ' + pin.cid : ''}
              {(pin.desired || pin.receipt === 'unpin_pending') && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      const value = await post(ipfsPath, { action: 'withdraw', id: pin.id })
                      setNotice(
                        value.receipt === 'unpinned'
                          ? 'This release was withdrawn. Other copies may remain.'
                          : 'Withdrawal saved. Node removal has not been verified.',
                      )
                      await refresh()
                    })
                  }
                >
                  Withdraw release
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
