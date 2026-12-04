/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * RC4-06 WS-1 — Graphics Studio product-surface journey on real
 * PostgreSQL + Sharp:
 *
 *   create (service) → readback (opens an edit session) → edit layers →
 *   save (session committed, source revision rebound) → reopen (readback
 *   equals the saved layers) → render (real PNG asset at template
 *   dimensions) → approve → exported asset exists with expected
 *   dimensions/format/checksum.
 *
 * Negatives: malformed layers denied by the hardened validator through
 * the update path; a rights-denied source is refused at create and at
 * layer-save; a cross-site readback is refused.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'

import config from '../../src/payload.config'
import { loadConfig, type AppConfig } from '../../src/modules/core/config'
import { seed } from '../../src/scripts/seed'
import { updateMediaMetadata, uploadMedia } from '../../src/modules/media/workflow'
import { mediaStorage } from '../../src/modules/media/storage'
import { createGraphicDerivative } from '../../src/modules/graphics/service'
import {
  getGraphicDocumentForUser,
  updateGraphicDocumentLayers,
} from '../../src/modules/graphics/documents'
import {
  approveGraphicDerivative,
  renderGraphicDerivative,
} from '../../src/modules/graphics/render'

let payload: Payload
let appConfig: AppConfig
let site: any
let publication: any
let user: any
let scope: { kind: 'site'; siteId: string }
let suffix: string

const findOne = async (collection: string, where: Record<string, unknown>) => {
  const result = (await payload.find({
    collection,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)) as { docs: any[] }
  return result.docs[0]
}

const pngBytes = async (r: number, g: number, b: number, w = 1200, h = 630) =>
  new Uint8Array(
    await sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } })
      .png()
      .toBuffer(),
  )

const uploadApprovedSource = async (title: string) => {
  const asset: any = await uploadMedia(payload, appConfig, {
    user,
    scope,
    title,
    originalFilename: `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`,
    bytes: await pngBytes(80, 60, 140),
  })
  await updateMediaMetadata(payload, user, {
    scope,
    mediaId: String(asset.id),
    rightsStatus: 'approved',
  })
  return asset
}

beforeAll(async () => {
  payload = await getPayload({ config })
  await seed(payload)
  appConfig = loadConfig()
  suffix = randomUUID().slice(0, 8)
  site = await findOne('sites', { slug: { equals: 'demo-publication' } })
  expect(site).toBeTruthy()
  publication = await findOne('publications', {
    and: [{ slug: { equals: 'main' } }, { site: { equals: site.id } }],
  })
  const member = await findOne('members', { email: { equals: 'river@example.test' } })
  expect(member).toBeTruthy()
  user = { role: 'owner', member: member.id, site: { id: site.id } }
  scope = { kind: 'site', siteId: String(site.id) }
})

afterAll(async () => {
  await payload?.db.destroy?.()
})

describe('RC4-06 Graphics Studio journey', () => {
  it('create → edit layers → save → reopen → render → approve → verified export', async () => {
    const source = await uploadApprovedSource(`RC406 Graphic Source ${suffix}`)
    const { document, derivative }: any = await createGraphicDerivative(payload, {
      title: `RC406 Social Graphic ${suffix}`,
      template: 'og',
      sourceMediaId: String(source.id),
      text: 'Original headline',
      actorId: String(user.member),
      scope: { site: String(site.id), publication: String(publication.id) },
    })

    // Reopen: readback returns the saved layers and opens an edit session.
    const opened = await getGraphicDocumentForUser(payload, user, {
      documentId: String(document.id),
      actorId: String(user.member),
    })
    expect(opened.document.layers).toHaveLength(1)
    expect(opened.derivative?.id).toBe(String(derivative.id))
    expect(opened.editSession.status).toBe('active')

    // Edit the text layer and save.
    const editedLayers = opened.document.layers.map((layer: any) => ({
      ...layer,
      recipe: {
        ...layer.recipe,
        edits: layer.recipe.edits.map((edit: any) =>
          edit.type === 'text' ? { ...edit, value: 'Edited headline RC406' } : edit,
        ),
      },
    }))
    const saved = await updateGraphicDocumentLayers(payload, user, {
      documentId: String(document.id),
      layers: editedLayers,
      actorId: String(user.member),
    })
    expect(saved.editSession?.status).toBe('committed')
    expect(saved.document.sourceRevision).not.toBe(opened.document.sourceRevision)
    expect(saved.document.sourceRevision).toMatch(/^sha256:/)
    const historyActions = saved.document.history.map((entry: any) => entry.action)
    expect(historyActions).toContain('graphic.layers-updated')

    // Reopen again: readback equals the saved layers exactly.
    const reopened = await getGraphicDocumentForUser(payload, user, {
      documentId: String(document.id),
      actorId: String(user.member),
    })
    expect(reopened.document.layers).toEqual(editedLayers)
    expect(reopened.document.sourceRevision).toBe(saved.document.sourceRevision)

    // Render: the edited text is what lands in the output asset.
    const rendered = await renderGraphicDerivative(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
    })
    expect(rendered.asset.kind).toBe('graphic')
    expect(rendered.asset.altText).toBe('Edited headline RC406')
    const outBytes = await mediaStorage(appConfig).get(String(rendered.asset.storageLocation))
    expect(outBytes).toBeTruthy()
    const outMeta = await sharp(Buffer.from(outBytes!)).metadata()
    expect(outMeta.format).toBe('png')
    expect(outMeta.width).toBe(1200)
    expect(outMeta.height).toBe(630)
    expect(rendered.asset.checksum).toMatch(/^sha256:/)

    // Approve and verify the exported asset through readback.
    const approved = await approveGraphicDerivative(payload, {
      derivativeId: String(derivative.id),
      actorId: String(user.member),
    })
    expect(approved.derivative.status).toBe('approved')
    const finalReadback = await getGraphicDocumentForUser(payload, user, {
      documentId: String(document.id),
      actorId: String(user.member),
    })
    expect(finalReadback.derivative?.status).toBe('approved')
    expect(finalReadback.output).toMatchObject({
      id: String(rendered.asset.id),
      width: 1200,
      height: 630,
      mimeType: 'image/png',
      checksum: rendered.asset.checksum,
    })
    expect(finalReadback.output?.downloadUrl).toBe(`/media/${String(rendered.asset.id)}`)
  })

  it('denies malformed layers through the update path', async () => {
    const source = await uploadApprovedSource(`RC406 Malformed Source ${suffix}`)
    const { document }: any = await createGraphicDerivative(payload, {
      title: `RC406 Malformed Graphic ${suffix}`,
      template: 'og',
      sourceMediaId: String(source.id),
      text: 'Fine',
      actorId: String(user.member),
      scope: { site: String(site.id), publication: String(publication.id) },
    })
    const malformed = [
      {
        id: 'template',
        name: 'og',
        opacity: 1,
        recipe: { version: 1, edits: [{ type: 'warp', value: 'x' }] },
      },
    ] as never
    await expect(
      updateGraphicDocumentLayers(payload, user, {
        documentId: String(document.id),
        layers: malformed,
        actorId: String(user.member),
      }),
    ).rejects.toThrow(/unknown edit type/)
    // The stored document is untouched by the denied save.
    const readback = await getGraphicDocumentForUser(payload, user, {
      documentId: String(document.id),
      actorId: String(user.member),
    })
    expect(readback.document.layers).toHaveLength(1)
    expect((readback.document.layers[0] as any).recipe.edits[0].value).toBe('Fine')
  })

  it('refuses a rights-denied source at create and at layer-save', async () => {
    const restricted: any = await uploadMedia(payload, appConfig, {
      user,
      scope,
      title: `RC406 Restricted Source ${suffix}`,
      bytes: await pngBytes(20, 20, 20),
    })
    await updateMediaMetadata(payload, user, {
      scope,
      mediaId: String(restricted.id),
      rightsStatus: 'pending',
    })
    await expect(
      createGraphicDerivative(payload, {
        title: `RC406 Blocked Graphic ${suffix}`,
        template: 'og',
        sourceMediaId: String(restricted.id),
        text: 'Nope',
        actorId: String(user.member),
        scope: { site: String(site.id), publication: String(publication.id) },
      }),
    ).rejects.toThrow(/not approved/i)

    // A source approved at create but restricted afterwards cannot be re-saved.
    const source = await uploadApprovedSource(`RC406 Lapsing Source ${suffix}`)
    const { document }: any = await createGraphicDerivative(payload, {
      title: `RC406 Lapsing Graphic ${suffix}`,
      template: 'og',
      sourceMediaId: String(source.id),
      text: 'Before lapse',
      actorId: String(user.member),
      scope: { site: String(site.id), publication: String(publication.id) },
    })
    await updateMediaMetadata(payload, user, {
      scope,
      mediaId: String(source.id),
      rightsStatus: 'pending',
    })
    const opened = await getGraphicDocumentForUser(payload, user, {
      documentId: String(document.id),
      actorId: String(user.member),
    })
    await expect(
      updateGraphicDocumentLayers(payload, user, {
        documentId: String(document.id),
        layers: opened.document.layers,
        actorId: String(user.member),
      }),
    ).rejects.toThrow(/rights/i)
  })

  it('refuses a cross-site readback', async () => {
    const source = await uploadApprovedSource(`RC406 Cross Site Source ${suffix}`)
    const { document }: any = await createGraphicDerivative(payload, {
      title: `RC406 Cross Site Graphic ${suffix}`,
      template: 'og',
      sourceMediaId: String(source.id),
      text: 'Scoped',
      actorId: String(user.member),
      scope: { site: String(site.id), publication: String(publication.id) },
    })
    await expect(
      getGraphicDocumentForUser(payload, user, {
        documentId: String(document.id),
        siteId: 'not-the-documents-site',
        actorId: String(user.member),
      }),
    ).rejects.toThrow(/cross-site/i)
  })
})
