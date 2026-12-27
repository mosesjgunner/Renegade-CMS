export function aiProposalStatus(status: string) {
  const labels: Record<string, string> = {
    ready: 'Suggestion ready for review',
    requesting: 'Request recorded; check proposal history and usage before retrying',
    'request-uncertain': 'Provider outcome uncertain; check usage before requesting again',
    'no-provider': 'No provider available; nothing generated',
    'no-budget': 'Budget limit reached; nothing generated',
    busy: 'Another request is using the available budget; check usage before retrying',
    'rate-limited': 'Rate limit reached; wait before trying again',
    cancelled: 'Request cancelled; check usage if the provider had already started',
    'timed-out': 'Provider timed out; usage may be uncertain',
    failed: 'Proposal failed; no change applied',
    'invalid-output': 'Provider output did not pass validation',
    applied: 'Applied to the saved target',
    declined: 'Declined without applying',
  }
  return labels[status] ?? 'See proposal details for the recorded outcome'
}

export function aiDestination(endpoint: string) {
  try {
    const url = new URL(endpoint)
    return /^https?:$/.test(url.protocol) ? url.origin : 'Configured provider'
  } catch {
    return 'Configured provider'
  }
}
