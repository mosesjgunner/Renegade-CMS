import { randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import { expect, it } from 'vitest'

import { POST as confirm } from '../../src/app/(frontend)/api/subscribers/confirm/route'
import { audienceDigest } from '../../src/modules/audience/contracts'
import { triggerAutomations } from '../../src/modules/audience/automation-executor'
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

it('serializes competing dispatches without duplicate effects or cross-subject replay', async () => {
  const payload = await getPayload({ config })
  const suffix = randomUUID()
  const site = await payload.create({
    collection: 'sites',
    data: {
      name: 'Automation race',
      slug: 'automation-race-' + suffix,
      lifecycle: 'draft',
      communityRegistrationPolicy: 'disabled',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  const subscriber = (prefix: string) => {
    const email = prefix + '-' + suffix + '@example.test'
    return payload.create({
      collection: 'subscribers',
      data: {
        site: site.id,
        email,
        emailHash: audienceDigest(email),
        status: 'active',
        verifiedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
  }
  const [first, second] = await Promise.all([subscriber('one'), subscriber('two')])
  const definition = (name: string, trigger: string, reentryPolicy?: 'never') =>
    payload.create({
      collection: 'automation-definitions',
      data: {
        site: site.id,
        name: name + '-' + suffix,
        version: '1',
        status: 'active',
        trigger: { type: trigger },
        actions: [{ type: 'create-task', title: name + '-' + suffix }],
        requiresApproval: true,
        approvedAt: new Date().toISOString(),
        ...(reentryPolicy ? { reentryPolicy } : {}),
      },
      overrideAccess: true,
    })
  const connected = await definition('one-task', 'confirmed-subscription', 'never')
  const missingSource = await definition('disconnected', 'published-content')
  const event = 'subscriber:' + first.id
  const fire = (
    sourceEventId: string,
    subscriberId = first.id,
    triggerType = 'confirmed-subscription',
  ) => triggerAutomations(payload, { siteId: site.id, subscriberId, triggerType, sourceEventId })

  const events = [event, event, event + ':other', event + ':third']
  const race = await Promise.all(events.map((id) => fire(id)))
  const runIds = new Set(race.flat().map(({ runId }) => runId))
  expect(runIds.size).toBe(1)
  const runs = await payload.find({
    collection: 'automation-runs',
    where: { definition: { in: [connected.id, missingSource.id] } },
    depth: 0,
    overrideAccess: true,
  })
  expect(runs.docs).toEqual([
    expect.objectContaining({ definition: connected.id, status: 'completed' }),
  ])
  const storedRun = runs.docs[0]
  const winningEvent = events[race.findIndex((results) => results.length)]
  expect(winningEvent).toBeTruthy()
  expect(await fire(winningEvent!, second.id)).toEqual([])
  expect(await fire('publication-' + suffix, first.id, 'published-content')).toEqual([])
  expect((await fire(winningEvent!))[0]).toMatchObject({ runId: storedRun.id, status: 'completed' })
  const tasks = await payload.find({
    collection: 'workflow-items',
    where: { site: { equals: site.id }, title: { contains: suffix } },
    depth: 0,
    overrideAccess: true,
  })
  expect(tasks.docs).toEqual([expect.objectContaining({ title: 'one-task-' + suffix })])
  const deliveries = await payload.find({
    collection: 'email-deliveries',
    where: { subscriber: { in: [first.id, second.id] } },
    limit: 1,
    overrideAccess: true,
  })
  expect(deliveries.docs).toHaveLength(0)
})
