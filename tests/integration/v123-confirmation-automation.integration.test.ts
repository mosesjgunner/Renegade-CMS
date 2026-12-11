import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import { expect, it } from 'vitest'

import { POST as confirm } from '../../src/app/(frontend)/api/subscribers/confirm/route'
import { audienceDigest } from '../../src/modules/audience/contracts'
import config from '../../src/payload.config'

it('runs only an approved same-site automation after confirmation, once', async () => {
  const payload = await getPayload({ config })
  const suffix = randomUUID()
  const createSite = (name: string) =>
    payload.create({
      collection: 'sites',
      data: {
        name,
        slug: `v123-${name}-${suffix}`,
        lifecycle: 'draft',
        communityRegistrationPolicy: 'disabled',
        commentReactionCodes: ['thumbs_up'],
      },
      overrideAccess: true,
    })
  const site = await createSite('local')
  const peer = await createSite('peer')
  const email = `v123-${suffix}@example.test`
  const tag = `welcome-${suffix}`
  const subscriber = await payload.create({
    collection: 'subscribers',
    data: { site: site.id, email, emailHash: audienceDigest(email), status: 'pending' },
    overrideAccess: true,
  })
  const definition = (siteId: string, name: string, approve: boolean) =>
    payload.create({
      collection: 'automation-definitions',
      data: {
        site: siteId,
        name: `${name}-${suffix}`,
        version: '1',
        status: 'active',
        trigger: { type: 'confirmed-subscription' },
        actions: [{ type: 'add-tag', tag }],
        requiresApproval: true,
        ...(approve ? { approvedAt: new Date().toISOString() } : {}),
        reentryPolicy: 'never',
      },
      overrideAccess: true,
    })
  const approved = await definition(site.id, 'approved', true)
  const unapproved = await definition(site.id, 'awaiting', false)
  const foreign = await definition(peer.id, 'foreign', true)

  // Begin at the confirmation link. Seed a pending token to avoid queuing a
  // confirmation email; the only configured automation effect is a local tag.
  const token = randomUUID()
  await payload.create({
    collection: 'subscriber-confirmation-tokens',
    data: {
      subscriber: subscriber.id,
      tokenHash: audienceDigest(token),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      locale: 'en',
      consentWording: 'Send me this newsletter.',
    },
    overrideAccess: true,
  })
  const submit = () =>
    confirm(
      new Request('http://localhost/api/subscribers/confirm', {
        method: 'POST',
        body: JSON.stringify({ token }),
      }),
    )
  const runs = () =>
    payload.find({
      collection: 'automation-runs',
      where: { definition: { in: [approved.id, unapproved.id, foreign.id] } },
      depth: 0,
      overrideAccess: true,
    })

  expect((await runs()).docs).toHaveLength(0)
  const confirmed = await submit()
  expect(confirmed.status).toBe(200)
  expect(await confirmed.json()).toEqual({ status: 'confirmed' })
  expect((await submit()).status).toBe(400)
  expect((await runs()).docs).toEqual([
    expect.objectContaining({ definition: approved.id, status: 'completed' }),
  ])

  const stored = await payload.findByID({
    collection: 'subscribers',
    id: subscriber.id,
    depth: 0,
    overrideAccess: true,
  })
  expect(stored.status).toBe('active')
  if (typeof stored.contact !== 'string') throw new Error('Expected linked contact ID')
  const tags = await payload.find({
    collection: 'contact-tags',
    where: { and: [{ site: { equals: site.id } }, { name: { equals: tag } }] },
    overrideAccess: true,
  })
  expect(tags.docs).toHaveLength(1)
  const taggings = await payload.find({
    collection: 'contact-taggings',
    where: { and: [{ contact: { equals: stored.contact } }, { tag: { equals: tags.docs[0].id } }] },
    depth: 0,
    overrideAccess: true,
  })
  expect(taggings.docs).toEqual([expect.objectContaining({ source: 'automation' })])
  const messages = await payload.find({
    collection: 'email-messages',
    where: { site: { in: [site.id, peer.id] } },
    limit: 1,
    overrideAccess: true,
  })
  expect(messages.docs).toHaveLength(0)
})
