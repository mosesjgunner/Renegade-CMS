import { randomUUID } from 'node:crypto'
import config from '@payload-config'
import { getPayload } from 'payload'
import { describe, expect, it } from 'vitest'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'
import { POST as createDonationCheckout } from '../../src/app/(frontend)/api/commerce/donations/intent/route'
import { ingestDonationEvidence } from '../../src/modules/commerce/donation-ingestion'

/**
 * HARD-06 F6-5: the DB unique index on donations.paymentIntent is the
 * backstop for donation dedupe. Two concurrent ingestDonationEvidence
 * calls with identical settled evidence — bypassing the serialized
 * payment-event task lane entirely — must converge on exactly one
 * donations row. The ingestion contract is convergent: the loser
 * reports 'settled' with the SAME donation id (donation-ingestion.ts
 * returns the existing row's id), never a second money record.
 */
describe('HARD-06 F6-5 donation paymentIntent unique backstop', () => {
  it('converges two concurrent settled ingestions on one donation row', async () => {
    const payload = await getPayload({ config })
    const demo = await ensureRenegadePartyDemo(payload)
    const siteId = demo.siteId
    const suffix = randomUUID().slice(0, 8)
    // Same setup the other commerce integration suites use: the demo
    // site must resolve from the localhost host and its checkout
    // capability must be on, or the intent route refuses (503/404)
    // before any donation exists.
    const settings: any = await payload.findGlobal({
      slug: 'site-settings',
      depth: 0,
      overrideAccess: true,
    })
    await payload.updateGlobal({
      slug: 'site-settings',
      data: {
        canonicalOriginsBySite: {
          ...((settings.canonicalOriginsBySite as Record<string, unknown> | null) ?? {}),
          [siteId]: 'http://localhost',
        },
        adminExperience: {
          ...(settings.adminExperience ?? {}),
          optionalCapabilities: {
            ...(settings.adminExperience?.optionalCapabilities ?? {}),
            commerceCheckout: true,
          },
        },
      },
      overrideAccess: true,
    })
    process.env.COMMERCE_LOCAL_TEST_CHECKOUT_ENABLED = 'true'
    process.env.COMMERCE_GUEST_ORDER_SECRET = 'integration-guest-order-secret-long-enough-32chars'
    // localTestCheckoutEnabled requires BOTH commerce test secrets at
    // 32+ chars, or the route falls back to stripe-test and refuses.
    process.env.COMMERCE_TEST_WEBHOOK_SECRET = 'integration-test-webhook-secret-long-enough-32'
    const merchant = await payload.create({
      collection: 'merchant-connections',
      data: {
        site: siteId,
        label: `HARD-06 donation merchant ${suffix}`,
        providerKey: 'deterministic-test',
        merchantCountry: 'US',
        status: 'active',
      },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'payment-method-capabilities',
      data: {
        site: siteId,
        merchantConnection: merchant.id,
        providerKey: 'deterministic-test',
        railKey: `hard06-card-${suffix}`,
        family: 'card',
        flow: 'hosted',
        merchantCountries: ['US'],
        buyerCountries: ['US'],
        presentmentCurrencies: ['USD'],
        settlementCurrencies: ['USD'],
        enabled: true,
        health: 'healthy',
      },
      overrideAccess: true,
    })
    const campaign = await payload.create({
      collection: 'donation-campaigns',
      data: {
        site: siteId,
        campaignKey: `hard06-donation-${suffix}`,
        version: 1,
        title: 'HARD-06 giving',
        purpose: 'Verify the donation dedupe DB backstop.',
        allowedAmounts: ['500'],
        currency: 'USD',
        recurrence: ['one-time'],
        privacyDefault: 'anonymous',
        disclosures: ['No tax status or deductibility is represented.'],
        lifecycle: 'draft',
      },
      overrideAccess: true,
    })
    await payload.update({
      collection: 'donation-campaigns',
      id: campaign.id,
      data: { lifecycle: 'active' },
      overrideAccess: true,
    })
    const response = await createDonationCheckout(
      new Request('http://localhost/api/commerce/donations/intent', {
        method: 'POST',
        headers: {
          host: 'localhost',
          'content-type': 'application/json',
          'idempotency-key': `hard06-donation-${suffix}`,
        },
        body: JSON.stringify({
          campaignId: campaign.id,
          currency: 'USD',
          amountMinor: '500',
          recurrence: 'one-time',
          recognition: 'anonymous',
          email: `donor-${suffix}@example.test`,
        }),
      }),
    )
    expect(response.status).toBe(201)
    const checkout = await response.json()
    const paymentIntentId = String(checkout.paymentIntentId)
    // The provider truth the task lane would normally establish first:
    // the intent is paid, so settled evidence may snapshot a donation.
    await payload.update({
      collection: 'payment-intents',
      id: paymentIntentId,
      data: { state: 'paid' },
      overrideAccess: true,
    })
    const now = new Date().toISOString()
    const evidence = {
      providerKey: 'deterministic-test',
      providerEventId: `hard06-settle-${suffix}`,
      paymentIntentId,
      state: 'settled' as const,
      occurredAt: now,
      verifiedAt: now,
      amountMinor: '500',
      currency: 'USD',
      evidence: {},
    }
    const results = await Promise.all([
      ingestDonationEvidence(payload as never, evidence),
      ingestDonationEvidence(payload as never, evidence),
    ])
    const donations = await payload.find({
      collection: 'donations',
      where: { paymentIntent: { equals: paymentIntentId } },
      overrideAccess: true,
    })
    expect(donations.docs).toHaveLength(1)
    const donationId = String(donations.docs[0].id)
    const outcomes = results.map((result) => result.outcome).sort()
    expect(outcomes).toEqual(['settled', 'settled'])
    for (const result of results)
      if ('donationId' in result && result.donationId)
        expect(String(result.donationId)).toBe(donationId)
    // The unique index itself is present and unique.
    const indexes = await (
      payload.db as unknown as {
        pool: { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> }
      }
    ).pool.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'donations' AND indexname = 'donations_payment_intent_unique_idx'`,
    )
    expect(indexes.rows).toHaveLength(1)
    expect(String(indexes.rows[0].indexdef)).toContain('UNIQUE')
  }, 60_000)
})
