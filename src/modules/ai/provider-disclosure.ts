/**
 * RC4-08 (#57): the honest data trade behind free AI tiers, shown next to
 * the connect button — never buried, never with hard-coded limit numbers
 * (free-tier limits change without notice; the filed landscape research,
 * 2026-12-03, is explicit that numbers must not be baked into copy).
 *
 * The generic OpenAI-compatible adapter can already plug any of these in
 * by endpoint + key today. What was missing was the disclosure: a
 * sovereignty product must say, at the moment of connection, what the
 * provider does with the prompts sent to it.
 */

export type ProviderDisclosure = {
  provider: string
  /** What happens to prompts/data on this provider's free path. */
  dataTrade: string
  /** True when the note describes a known provider's free tier. */
  knownFreeTier: boolean
}

const KNOWN: ReadonlyArray<{ hosts: readonly string[]; disclosure: ProviderDisclosure }> = [
  {
    hosts: ['generativelanguage.googleapis.com'],
    disclosure: {
      provider: 'Google AI Studio (free tier)',
      dataTrade:
        'Free-tier prompts are used by Google to improve its products — treat anything you send as training data. Paid API usage has different terms. If that trade is wrong for your content, use a paid key or a local model instead.',
      knownFreeTier: true,
    },
  },
  {
    hosts: ['api.groq.com'],
    disclosure: {
      provider: 'Groq (free tier)',
      dataTrade:
        'Groq states it does not retain inference data by default and does not train on API requests. Your prompts still transit Groq servers to be processed.',
      knownFreeTier: true,
    },
  },
  {
    hosts: ['openrouter.ai'],
    disclosure: {
      provider: 'OpenRouter (:free models)',
      dataTrade:
        'OpenRouter is a router: your prompts are forwarded to the upstream provider serving the :free model you pick, and that provider’s data terms apply. Free models rotate and their retention practices vary by provider.',
      knownFreeTier: true,
    },
  },
  {
    hosts: ['api.mistral.ai'],
    disclosure: {
      provider: 'Mistral (Experiment free tier)',
      dataTrade:
        'Mistral’s free Experiment tier trains on prompts by default; an opt-out exists in the Mistral console. Set the opt-out before connecting if you do not accept that trade.',
      knownFreeTier: true,
    },
  },
  {
    hosts: ['api.cloudflare.com'],
    disclosure: {
      provider: 'Cloudflare Workers AI (free tier)',
      dataTrade:
        'Cloudflare states Workers AI inference data is not used for training. Your prompts still transit Cloudflare servers to be processed.',
      knownFreeTier: true,
    },
  },
]

const GENERIC_REMOTE: ProviderDisclosure = {
  provider: 'Remote endpoint',
  dataTrade:
    'This endpoint is remote: prompts leave this server and are processed under that provider’s terms, which Renegade cannot see or enforce. Renegade stores only your encrypted key and the proposals you review — never resells access.',
  knownFreeTier: false,
}

const LOCAL: ProviderDisclosure = {
  provider: 'Local endpoint',
  dataTrade:
    'This endpoint is on this machine or loopback: prompts do not leave your server. Renegade takes no cut of model access and never resells or white-labels raw AI access — your key, your provider, your bill.',
  knownFreeTier: false,
}

/** Disclosure for an endpoint URL; null when the URL cannot be parsed yet. */
export function providerDisclosureForEndpoint(endpoint: string): ProviderDisclosure | null {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  for (const entry of KNOWN) if (entry.hosts.includes(host)) return entry.disclosure
  if (host === '127.0.0.1' || host === '::1' || host === 'localhost') return LOCAL
  return GENERIC_REMOTE
}
