/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SITE-02 PX-09 — the real lead journey, end to end.
 *
 * A lead-capture form on the canonical audience substrate (the same
 * form the `publisher.form` block renders and the EmbeddedForm island
 * submits to) is published for a site; a visitor submission lands,
 * replays idempotently, and the intake actions turn it into records
 * the site owner can see: a `contacts` row in `lead` status and an
 * open `workflow-items` task, with the submission's delivery state
 * journaled in `actionState` and its status advanced to `triaged`.
 * The spam path (honeypot) is rejected and the cross-site path never
 * resolves — the PX-09 §8 proofs at the level this repo's harness can
 * run them (browser journeys are NOT RUN; see the PX-09 RESULT).
 */
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config'
import { ensureRenegadePartyDemo, type DemoEnvironment } from '../helpers/renegadeparty-demo'
import { audienceDigest, type FormSchemaSnapshot } from '../../src/modules/audience/contracts'
import { loadPublicForm } from '../../src/modules/audience/form-runtime'
import { runFormActions, submitPublicForm } from '../../src/modules/audience/service'

describe('SITE-02 PX-09 — real lead journey (canonical forms -> owner-visible lead)', () => {
  let payload: Payload
  let demo: DemoEnvironment
  let siteId: string
  const suffix = randomUUID().slice(0, 8)

  const snapshot: FormSchemaSnapshot = {
    version: 1,
    locale: 'en',
    consentText: 'I agree to be contacted about my enquiry.',
    consentRevision: '2026.1',
    fields: [
      { key: 'name', type: 'text', label: 'Your name', required: true },
      { key: 'email', type: 'email', label: 'Email', required: true },
      { key: 'message', type: 'textarea', label: 'How can we help?', required: false },
      { key: 'consent', type: 'checkbox', label: 'Consent', required: true },
    ],
  } as FormSchemaSnapshot

  beforeAll(async () => {
    payload = await getPayload({ config })
    demo = await ensureRenegadePartyDemo(payload)
    siteId = demo.siteId
  })

  it('publishes a lead form, takes the submission once, and lands the lead for the owner', async () => {
    const formDef = (await payload.create({
      collection: 'form-definitions',
      data: {
        site: siteId,
        name: `PX-09 Lead Capture ${suffix}`,
        title: 'Talk to us',
        template: 'contact',
        publicPath: `/forms/px09-lead-${suffix}`,
        visibility: 'public',
        settings: { allowedEmbedOrigins: ['http://localhost:3000'] },
        actions: [
          { type: 'create-contact', emailField: 'email', nameField: 'name' },
          { type: 'create-task', title: 'Follow up the new lead' },
        ],
      },
      overrideAccess: true,
    } as never)) as any

    const formSchema = (await payload.create({
      collection: 'form-schemas',
      data: {
        site: siteId,
        form: formDef.id,
        version: 1,
        state: 'published',
        locale: 'en',
        consentText: snapshot.consentText,
        consentRevision: snapshot.consentRevision,
        schema: snapshot,
      },
      overrideAccess: true,
    } as never)) as any

    await payload.update({
      collection: 'form-definitions',
      id: formDef.id,
      data: { activeSchema: formSchema.id },
      overrideAccess: true,
    } as never)

    // The block's resolver path: the form resolves for its own site
    // and never for a foreign one.
    const loaded = await loadPublicForm(payload, String(formDef.id), siteId)
    expect(loaded).not.toBeNull()
    expect(await loadPublicForm(payload, String(formDef.id), 'another-site')).toBeNull()

    // The visitor submits (the island's contract: values + key).
    const leadEmail = `lead-${suffix}@example.test`
    const key = `px09-lead-key-${suffix}`
    const submitted = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: { name: 'Pat Lead', email: leadEmail, message: 'Need a quote', consent: true },
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: key,
    })
    expect(submitted.errors).toBeUndefined()
    expect(submitted.submission).toBeDefined()

    // A double submit (same key, same answers) replays — one record.
    const replay = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: { name: 'Pat Lead', email: leadEmail, message: 'Need a quote', consent: true },
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: key,
    })
    expect(replay.replay).toBe(true)
    expect(replay.submission.id).toBe(submitted.submission.id)
    const submissions = await payload.find({
      collection: 'form-submissions',
      where: { form: { equals: formDef.id } },
      limit: 10,
      overrideAccess: true,
    } as never)
    expect(submissions.docs).toHaveLength(1)

    // Validation is real: a malformed email is refused with errors.
    const invalid = await submitPublicForm(payload, {
      formId: formDef.id,
      schema: loaded!.snapshot,
      values: { name: 'Pat', email: 'not-an-email', consent: true },
      siteId,
      ipDigest: audienceDigest('127.0.0.1'),
      idempotencyKey: `px09-lead-invalid-${suffix}`,
    })
    expect(invalid.errors?.email).toBeDefined()
    expect(invalid.submission).toBeUndefined()

    // The honeypot path is rejected outright (the endpoint answers
    // 422; the service refuses to persist anything).
    await expect(
      submitPublicForm(payload, {
        formId: formDef.id,
        schema: loaded!.snapshot,
        values: { name: 'Bot', email: `bot-${suffix}@spam.test`, consent: true },
        siteId,
        ipDigest: audienceDigest('198.51.100.9'),
        honeypot: 'http://spam.example.test',
        idempotencyKey: `px09-lead-spam-${suffix}`,
      }),
    ).rejects.toThrow(/rejected/)

    // The intake actions run: the lead lands where the owner sees it.
    const states = await runFormActions(payload, {
      submission: submitted.submission,
      form: loaded!.form as never,
      schema: loaded!.snapshot as never,
    })
    expect(states).toHaveLength(2)
    expect(states.every((state) => state.status === 'completed')).toBe(true)

    const contacts = await payload.find({
      collection: 'contacts',
      where: {
        and: [{ site: { equals: siteId } }, { email: { equals: leadEmail } }],
      },
      limit: 1,
      overrideAccess: true,
    } as never)
    expect(contacts.docs).toHaveLength(1)
    expect((contacts.docs[0] as any).status).toBe('lead')
    expect((contacts.docs[0] as any).displayName).toBe('Pat Lead')

    const tasks = await payload.find({
      collection: 'workflow-items',
      where: { type: { equals: 'form-intake' } },
      limit: 50,
      overrideAccess: true,
    } as never)
    const task = (tasks.docs as any[]).find((doc) =>
      (doc.sourceReferences ?? []).some(
        (ref: any) => ref.collection === 'form-submissions' && ref.id === submitted.submission.id,
      ),
    )
    expect(task).toBeDefined()
    expect(task.status).toBe('open')

    // Delivery state is journaled on the submission itself: the owner
    // sees both actions completed and the status advanced to triaged.
    const stored = (await payload.findByID({
      collection: 'form-submissions',
      id: submitted.submission.id,
      overrideAccess: true,
    } as never)) as any
    expect(stored.status).toBe('triaged')
    expect(Array.isArray(stored.actionState)).toBe(true)
    expect((stored.actionState as any[]).every((state) => state.status === 'completed')).toBe(true)
  })
})
