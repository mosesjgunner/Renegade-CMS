import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { toString as qrToString } from 'qrcode'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { materializeLandingPreset, LANDING_PRESETS } from '@/modules/social/landing-presets'
import {
  createTrackedLink,
  setTrackedLinkStatus,
  TrackedLinkError,
  QR_CHANNEL,
} from '@/modules/social/tracked-links'

/**
 * ACQ-01C — the operator mount for first-party destinations
 * (charter §6): tracked-link creation/revocation, QR export, and
 * landing-preset materialization. Thin route over the ACQ-01C
 * services; authorization mirrors the workbench route (operator
 * grant required, scoped operators only their own sites). Nothing
 * here publishes anything: links resolve only what their stored row
 * says, QR codes encode the public `/go/<key>` URL on the request’s
 * own origin, and landing presets land as draft page layouts.
 *
 *   GET  ?siteId                     → the site’s links + presets
 *   POST { action: 'create',  siteId, targetPath, campaignId?, channel?, expiresAt? }
 *   POST { action: 'revoke' | 'retire' | 'reactivate', siteId, linkId }
 *   POST { action: 'qr',      siteId, targetPath, campaignId? }  → { key, svg }
 *   POST { action: 'landing', siteId, presetId, path, title }    → draft layout
 */

async function authorize(request: Request) {
  const payload = await getPayload({ config: configPromise })
  const auth = await payload.auth({ headers: request.headers })
  const grant = await resolveOperatorGrantContext(payload, auth?.user)
  if (!grant.authorized) return { error: 'Unauthorized.', status: 403 as const }
  return { payload, grant }
}

function siteForbidden(
  grant: Awaited<ReturnType<typeof resolveOperatorGrantContext>>,
  siteId: string,
) {
  return !grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)
}

function cookieSiteId(request: Request): string {
  const match = (request.headers.get('cookie') || '').match(/renegade-active-site=([^;]+)/)
  return match ? match[1].trim() : ''
}

function errorResponse(error: unknown) {
  if (error instanceof TrackedLinkError) {
    const status = error.code.endsWith('_NOT_FOUND') ? 404 : 400
    return NextResponse.json({ error: error.message, code: error.code }, { status })
  }
  return NextResponse.json(
    { error: error instanceof Error ? error.message : 'The links request failed.' },
    { status: 500 },
  )
}

export async function GET(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const { searchParams } = new URL(request.url)
    const siteId = searchParams.get('siteId') || cookieSiteId(request)
    if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    const links = await gate.payload.find({
      collection: 'acquisition-links',
      where: { site: { equals: siteId } },
      limit: 200,
      depth: 1,
      sort: '-createdAt',
      overrideAccess: true,
    })
    return NextResponse.json({
      links: links.docs.map((doc) => {
        const link = doc as unknown as Record<string, unknown>
        const campaign = link.campaign as Record<string, unknown> | string | null
        return {
          id: String(link.id),
          key: link.key,
          path: `/go/${String(link.key)}`,
          targetPath: link.targetPath,
          channel: link.channel ?? null,
          status: link.status,
          expiresAt: link.expiresAt ?? null,
          visitCount: link.visitCount ?? 0,
          lastVisitAt: link.lastVisitAt ?? null,
          campaignId:
            campaign && typeof campaign === 'object'
              ? String(campaign.id ?? '')
              : campaign
                ? String(campaign)
                : null,
          campaignKey:
            campaign && typeof campaign === 'object'
              ? ((campaign.acquisitionKey as string | null) ?? null)
              : null,
        }
      }),
      presets: LANDING_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
    })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function POST(request: Request) {
  try {
    const gate = await authorize(request)
    if ('error' in gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body.action !== 'string') {
      return NextResponse.json({ error: 'An action is required.' }, { status: 400 })
    }
    const siteId = typeof body.siteId === 'string' ? body.siteId : cookieSiteId(request)
    if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    if (siteForbidden(gate.grant, siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator access to this site.' },
        { status: 403 },
      )
    }
    const { payload } = gate
    if (body.action === 'create') {
      const created = await createTrackedLink(payload, {
        siteId,
        targetPath: String(body.targetPath ?? ''),
        campaignId: typeof body.campaignId === 'string' ? body.campaignId : null,
        channel: typeof body.channel === 'string' ? body.channel : null,
        expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
      })
      return NextResponse.json({ ...created, path: `/go/${created.key}` })
    }
    if (body.action === 'revoke' || body.action === 'retire' || body.action === 'reactivate') {
      const status =
        body.action === 'revoke' ? 'revoked' : body.action === 'retire' ? 'retired' : 'active'
      const updated = await setTrackedLinkStatus(payload, {
        siteId,
        linkId: String(body.linkId ?? ''),
        status,
      })
      return NextResponse.json(updated)
    }
    if (body.action === 'qr') {
      // One QR link per (site, campaign, target): re-asking returns
      // the same key so a printed code never silently changes.
      const targetPath = String(body.targetPath ?? '')
      const campaignId = typeof body.campaignId === 'string' ? body.campaignId : null
      const existing = await payload.find({
        collection: 'acquisition-links',
        where: {
          and: [
            { site: { equals: siteId } },
            { channel: { equals: QR_CHANNEL } },
            { targetPath: { equals: targetPath } },
            ...(campaignId ? [{ campaign: { equals: campaignId } }] : []),
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const existingDoc = existing.docs[0] as unknown as Record<string, unknown> | undefined
      const link = existingDoc
        ? { id: String(existingDoc.id), key: String(existingDoc.key) }
        : await createTrackedLink(payload, {
            siteId,
            targetPath,
            campaignId,
            channel: QR_CHANNEL,
          })
      const url = `${new URL(request.url).origin}/go/${link.key}`
      const svg = await qrToString(url, { type: 'svg', margin: 1, width: 256 })
      return NextResponse.json({ ...link, url, svg })
    }
    if (body.action === 'landing') {
      const created = await materializeLandingPreset(payload, {
        siteId,
        presetId: String(body.presetId ?? ''),
        path: String(body.path ?? ''),
        title: String(body.title ?? ''),
      })
      return NextResponse.json(created)
    }
    return NextResponse.json({ error: `Unknown action '${body.action}'.` }, { status: 400 })
  } catch (error) {
    return errorResponse(error)
  }
}
