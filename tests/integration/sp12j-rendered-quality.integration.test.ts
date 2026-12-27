import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import config from '../../src/payload.config'
import {
  persistRenderedAuditLifecycle,
  renderedAuditDedupeKey,
} from '@/modules/public/discovery-lifecycle'
import type { RenderedAuditIssue } from '@/modules/public/discovery-audit'

let payload: Payload

describe('SP-12J rendered quality isolation', () => {
  beforeAll(async () => {
    payload = await getPayload({ config })
  }, 180_000)
  afterAll(async () => {
    await payload.db.destroy?.()
  })

  it('preserves a site-local legacy finding without letting a second site overwrite it', async () => {
    const suffix = randomUUID()
    const makeSite = async (name: string) =>
      (
        await payload.create({
          collection: 'sites',
          data: {
            name,
            slug: name,
            lifecycle: 'active',
            communityRegistrationPolicy: 'open',
            commentReactionCodes: ['thumbs_up'],
          },
          overrideAccess: true,
        })
      ).id
    const siteA = await makeSite('quality-a-' + suffix)
    const siteB = await makeSite('quality-b-' + suffix)
    const url = 'https://same.example.test/' + suffix
    const ruleId = 'DISC-05-HEADING-HIERARCHY'
    const legacyKey = `disc-05:${ruleId}:${url}`
    const now = new Date().toISOString()
    const legacy = await payload.create({
      collection: 'quality-issues',
      data: {
        site: siteA,
        dedupeKey: legacyKey,
        targetType: 'rendered_audit',
        targetId: url,
        severity: 'warning',
        status: 'open',
        workflowState: 'new',
        category: 'seo',
        message: 'Legacy site A',
        firstSeenAt: now,
        lastSeenAt: now,
      },
      overrideAccess: true,
    })
    const issue: RenderedAuditIssue = {
      url,
      ruleId,
      ruleVersion: '1.1.0',
      severity: 'warning',
      evidence: 'Site B finding',
      repairTarget: 'body',
      repairUrl: '/builder/123',
    }
    const scope = {
      state: 'complete' as const,
      eligible: 1,
      examined: 1,
      complete: true,
      examinedUrls: [url],
    }
    expect(
      (await persistRenderedAuditLifecycle(payload, String(siteB), [issue], scope)).created,
    ).toBe(1)
    expect(
      (
        await payload.findByID({
          collection: 'quality-issues',
          id: legacy.id,
          overrideAccess: true,
        })
      ).message,
    ).toBe('Legacy site A')
    const b = (
      await payload.find({
        collection: 'quality-issues',
        where: { dedupeKey: { equals: renderedAuditDedupeKey(String(siteB), ruleId, url) } },
        overrideAccess: true,
      })
    ).docs[0]
    expect(b).toMatchObject({ message: 'Site B finding', repairUrl: '/builder/123' })
    expect(
      (
        await persistRenderedAuditLifecycle(
          payload,
          String(siteA),
          [{ ...issue, evidence: 'Site A rechecked', repairUrl: '/builder/456' }],
          scope,
        )
      ).updated,
    ).toBe(1)
    expect(
      (
        await payload.findByID({
          collection: 'quality-issues',
          id: legacy.id,
          overrideAccess: true,
        })
      ).repairUrl,
    ).toBe('/builder/456')
    expect(
      (await persistRenderedAuditLifecycle(payload, String(siteB), [issue], scope)).created,
    ).toBe(0)
    expect(
      (
        await persistRenderedAuditLifecycle(payload, String(siteB), [], {
          ...scope,
          state: 'empty',
          examined: 0,
          complete: false,
          examinedUrls: [],
        })
      ).resolved,
    ).toBe(0)
    expect((await persistRenderedAuditLifecycle(payload, String(siteB), [], scope)).resolved).toBe(
      1,
    )
    expect(
      (
        await payload.findByID({
          collection: 'quality-issues',
          id: legacy.id,
          overrideAccess: true,
        })
      ).status,
    ).toBe('open')
    expect(
      (await payload.findByID({ collection: 'quality-issues', id: b.id, overrideAccess: true }))
        .status,
    ).toBe('resolved')
  })
})
