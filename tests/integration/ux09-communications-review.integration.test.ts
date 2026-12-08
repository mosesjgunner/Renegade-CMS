import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'
import config from '@payload-config'
import { POST } from '@/app/(frontend)/api/admin/audience/campaign/route'
import { emailDeliveryTask } from '@/modules/audience/tasks'
import { localMailSinkReceipts, resetLocalMailSink } from '@/modules/email/delivery'
import { ensureRenegadePartyDemo } from '../helpers/renegadeparty-demo'

afterEach(() => {
  vi.unstubAllEnvs()
  resetLocalMailSink()
})

it('reviews a single test recipient, rejects changed content, and captures exactly one test in the local sink', async () => {
  vi.stubEnv('EMAIL_MODE', 'development')
  vi.stubEnv('EMAIL_AUDIENCE_PROVIDER', 'inherit')
  vi.stubEnv('EMAIL_AUDIENCE_FROM', 'newsletter@example.test')
  vi.stubEnv('EMAIL_FROM', 'newsletter@example.test')
  const payload = await getPayload({ config })
  const demo = await ensureRenegadePartyDemo(payload)
  const id = randomUUID()
  const subject = `[TEST] UX-09 ${id}`
  const recipient = `ux09-${id}@example.test`
  const request = {
    action: 'test-send',
    subject,
    recipientEmail: recipient,
    messageDesign: {
      version: 1,
      templateVersion: 'ux09',
      locale: 'en',
      tokens: {},
      plainTextStrategy: 'generated',
      personalization: { missingValue: 'fallback', fallbacks: {} },
      blocks: [
        { type: 'text', text: 'UX-09 test only.' },
        {
          type: 'legal',
          address: 'Fixture postal address',
          preferenceUrl: 'http://localhost:3000/subscribe/preferences',
        },
      ],
    },
  }
  const endpoint = `http://localhost:3000/api/admin/audience/campaign?siteId=${demo.siteId}`
  const post = (body: object) =>
    POST(
      new Request(endpoint, {
        method: 'POST',
        headers: { cookie: demo.cookieHeader, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const deliveryCount = () =>
    payload
      .count({
        collection: 'email-deliveries',
        where: { recipientEmail: { equals: recipient } },
        overrideAccess: true,
      })
      .then(({ totalDocs }) => totalDocs)

  const prepared = await post({ ...request, prepare: true })
  const review = await prepared.json()
  expect(review, JSON.stringify(review)).toMatchObject({
    transport: { mode: 'sink', from: 'newsletter@example.test' },
    paused: false,
  })
  expect(prepared.status).toBe(200)
  expect(await deliveryCount()).toBe(0)
  expect(
    (await post({ ...request, subject: 'Edited after review', reviewKey: review.reviewKey }))
      .status,
  ).toBe(409)
  expect(await deliveryCount()).toBe(0)
  const submitted = await post({ ...request, reviewKey: review.reviewKey, requestId: id })
  const receipt = await submitted.json()
  expect(receipt, JSON.stringify(receipt)).toMatchObject({
    status: 'queued',
    transport: { mode: 'sink' },
  })
  expect(submitted.status).toBe(200)
  expect((await post({ ...request, reviewKey: review.reviewKey, requestId: id })).ok).toBe(false)
  expect(await deliveryCount()).toBe(1)
  expect(localMailSinkReceipts()).toHaveLength(0)

  const run = emailDeliveryTask.handler
  if (typeof run !== 'function') throw new Error('Expected the local audience worker handler.')
  // Change the setting without ever selecting a real transport. Dispatch
  // must stop, not consume an attempt or change the reviewed route.
  vi.stubEnv('EMAIL_MODE', 'disabled')
  await run({ input: { deliveryId: receipt.deliveryId }, req: { payload } } as never)
  const waiting = await payload.findByID({ collection: 'email-deliveries', id: receipt.deliveryId })
  expect(waiting).toMatchObject({
    status: 'queued',
    outcome: { code: 'reviewed-transport-changed' },
  })
  expect(localMailSinkReceipts()).toHaveLength(0)
  vi.stubEnv('EMAIL_MODE', 'development')
  await payload.update({
    collection: 'email-deliveries',
    id: receipt.deliveryId,
    data: { nextAttemptAt: null },
  })
  await run({ input: { deliveryId: receipt.deliveryId }, req: { payload } } as never)
  expect(localMailSinkReceipts()).toEqual([expect.objectContaining({ to: recipient, subject })])
}, 60_000)
