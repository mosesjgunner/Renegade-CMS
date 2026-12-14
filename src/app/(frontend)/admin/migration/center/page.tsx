import config from '@payload-config'
import { getPayload } from 'payload'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'

import MigrationCenter from '@/modules/admin/MigrationCenter'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Migration Center',
  robots: { index: false, follow: false },
}

export default async function MigrationCenterPage() {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: await headers() })
  if (!['owner', 'administrator', 'staff'].includes(String(auth.user?.role))) notFound()
  const grant = await resolveOperatorGrantContext(payload, auth.user)
  if (!grant.authorized) notFound()
  const sites = await payload.find({
    collection: 'sites',
    where: { id: { in: grant.authorizedSiteIds } },
    limit: 100,
    depth: 0,
    overrideAccess: true,
  })
  return (
    <MigrationCenter
      sites={sites.docs.map((site) => ({ id: String(site.id), name: String(site.name) }))}
    />
  )
}
