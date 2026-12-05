import { loadConfig } from '../core/config'

/** Optional modules never add requirements to core configuration or startup. */
export function rc411Origin(): string {
  return new URL(loadConfig().appUrl).origin
}

export function walletChain(): number | null {
  const value = process.env.RENEGADE_WALLET_LINK_CHAIN
  if (!value || !/^[1-9][0-9]{0,12}$/.test(value)) return null
  const url = new URL(rc411Origin())
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    return null
  return Number(value)
}

export function localIpfsEndpoint(): string | null {
  const port = process.env.RENEGADE_IPFS_LOOPBACK_PORT
  if (!port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return null
  return 'http://127.0.0.1:' + Number(port) + '/api/v0/'
}
