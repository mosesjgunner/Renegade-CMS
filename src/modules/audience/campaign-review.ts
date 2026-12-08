import { createHmac } from 'node:crypto'
import type { AppConfig } from '../core/config'
import { boundaryFrom, selectEmailAdapterForBoundary } from '../email/delivery'

export function reviewAudienceTransport(config: AppConfig) {
  const provider = selectEmailAdapterForBoundary('audience', config).id
  const mode =
    provider === 'disabled'
      ? ('disabled' as const)
      : provider === 'development-capture'
        ? ('sink' as const)
        : ('live' as const)
  return { provider, mode, from: boundaryFrom('audience', config) }
}

export function audienceTransportKey(transport: ReturnType<typeof reviewAudienceTransport>) {
  return JSON.stringify([transport.provider, transport.from])
}

/** Bind review to the exact site, operator, message, settings and audience; never return addresses. */
export function campaignReviewKey(
  secret: string,
  input: {
    siteId: string
    userId: string
    transportKey: string
    paused: boolean
    message: unknown
    audience?: {
      version: string
      counts: unknown
      recipients: { subscriberId: string; email: string }[]
    }
  },
) {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify({
        ...input,
        audience: input.audience && {
          version: input.audience.version,
          counts: input.audience.counts,
          recipients: input.audience.recipients
            .map(({ subscriberId, email }) => [subscriberId, email])
            .sort(),
        },
      }),
    )
    .digest('hex')
}
