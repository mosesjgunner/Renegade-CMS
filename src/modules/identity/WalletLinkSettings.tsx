'use client'

import { useCallback, useEffect, useState } from 'react'

type BrowserWallet = { request(args: { method: string; params?: string[] }): Promise<unknown> }
type Settings = { enabled: boolean; chain?: number; links?: { id: string; account: string }[] }

export function WalletLinkSettings({ csrf }: { csrf: () => Record<string, string> }) {
  const [settings, setSettings] = useState<Settings>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    const reply = await fetch('/api/member-auth/wallet', { cache: 'no-store' })
    if (!reply.ok) throw new Error('Wallet settings could not be loaded.')
    setSettings(await reply.json())
  }, [])

  useEffect(() => {
    void refresh().catch(() => setSettings(undefined))
  }, [refresh])
  if (!settings?.enabled) return null

  async function post(path: string, data: unknown) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { ...csrf(), 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const json = await response.json()
    if (!response.ok) throw new Error(json.error ?? 'Wallet operation failed.')
    return json
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      await action()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Wallet operation failed.')
    } finally {
      setBusy(false)
    }
  }

  async function link() {
    const wallet = (window as Window & { ethereum?: BrowserWallet }).ethereum
    if (!wallet) throw new Error('No compatible browser wallet was detected.')
    const addresses = await wallet.request({ method: 'eth_requestAccounts' })
    const address = Array.isArray(addresses) ? addresses[0] : undefined
    const chain = await wallet.request({ method: 'eth_chainId' })
    if (
      typeof address !== 'string' ||
      typeof chain !== 'string' ||
      Number(chain) !== settings?.chain
    )
      throw new Error('Select the supported network and account in your wallet first.')
    const challenge = await post('/api/member-auth/wallet?action=challenge', { address })
    const messageBytes = new TextEncoder().encode(challenge.message)
    const encoded =
      '0x' + Array.from(messageBytes, (value) => value.toString(16).padStart(2, '0')).join('')
    const signature = await wallet.request({ method: 'personal_sign', params: [encoded, address] })
    if ((await wallet.request({ method: 'eth_chainId' })) !== chain)
      throw new Error('Your network changed during signing. Start again.')
    await post('/api/member-auth/wallet?action=complete', { token: challenge.token, signature })
    await refresh()
    setNotice('Wallet linked. It cannot sign in or authorize payments.')
  }

  async function download(id: string) {
    const result = await post('/api/member-auth/wallet?action=credential', { id })
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(result.credential, null, 2)], { type: 'application/json' }),
    )
    const button = document.createElement('a')
    button.href = url
    button.download = 'wallet-link-credential.json'
    button.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setNotice('Credential downloaded. Share it only with the verifier you choose.')
  }

  return (
    <section className="mt-8">
      <h2 className="text-xl font-semibold">Wallet link</h2>
      <p>
        Signing a message proves control of a wallet. This does not enable wallet sign-in, recovery,
        or payments.
      </p>
      <button className="btn mt-3" type="button" disabled={busy} onClick={() => void run(link)}>
        Link wallet
      </button>
      {settings.links?.map(({ id, account }) => (
        <div className="mt-3" key={id}>
          <p className="break-all">{account}</p>
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() => void run(() => download(id))}
          >
            Download credential
          </button>{' '}
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await post('/api/member-auth/unlink', { identityId: id })
                await refresh()
                setNotice('Wallet link and its credentials revoked.')
              })
            }
          >
            Revoke link
          </button>
        </div>
      ))}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
