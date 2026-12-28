import { z } from 'zod'
import type { Payload } from 'payload'
import { createCommunityPolicy } from './moderation-reports'
import { queryDb } from './service'

export const COMMUNITY_TERMS_KEY = 'community.nativeTerms.v1'
export const CommunityTermsText = z.string().trim().min(1).max(12000)
export type CommunityTerms = { id: string; version: number; text: string }
export function projectCommunityTerms(
  row: { id: string; version: number; policy_payload: unknown } | undefined,
): CommunityTerms | null {
  if (!row) return null
  const parsed = z.object({ text: CommunityTermsText }).safeParse(row.policy_payload)
  return parsed.success ? { id: row.id, version: row.version, text: parsed.data.text } : null
}
export async function readCommunityTerms(payload: Payload, siteId: string) {
  return projectCommunityTerms(
    (
      await queryDb<{ id: string; version: number; policy_payload: unknown }>(
        payload,
        'SELECT id,version,policy_payload FROM community_policies WHERE site_id=$1 AND policy_key=$2 ORDER BY version DESC LIMIT 1',
        [siteId, COMMUNITY_TERMS_KEY],
      )
    ).rows[0],
  )
}
/** Called only behind owner/site/CSRF gates. No default legal text or provider terms. */
export async function configureCommunityTerms(
  payload: Payload,
  input: {
    siteId: string
    ownerId: string
    expectedVersion: number
    idempotencyKey: string
    text: string
  },
) {
  const text = CommunityTermsText.parse(input.text)
  const result = await createCommunityPolicy(payload, {
    siteId: input.siteId,
    policyKey: COMMUNITY_TERMS_KEY,
    expectedVersion: input.expectedVersion,
    idempotencyKey: input.idempotencyKey,
    policy: { text, configuredByOperatorId: input.ownerId },
  })
  return { ...result, text }
}
