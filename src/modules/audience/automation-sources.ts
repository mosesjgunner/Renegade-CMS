/** General automation sources wired to canonical product events. */
export const CONFIRMED_SUBSCRIPTION_TRIGGER = 'confirmed-subscription'
export const FORM_ACTION_TRIGGER = 'form-action'

export type AutomationSourceStatus =
  | 'not-connected'
  | 'not-active'
  | 'approval-required'
  | 'connected'
  | 'form-connected'

export function automationSourceStatus(definition: {
  trigger: unknown
  status: string
  requiresApproval?: boolean | null
  approvedAt?: string | null
}): AutomationSourceStatus {
  const trigger =
    definition.trigger && typeof definition.trigger === 'object'
      ? (definition.trigger as { type?: unknown; formId?: unknown })
      : null
  const form = trigger?.type === FORM_ACTION_TRIGGER
  if (
    trigger?.type !== CONFIRMED_SUBSCRIPTION_TRIGGER &&
    (!form || typeof trigger?.formId !== 'string' || !trigger.formId.trim())
  )
    return 'not-connected'
  if (definition.status !== 'active') return 'not-active'
  if (
    (form && !Number.isFinite(Date.parse(definition.approvedAt ?? ''))) ||
    (definition.requiresApproval !== false && !definition.approvedAt)
  )
    return 'approval-required'
  return form ? 'form-connected' : 'connected'
}

export const AUTOMATION_SOURCE_STATUS_COPY: Record<AutomationSourceStatus, string> = {
  'not-connected': 'No connected event source',
  'not-active': 'Connected source · definition not active',
  'approval-required': 'Connected source · awaiting approval',
  connected: 'Connected to subscription confirmation',
  'form-connected': 'Connected to the selected form for confirmed subscribers',
}
