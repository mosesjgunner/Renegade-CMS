/** The source event actually wired by subscriber confirmation. Other saved events are not connected. */
export const CONFIRMED_SUBSCRIPTION_TRIGGER = 'confirmed-subscription'

export type AutomationSourceStatus =
  | 'not-connected'
  | 'not-active'
  | 'approval-required'
  | 'connected'

export function automationSourceStatus(definition: {
  trigger: unknown
  status: string
  requiresApproval?: boolean | null
  approvedAt?: string | null
}): AutomationSourceStatus {
  const trigger =
    definition.trigger && typeof definition.trigger === 'object' && 'type' in definition.trigger
      ? definition.trigger.type
      : null
  if (trigger !== CONFIRMED_SUBSCRIPTION_TRIGGER) return 'not-connected'
  if (definition.status !== 'active') return 'not-active'
  if (definition.requiresApproval !== false && !definition.approvedAt) return 'approval-required'
  return 'connected'
}

export const AUTOMATION_SOURCE_STATUS_COPY: Record<AutomationSourceStatus, string> = {
  'not-connected': 'No connected event source',
  'not-active': 'Subscription confirmation · not active',
  'approval-required': 'Subscription confirmation · awaiting approval',
  connected: 'Connected to subscription confirmation',
}
