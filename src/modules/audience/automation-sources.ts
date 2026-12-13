/** General automation sources wired to canonical product events. */
export const CONFIRMED_SUBSCRIPTION_TRIGGER = 'confirmed-subscription'
export const FORM_ACTION_TRIGGER = 'form-action'
export const COMMERCE_EVENT_TRIGGER = 'commerce-event'
export const FIRST_PAID_MEMBERSHIP_EVENT = 'membership-first-paid'
export const PAID_SHOP_ORDER_EVENT = 'shop-order-paid'

export type AutomationSourceStatus =
  | 'not-connected'
  | 'not-active'
  | 'approval-required'
  | 'connected'
  | 'form-connected'
  | 'membership-connected'
  | 'purchase-connected'

export function automationSourceStatus(definition: {
  trigger: unknown
  status: string
  requiresApproval?: boolean | null
  approvedAt?: string | null
}): AutomationSourceStatus {
  const trigger =
    definition.trigger && typeof definition.trigger === 'object'
      ? (definition.trigger as {
          type?: unknown
          formId?: unknown
          event?: unknown
          planRevisionId?: unknown
          productId?: unknown
        })
      : null
  const form = trigger?.type === FORM_ACTION_TRIGGER
  const membership =
    trigger?.type === COMMERCE_EVENT_TRIGGER &&
    trigger.event === FIRST_PAID_MEMBERSHIP_EVENT &&
    typeof trigger.planRevisionId === 'string' &&
    Boolean(trigger.planRevisionId.trim())
  const purchase =
    trigger?.type === COMMERCE_EVENT_TRIGGER &&
    trigger.event === PAID_SHOP_ORDER_EVENT &&
    typeof trigger.productId === 'string' &&
    Boolean(trigger.productId.trim())
  if (
    trigger?.type !== CONFIRMED_SUBSCRIPTION_TRIGGER &&
    !membership &&
    !purchase &&
    (!form || typeof trigger?.formId !== 'string' || !trigger.formId.trim())
  )
    return 'not-connected'
  if (definition.status !== 'active') return 'not-active'
  if (
    ((form || membership || purchase) &&
      !Number.isFinite(Date.parse(definition.approvedAt ?? ''))) ||
    (definition.requiresApproval !== false && !definition.approvedAt)
  )
    return 'approval-required'
  if (purchase) return 'purchase-connected'
  return form ? 'form-connected' : membership ? 'membership-connected' : 'connected'
}

export const AUTOMATION_SOURCE_STATUS_COPY: Record<AutomationSourceStatus, string> = {
  'not-connected': 'No connected event source',
  'not-active': 'Connected source · definition not active',
  'approval-required': 'Connected source · awaiting approval',
  connected: 'Connected to subscription confirmation',
  'purchase-connected': 'Connected to verified paid checkouts for the selected product',
  'membership-connected': 'Connected to the selected membership plan’s first paid invoice',
  'form-connected': 'Connected to the selected form for confirmed subscribers',
}
