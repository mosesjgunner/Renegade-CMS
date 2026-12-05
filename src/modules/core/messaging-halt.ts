/**
 * RC4-07 — the cross-channel outbound messaging kill switch (comms
 * security gate, Matthew Nov 29, 2026: "admin kill switch").
 *
 * MESSAGING_HALT=true stops every automated outbound channel at its
 * adapter-selection choke point: email resolves to the disabled
 * adapter, telecom resolves to the disabled adapter, and the social
 * publish executor refuses before any provider call. Per-channel
 * switches (EMAIL_MODE=disabled, TELECOM_MODE=disabled,
 * TELECOM_ALLOW_OUTBOUND) and per-object stops (automation pause,
 * distribution plan pause, message approval) remain in force
 * independently; this switch is the one operator action that halts
 * all of them at once. It is deliberately an operator-level switch,
 * matching the trust level of the per-channel env gates; an in-admin
 * UI toggle is a named follow-up, not claimed here.
 */
export function messagingHalted(env: Record<string, string | undefined> = process.env): boolean {
  return env.MESSAGING_HALT === 'true'
}
