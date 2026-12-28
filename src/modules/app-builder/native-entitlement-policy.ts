/** Pure native projection policy; actual authority always comes from the shared
 * subscription-service.hasEntitlement at request time. */
export type RequiredEntitlement = { resource: string; capability: string; scope?: string }
const bounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  value.trim() === value &&
  !/[\u0000-\u001f\u007f]/.test(value)
export function readRequiredEntitlement(raw: unknown): RequiredEntitlement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (!bounded(record.resource, 250) || !bounded(record.capability, 100)) return null
  if (record.scope != null && !bounded(record.scope, 250)) return null
  return {
    resource: record.resource,
    capability: record.capability,
    ...(typeof record.scope === 'string' ? { scope: record.scope } : {}),
  }
}
export function membershipAccessState(effectiveCount: number, incomplete: boolean) {
  return effectiveCount > 0 ? 'effective-access' : incomplete ? 'unknown' : 'no-effective-access'
}
