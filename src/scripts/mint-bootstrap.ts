import type { SanitizedConfig } from 'payload'
import { getPayload } from 'payload'

import { ensureBootstrap } from '../modules/operations/installation'
import { loadConfig } from '../modules/core/config'

// Payload `bin` script (see the `bin` array in payload.config.ts), invoked
// by install.sh inside the web container at the end of a fresh install and
// available locally as `npm run installation:mint`.
//
// It runs the exact ensureBootstrap path the /setup page uses: on a fresh
// install that call mints the single bootstrap token, and only that call
// knows the raw token, so only it can print a real claim link. If a token
// was already minted (by an earlier /setup visit or a previous run of this
// script) nothing is re-minted and no link is printed — the raw token is
// unrecoverable from its stored hash, and rotating it is the deliberate
// `installation:recover` operation, not an installer side effect.
export const script = async (config: SanitizedConfig): Promise<void> => {
  const payload = await getPayload({ config })
  try {
    const status = await ensureBootstrap(payload, loadConfig())
    if (status.claimUrl) {
      console.log(
        `Renegade CMS setup claim link (expires in 15 minutes; use once): ${status.claimUrl}`,
      )
    } else if (status.state === 'complete') {
      console.log('Renegade CMS installation is already complete; no claim link was minted.')
    } else {
      console.log(
        'A bootstrap token was already minted for this installation, so no new claim link can be printed. Retrieve the original token from the web service log, or run "npm run installation:recover" locally to rotate it.',
      )
    }
  } finally {
    await payload.db.destroy?.()
  }
}

if (process.argv[1] && /mint-bootstrap(\.[cm]?[jt]s)?$/i.test(process.argv[1])) {
  const { default: config } = await import('../payload.config')
  await script(config as any)
  process.exit(0)
}
