/* eslint-disable @typescript-eslint/no-explicit-any */
import { createElement } from 'react'
import type { Payload } from 'payload'

import { PublicLayout } from '../public/PublicLayout'
import { loadPublicForm } from '../audience/form-runtime'
import { starterDefinitions } from './definitions'
import { moduleOwningCollection, type InstallProfile } from './preflight'
import { getModuleBoundaryRecords } from '../module-registry'
import type { StarterId, StarterInstallStatus } from './contracts'

/**
 * SITE-02 PX-11 — post-install verification.
 *
 * Re-checks an installed starter and reports what was verified, per
 * item — never a bare boolean. Three families of checks:
 *
 * 1. Status: the starter reads as installed and the recorded counts
 *    cover everything its definition installs.
 * 2. Module-off recovery: if a collection the starter's content lives
 *    in is no longer registered (its module was turned off after
 *    install), the check fails with the recovery next action. The
 *    content itself is untouched in the database — the failure is
 *    named and recoverable, never silent (draft §8: "module-off
 *    recovery").
 * 3. Forms: every form the starter declares (SITE-02 PX-13) is
 *    present and resolves publicly for its own site through
 *    `loadPublicForm` — the audience runtime's own resolver — with
 *    the declared fields, and does not resolve for a foreign site.
 *    This is what makes a kit's "recorded lead" journey a verified
 *    claim rather than a rendered promise.
 * 4. Render: every installed page-surface layout is rendered
 *    through PublicLayout — the exact component the public [...path]
 *    route renders — and serialized. A throw, or any
 *    `data-unavailable-component` marker in the output, fails that
 *    layout by path. Template, pattern and global records are
 *    fragments and regions, not standalone pages: a template renders
 *    in the context of a page that uses it (rendered bare, its
 *    page-context blocks have nothing to read), so those records are
 *    verified by the count checks above and by preflight's per-block
 *    validation instead. Rendering every page is still stronger than
 *    the D5 catalog-listing spot-check (that discipline applies at
 *    listing time, PX-13).
 *
 * The caller supplies the status (service.ts computes it via
 * getStarterStatus) so this module never imports the service layer.
 */

export type StarterVerificationCheck = {
  id: string
  label: string
  ok: boolean
  detail: string
}

export type StarterVerificationReport = {
  starterId: StarterId
  siteId: string
  verified: boolean
  checks: StarterVerificationCheck[]
  failures: string[]
}

const moduleTitle = (id: string): string =>
  (getModuleBoundaryRecords() as Record<string, { title?: string }>)[id]?.title ?? id

export async function verifyStarterInstall(
  payload: Payload,
  input: {
    siteId: string
    starterId: StarterId
    status: StarterInstallStatus
    profile: InstallProfile
  },
): Promise<StarterVerificationReport> {
  const starter = starterDefinitions[input.starterId]
  if (!Object.hasOwn(starterDefinitions, input.starterId))
    throw new Error(`Unknown starter experience: ${input.starterId}`)
  const { status, profile } = input
  const registered = new Set(profile.registeredCollections)
  const checks: StarterVerificationCheck[] = []

  // 1. Status + counts.
  checks.push({
    id: 'status-installed',
    label: 'Starter reads as installed',
    ok: status.installed && status.starterId === input.starterId,
    detail: status.installed
      ? `Status reports "${input.starterId}" installed for this site.`
      : 'Status does not report this starter as installed on the site.',
  })
  const countChecks: Array<{
    id: string
    label: string
    actual: number
    expected: number
    collection?: string
  }> = [
    {
      id: 'count-pages',
      label: 'Pages present',
      actual: status.stats.pagesCount,
      expected: starter.pages.length,
      collection: 'content',
    },
    {
      id: 'count-articles',
      label: 'Articles present',
      actual: status.stats.articlesCount,
      expected: starter.articles.length,
      collection: 'content',
    },
    {
      id: 'count-templates',
      label: 'Templates present',
      actual: status.stats.templatesCount,
      expected: starter.templates.length,
      collection: 'page-layouts',
    },
    {
      id: 'count-patterns',
      label: 'Patterns present',
      actual: status.stats.patternsCount,
      expected: starter.patterns.length,
      collection: 'page-layouts',
    },
    {
      id: 'count-globals',
      label: 'Global regions present',
      actual: status.stats.globalsCount,
      expected: starter.globals.length,
      collection: 'page-layouts',
    },
  ]
  if (starter.products && starter.products.length > 0)
    countChecks.push({
      id: 'count-products',
      label: 'Products present',
      actual: status.stats.productsCount,
      expected: starter.products.length,
      collection: 'products',
    })
  if (starter.donationCampaign)
    countChecks.push({
      id: 'count-donations',
      label: 'Donation campaign present',
      actual: status.stats.donationsCount,
      expected: 1,
      collection: 'donation-campaigns',
    })
  for (const countCheck of countChecks) {
    // A count read from an unregistered collection is not a shortfall
    // in the content — it is the module-off state, reported by the
    // recovery check below with its next action. Skip the numeric
    // verdict here so the report names one cause, once.
    if (countCheck.collection && !registered.has(countCheck.collection)) continue
    checks.push({
      id: countCheck.id,
      label: countCheck.label,
      ok: countCheck.actual >= countCheck.expected,
      detail: `${countCheck.actual} of ${countCheck.expected} expected record(s) found.`,
    })
  }

  // 2. Module-off recovery: every collection the starter requires
  // must still be registered; otherwise name the module and the
  // recovery action.
  for (const slug of starter.requirements.requiredCollections) {
    if (registered.has(slug)) continue
    const owner = moduleOwningCollection(slug)
    checks.push({
      id: `recovery-${slug}`,
      label: `Recovery: "${slug}" reachable`,
      ok: false,
      detail: owner
        ? `The ${moduleTitle(owner)} module is off, so "${slug}" is not registered and this starter's content there cannot be served. The records themselves are untouched in the database. Next action: enable the ${moduleTitle(owner)} module (add "${owner}" to RENEGADE_MODULES) and restart — the content returns exactly as installed, no reinstall needed.`
        : `"${slug}" is not registered on this install, so part of this starter's content cannot be served. Next action: upgrade the application to a release that registers it.`,
    })
  }

  // 3. Forms resolve publicly — for this site only. Skipped when the
  // forms module is off: that state is the recovery check's story
  // (the starter declares the collections it needs), not a second
  // failure naming the same cause.
  if (starter.forms && starter.forms.length > 0 && registered.has('form-definitions')) {
    for (const formDef of starter.forms) {
      const found = await (payload as any).find({
        collection: 'form-definitions',
        where: {
          and: [{ site: { equals: input.siteId } }, { name: { equals: formDef.name } }],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      const record = found.docs[0]
      if (!record) {
        checks.push({
          id: `form-${formDef.ref}`,
          label: `Form "${formDef.title}" installed`,
          ok: false,
          detail: 'No form-definitions record with the declared name exists for this site.',
        })
        continue
      }
      const loaded = await loadPublicForm(payload, String(record.id), input.siteId).catch(
        () => null,
      )
      const foreign = await loadPublicForm(payload, String(record.id), 'another-site').catch(
        () => null,
      )
      const loadedKeys = (loaded?.snapshot.fields ?? []).map((field: any) => field.key)
      const declaredKeys = formDef.fields.map((field) => field.key)
      checks.push({
        id: `form-${formDef.ref}`,
        label: `Form "${formDef.title}" resolves publicly`,
        ok:
          loaded !== null &&
          foreign === null &&
          declaredKeys.every((key) => loadedKeys.includes(key)),
        detail:
          loaded === null
            ? 'The form record exists but the public runtime does not resolve it for its own site (not published, or its schema snapshot is missing).'
            : foreign !== null
              ? 'The form resolves for a foreign site — site scoping is broken.'
              : `Resolves with fields [${loadedKeys.join(', ')}] and does not resolve for a foreign site.`,
      })
    }
  }

  // 4. Render every installed page-surface layout through the public
  // component. Template/pattern/global records are fragments and
  // regions (see the module note): presence-verified above, not
  // rendered standalone.
  const layouts = await (payload as any).find({
    collection: 'page-layouts',
    where: { site: { equals: input.siteId } },
    limit: 500,
    depth: 0,
    overrideAccess: true,
  })
  const pageLayouts = (layouts.docs as Array<Record<string, any>>).filter(
    (doc) => doc.surface === 'page',
  )
  const expectedLayouts = starter.layouts.length
  let rendered = 0
  const renderFailures: string[] = []
  // react-dom/server loads through a bundler-ignored native import.
  // Next 16 (Turbopack) rejects react-dom/server anywhere in the app
  // module graph — under the react-server condition its build throws
  // by design ("react-dom/server is not supported in React Server
  // Components") — and that ban covers route handlers as well as
  // server components, so no static or bundled import of it can
  // survive `next build`. This verification runs in Node at runtime,
  // where the Node build of react-dom/server is the correct one and
  // the native import resolves it. Do not "simplify" this back into a
  // static import: that is exactly what broke the tranche-2 build.
  const { renderToStaticMarkup } = await import(
    /* webpackIgnore: true */ /* turbopackIgnore: true */ 'react-dom/server'
  )
  for (const doc of pageLayouts) {
    const path = String(doc.path ?? '')
    try {
      const html = renderToStaticMarkup(createElement(PublicLayout, { record: doc, path }))
      const unavailable = [...html.matchAll(/data-unavailable-component="([^"]+)"/g)].map(
        (match) => match[1],
      )
      if (unavailable.length > 0)
        renderFailures.push(
          `${path || doc.id}: renders unavailable section(s) for ${[...new Set(unavailable)].join(', ')}`,
        )
      else rendered += 1
    } catch (error) {
      renderFailures.push(
        `${path || doc.id}: does not render (${error instanceof Error ? error.message : 'render failed'})`,
      )
    }
  }
  checks.push({
    id: 'render-layouts',
    label: 'Installed pages render publicly',
    ok: renderFailures.length === 0 && rendered >= expectedLayouts,
    detail:
      renderFailures.length > 0
        ? renderFailures.join('; ')
        : `${rendered} page layout(s) rendered through the public layout component with no unavailable sections.`,
  })

  const failures = checks
    .filter((check) => !check.ok)
    .map((check) => `${check.label}: ${check.detail}`)
  return {
    starterId: input.starterId,
    siteId: input.siteId,
    verified: failures.length === 0,
    checks,
    failures,
  }
}
