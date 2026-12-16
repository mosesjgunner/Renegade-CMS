import type { Metadata } from 'next'
import config from '@payload-config'
import { getPayload } from 'payload'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import Link from 'next/link'

import { catalogOriginForSite, catalogSiteForHost } from '@/modules/commerce/site-scope'
import { loadPublishedHub, type LoadedHub } from '@/modules/social/link-hub'

/**
 * ACQ-01C — the branded link-in-bio hub (charter §6.1), served at
 * `/links` on the customer’s own domain. No forced Renegade
 * branding; the hub is the site’s own page, rendered from its
 * `link-hubs`/`link-hub-tiles` rows by the hub service, which owns
 * the serving decision (published + public hub only, tiles inside
 * their windows, internal targets re-validated). A site without a
 * published hub answers 404 — a draft hub’s existence is not public
 * data. Share metadata is the hub’s own: untagged canonical URL,
 * Open Graph title/description, and the operator’s noindex choice.
 */
export const dynamic = 'force-dynamic'

async function loadHub(): Promise<{ hub: LoadedHub; origin: string } | null> {
  const payload = await getPayload({ config })
  const host = (await headers()).get('host')
  const siteId = await catalogSiteForHost(payload, host).catch(() => null)
  if (!siteId) return null
  const hub = await loadPublishedHub(payload, { siteId, path: '/links' }).catch(() => null)
  if (!hub) return null
  const origin = await catalogOriginForSite(payload, siteId).catch(() => '')
  return { hub, origin }
}

export async function generateMetadata(): Promise<Metadata> {
  const loaded = await loadHub()
  if (!loaded) return { title: 'Links', robots: { index: false, follow: false } }
  const { hub, origin } = loaded
  const canonical = origin ? `${origin}/links` : '/links'
  return {
    title: hub.title,
    description: hub.headerText ?? undefined,
    alternates: { canonical },
    robots: hub.seoNoIndex ? { index: false, follow: true } : undefined,
    openGraph: {
      title: hub.title,
      description: hub.headerText ?? undefined,
      url: canonical,
      type: 'website',
    },
    twitter: {
      card: 'summary',
      title: hub.title,
      description: hub.headerText ?? undefined,
    },
  }
}

export default async function LinksPage() {
  const loaded = await loadHub()
  if (!loaded) notFound()
  const { hub } = loaded
  return (
    <main className="mx-auto max-w-2xl p-8">
      <header className="mb-8 text-center">
        <h1 className="text-3xl font-semibold">{hub.title}</h1>
        {hub.headerText ? <p className="mt-2 text-base opacity-80">{hub.headerText}</p> : null}
      </header>
      {hub.primary ? (
        <p className="mb-6 text-center">
          <Link
            href={hub.primary.href}
            className="inline-block rounded-md border px-6 py-3 font-medium"
          >
            {hub.primary.label}
          </Link>
        </p>
      ) : null}
      {hub.tiles.length ? (
        <ul className="space-y-3">
          {hub.tiles.map((tile) => (
            <li key={tile.id}>
              {tile.external ? (
                <a
                  href={tile.href}
                  rel="noopener noreferrer"
                  className="block rounded-md border px-5 py-4 text-center"
                >
                  {tile.label}
                </a>
              ) : (
                <Link href={tile.href} className="block rounded-md border px-5 py-4 text-center">
                  {tile.label}
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-center opacity-70">Nothing here yet — check back soon.</p>
      )}
    </main>
  )
}
