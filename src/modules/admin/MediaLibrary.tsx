import type { AdminViewServerProps } from 'payload'
import { loadConfig } from '../core/config'
import { checkOperatorSiteAccess } from '../operations/operator-grants'
import { MediaCommandCenter } from './MediaCommandCenter'
import { MediaLibraryClient } from './MediaLibraryClient'

export default async function MediaLibrary({ initPageResult, searchParams }: AdminViewServerProps) {
  const { payload, user: operator } = initPageResult.req
  const user = operator as { site?: { id?: string } } | undefined
  // Site selection is deliberately explicit; a staff user without a scoped site cannot upload into an accidental tenant.
  let siteId = String(user?.site?.id ?? '')

  if (searchParams) {
    const resolvedParams = (await searchParams) as Record<string, string | string[] | undefined>
    const paramSite = resolvedParams?.siteId
    if (typeof paramSite === 'string') {
      siteId = paramSite
    }
  }

  if (!siteId) {
    try {
      const activeSites = await payload.find({
        collection: 'sites',
        where: { lifecycle: { equals: 'active' } },
        limit: 1,
        depth: 0,
        overrideAccess: false,
        user: operator,
      })
      if (activeSites.docs[0]) {
        siteId = String(activeSites.docs[0].id)
      }
    } catch {
      // Ignored if sites query fails
    }
  }

  const site =
    siteId && (await checkOperatorSiteAccess(payload, operator, siteId))
      ? await payload
          .findByID({
            collection: 'sites',
            id: siteId,
            depth: 0,
            overrideAccess: false,
            user: operator,
          })
          .catch(() => null)
      : null

  return (
    <main>
      {site ? (
        <>
          {/* GUI-06A: assets first — the library leads; processing
              diagnostics follow as context instead of leading the page. */}
          <section aria-label="Media Assets Management">
            <MediaLibraryClient
              key={siteId}
              siteId={siteId}
              siteName={site.name}
              maxUploadBytes={loadConfig().storage.maxUploadBytes}
            />
          </section>
          <div className="mt-8 border-t pt-8">
            <MediaCommandCenter siteId={siteId} />
          </div>
        </>
      ) : (
        <p role="alert">Select a site from your publisher context before managing media.</p>
      )}
    </main>
  )
}
