import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  createStaffEnrollmentToken,
  getStaffEnrollmentDetails,
  hashValue,
  StaffEnrollmentError,
} from '../../src/modules/operations/staff-enrollment'

// V1-UX-03 (Worker A) — staff invitation auth states at the service seam the
// /enroll page renders: valid, expired, already-used/revoked, invalid, and
// wrong-site. Each state must map to a distinct, honest code the page can
// turn into a next action; the wrong-site and invalid states must not leak
// which site an invitation belongs to.
describe('UX-03 staff enrollment invitation states', () => {
  let payload: Payload
  const suffix = randomUUID().slice(0, 8)
  const runtimeConfig = loadConfig()
  let siteId: string
  let otherSiteId: string

  async function invite(email: string) {
    return createStaffEnrollmentToken(payload, runtimeConfig, {
      email,
      role: 'staff',
      siteId,
    })
  }

  async function tokenRecord(token: string) {
    const found = await payload.find({
      collection: 'identity-tokens',
      where: { tokenHash: { equals: hashValue(token, runtimeConfig.payloadSecret) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    return found.docs[0] as unknown as { id: string }
  }

  async function codeFor(token: string, site?: string): Promise<string> {
    try {
      await getStaffEnrollmentDetails(payload, runtimeConfig, token, site)
      return 'VALID'
    } catch (error) {
      expect(error).toBeInstanceOf(StaffEnrollmentError)
      return (error as StaffEnrollmentError).code
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const site = await payload.create({
      collection: 'sites',
      data: { name: `UX03 Site ${suffix}`, slug: `ux03-${suffix}` } as never,
      overrideAccess: true,
    })
    siteId = String(site.id)
    const other = await payload.create({
      collection: 'sites',
      data: { name: `UX03 Other ${suffix}`, slug: `ux03-other-${suffix}` } as never,
      overrideAccess: true,
    })
    otherSiteId = String(other.id)
  })

  it('valid invitation resolves with role and site scope for the summary UI', async () => {
    const result = await invite(`ux03-valid-${suffix}@example.test`)
    const details = await getStaffEnrollmentDetails(
      payload,
      runtimeConfig,
      result.enrollmentToken,
      siteId,
    )
    expect(details.valid).toBe(true)
    expect(details.role).toBe('staff')
    expect(details.siteId).toBe(siteId)
    expect(details.email).toBe(`ux03-valid-${suffix}@example.test`)
  })

  it('expired invitation reports TOKEN_EXPIRED, distinct from invalid', async () => {
    const result = await invite(`ux03-expired-${suffix}@example.test`)
    const record = await tokenRecord(result.enrollmentToken)
    await payload.update({
      collection: 'identity-tokens',
      id: record.id,
      data: { expiresAt: new Date(Date.now() - 60_000).toISOString() } as never,
      overrideAccess: true,
    })
    expect(await codeFor(result.enrollmentToken)).toBe('TOKEN_EXPIRED')
  })

  it('consumed invitation reports TOKEN_ALREADY_USED', async () => {
    const result = await invite(`ux03-used-${suffix}@example.test`)
    const record = await tokenRecord(result.enrollmentToken)
    await payload.update({
      collection: 'identity-tokens',
      id: record.id,
      data: { consumedAt: new Date().toISOString() } as never,
      overrideAccess: true,
    })
    expect(await codeFor(result.enrollmentToken)).toBe('TOKEN_ALREADY_USED')
  })

  it('unknown token reports INVALID_TOKEN', async () => {
    expect(await codeFor(`ux03-no-such-token-${suffix}`)).toBe('INVALID_TOKEN')
    expect(await codeFor('')).toBe('INVALID_TOKEN')
  })

  it('wrong-site check does not reveal the invitation site', async () => {
    const result = await invite(`ux03-scope-${suffix}@example.test`)
    let message = ''
    try {
      await getStaffEnrollmentDetails(payload, runtimeConfig, result.enrollmentToken, otherSiteId)
    } catch (error) {
      expect((error as StaffEnrollmentError).code).toBe('WRONG_SITE')
      message = (error as Error).message
    }
    // The denial names neither the real site id nor the requested site id.
    expect(message).not.toContain(siteId)
    expect(message).not.toContain(otherSiteId)
  })
})
