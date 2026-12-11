import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveTheme } from '@/modules/presentation/registry'
import { requestTheme } from '@/modules/presentation/request-theme'
import { resolveRedirectSite } from '@/modules/operations/redirect-site'

const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'Studio overview requires staff access.' }, { status: 403 })
  }
  const siteId = await resolveRedirectSite(payload, auth.user, request)
  if (!siteId) {
    return NextResponse.json({ error: 'Site access denied.' }, { status: 403 })
  }

  const site = await payload
    .findByID({
      collection: 'sites',
      id: siteId,
      depth: 0,
      overrideAccess: false,
      user: auth.user,
    })
    .catch(() => null)

  const result = await payload.find({
    collection: 'page-layouts',
    where: { site: { equals: siteId } },
    limit: 500,
    overrideAccess: false,
    user: auth.user,
  } as never)

  const rawDocs = result.docs as unknown as Array<Record<string, unknown>>
  const pages = rawDocs
    .filter((d) => d.surface === 'page' || !d.surface)
    .map((d) => ({
      id: String(d.id),
      name: typeof d.name === 'string' ? d.name : undefined,
      path: String(d.path),
      status: d.status,
      revision: Number(d.revision ?? 1),
      publishedRevision: d.publishedRevision,
      themeId: String(d.themeId),
      templateId: typeof d.templateId === 'string' ? d.templateId : undefined,
      templateMode: d.templateMode,
      templateVersion: d.templateVersion,
    }))

  const templateDocs = rawDocs.filter((d) => d.surface === 'template')
  const templates = templateDocs.map((d) => {
    const templateId = String(d.id)
    const usageCount = pages.filter((p) => p.templateId === templateId).length
    return {
      id: templateId,
      name: typeof d.name === 'string' ? d.name : 'Untitled template',
      path: String(d.path),
      status: d.status,
      revision: Number(d.revision ?? 1),
      isRetired: d.isRetired === true,
      category: typeof d.category === 'string' ? d.category : 'General',
      usageCount,
    }
  })

  const globals = rawDocs
    .filter((d) => d.surface === 'global')
    .map((d) => ({
      id: String(d.id),
      name: typeof d.name === 'string' ? d.name : `Global ${d.slot}`,
      slot: d.slot ?? 'header',
      status: d.status,
      revision: Number(d.revision ?? 1),
      publishedRevision: d.publishedRevision,
    }))

  const patterns = rawDocs
    .filter((d) => d.surface === 'pattern')
    .map((d) => ({
      id: String(d.id),
      name: typeof d.name === 'string' ? d.name : 'Pattern',
      category: typeof d.category === 'string' ? d.category : 'Sections',
      revision: Number(d.revision ?? 1),
    }))

  const siteSettings = (await payload
    .findGlobal({
      slug: 'site-settings',
      overrideAccess: true,
    } as never)
    .catch(() => null)) as unknown as Record<string, unknown> | null

  const themeId = String(siteSettings?.themeId ?? 'neutral-starter')
  const theme = resolveTheme(themeId)

  // The site package's derived responsive policy (preflight-derived
  // from the installed package on every read — never trusted from
  // stored state), so the builder canvas applies style overrides
  // under the same policy the public path publishes with (SITE-02
  // PX-06, closing the PX-02 filed-forward item). Absent theme state
  // is a null policy, not an error: the canvas keeps its default.
  const themeConfiguration = await requestTheme(payload, siteId).catch(() => null)

  return NextResponse.json({
    site: site ? { id: String(site.id), name: site.name, visibility: site.visibility } : null,
    responsivePolicy: themeConfiguration?.responsivePolicy ?? null,
    pages,
    templates,
    globals,
    patterns,
    activeTheme: {
      id: theme.id,
      label: theme.label,
      version: theme.version,
    },
    previewPresets: [
      { id: 'desktop', label: 'Desktop', width: 1280 },
      { id: 'tablet', label: 'Tablet', width: 768 },
      { id: 'mobile', label: 'Mobile', width: 375 },
    ],
  })
}
