import type { Payload, SanitizedConfig, Where } from 'payload'
import { getPayload } from 'payload'

import {
  RENEGADECMS_DEFAULT_DESCRIPTION,
  RENEGADECMS_DEFAULT_TITLE,
  RENEGADECMS_NAVIGATION,
  RENEGADECMS_ORIGIN,
  RENEGADECMS_SITE_NAME,
  RENEGADECMS_SITE_SLUG,
  buildRenegadeHomepageBlocks,
} from '../modules/public/renegadecms-home'

type Collection = Parameters<Payload['find']>[0]['collection']

type UpsertArgs = {
  collection: Collection
  data: Record<string, unknown>
  where: Where
}

/** Same idempotent upsert discipline as the canonical fixture seed. */
async function upsert(payload: Payload, { collection, data, where }: UpsertArgs) {
  if (payload.collections && !payload.collections[collection]) {
    return { id: 'seed-unregistered' }
  }
  const existing = await payload.find({
    collection,
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })

  if (existing.docs[0]) {
    return payload.update({
      collection,
      id: existing.docs[0].id,
      data,
      overrideAccess: true,
      context: { seeding: true, skipEnrollmentToken: true },
    })
  }

  return payload.create({
    collection,
    data,
    overrideAccess: true,
    context: { seeding: true, skipEnrollmentToken: true },
  })
}

/**
 * Materializes renegadecms.com — the product's own site — inside a
 * Renegade install (WEBSITES-01): site, brand, main publication, the
 * per-site canonical origin that routes the host to this site, and the
 * published homepage layout at path '/'. Content lives in
 * modules/public/renegadecms-home; this script only writes records.
 *
 * The site-settings global is an install-level record: this seed
 * merges this site's origin into canonicalOriginsBySite and leaves
 * every other site's entry untouched. Homepage selection is NOT set —
 * the root route's default mode resolves the published '/' layout for
 * the host's site, which keeps this honest on a multi-site install.
 */
export async function seedRenegadeSite(payload: Payload): Promise<void> {
  const site = await upsert(payload, {
    collection: 'sites',
    where: { slug: { equals: RENEGADECMS_SITE_SLUG } },
    data: {
      name: RENEGADECMS_SITE_NAME,
      slug: RENEGADECMS_SITE_SLUG,
      description:
        'The home of Renegade CMS — a Content Creator Operating System. This site runs on Renegade itself.',
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up', 'heart', 'insightful', 'applause'],
    },
  })

  const brand = await upsert(payload, {
    collection: 'brands',
    where: { and: [{ site: { equals: site.id } }, { name: { equals: 'Renegade' } }] },
    data: {
      site: site.id,
      name: 'Renegade',
      legalName: 'Renegade Party LLC',
      kind: 'organization',
      tagline: 'Your content. Your audience. Your business. Yours.',
      mission:
        'Give creators one sovereign home for their content, audience, and business — own the ground, never rent it.',
      audience: 'Creators with ideas and not much else, and the operations they grow into.',
      voice: 'Plain, direct, no policy-speak. Say what is true and what it costs.',
      vocabulary: ['own', 'sovereign', 'pack up and move', 'no rules, just right'],
      avoidedPhrases: ['synergy', 'leverage', 'ecosystem partner'],
      colors: { primary: '#191614', accent: '#b91c1c' },
      typography: { heading: 'system', body: 'system' },
    },
  })

  await upsert(payload, {
    collection: 'publications',
    where: { and: [{ site: { equals: site.id } }, { slug: { equals: 'main' } }] },
    data: {
      site: site.id,
      name: 'Renegade CMS',
      slug: 'main',
      canonicalBasePath: '/',
      status: 'active',
      visibility: 'public',
      brand: brand.id,
      capabilities: [
        { key: 'publication.content', status: 'enabled' },
        { key: 'publication.discussions', status: 'enabled' },
      ],
      navigation: RENEGADECMS_NAVIGATION,
      feeds: [{ kind: 'rss', path: '/feed.xml' }],
    },
  })

  const settings = (await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })) as unknown as Record<string, unknown>
  const existingOrigins =
    settings.canonicalOriginsBySite &&
    typeof settings.canonicalOriginsBySite === 'object' &&
    !Array.isArray(settings.canonicalOriginsBySite)
      ? (settings.canonicalOriginsBySite as Record<string, string>)
      : {}
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      siteName: RENEGADECMS_SITE_NAME,
      defaultTitle: RENEGADECMS_DEFAULT_TITLE,
      defaultDescription: RENEGADECMS_DEFAULT_DESCRIPTION,
      canonicalOriginsBySite: { ...existingOrigins, [String(site.id)]: RENEGADECMS_ORIGIN },
    },
    overrideAccess: true,
  })

  await upsert(payload, {
    collection: 'page-layouts',
    where: { and: [{ site: { equals: site.id } }, { path: { equals: '/' } }] },
    data: {
      site: site.id,
      name: 'Renegade CMS — Home',
      path: '/',
      themeId: 'neutral-starter',
      surface: 'page',
      slot: 'main',
      layoutVersion: 1,
      status: 'published',
      visibility: 'public',
      blocks: buildRenegadeHomepageBlocks(String(site.id)),
      unknownBlocks: [],
      revision: 1,
      seoTitle: RENEGADECMS_DEFAULT_TITLE,
      seoDescription: RENEGADECMS_DEFAULT_DESCRIPTION,
      seoCanonicalURL: `${RENEGADECMS_ORIGIN}/`,
    },
  })

  payload.logger.info('renegadecms.com site and homepage are ready.')
}

export const script = async (config: SanitizedConfig): Promise<void> => {
  let payload: Payload | undefined
  try {
    if (process.env.ALLOW_RENEGADE_SEED !== 'true') {
      throw new Error(
        'Renegade site seed is disabled. Set ALLOW_RENEGADE_SEED=true to materialize renegadecms.com in this install.',
      )
    }
    payload = await getPayload({ config })
    await seedRenegadeSite(payload)
    await payload.db.destroy?.()
  } catch (error) {
    console.error(error)
    await payload?.db.destroy?.().catch(() => undefined)
    // Payload's custom bin runner catches rejections and exits zero.
    process.exit(1)
  }
}
