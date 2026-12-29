/* eslint-disable @typescript-eslint/no-explicit-any */
// EXTENSION-PRO A10: existing features fit — real-database evidence.
//
// Disposable PostgreSQL only (database name must end
// *_release_acceptance; the suite skips without A10_PG_URL). The
// database must already be migrated (npm run db:migrate with
// RENEGADE_MODULES=all), per the A00 disposable-cluster recipe.
//
// Phases are separate processes (a module profile is read once at
// boot, so a "restart" here is a real new process), sharing one
// database, run in this order:
//
//   profiles — boot side of the baseline comparison. Run three times:
//       RENEGADE_MODULES=                      (floor)
//       RENEGADE_MODULES=commerce,newsletter   (selected)
//       RENEGADE_MODULES=all                   (all)
//     Each run asserts the boot registration counts for its profile
//     against the A00 baseline + the named EXTENSION-PRO deltas.
//
//   apply — no Payload boot: the A05 operator apply job (real file
//     store + deployment effects) applies the profile {events} to
//     A10_PROFILE_FILE. This is the shared control that turns the
//     events feature on for the setup phase — not an env var.
//
//   setup — RENEGADE_MODULES= (empty) and
//     RENEGADE_MODULE_PROFILE_FILE=<A10_PROFILE_FILE>: the events
//     collections register from the applied profile file alone; a
//     site is provisioned with the installer's own helper and a real
//     event is created and read back through the collection's public
//     read access.
//
//   disabled — floor boot (no profile file): the events collections
//     are unregistered again (missing optional collections), while
//     the event row is still in the database — disable deletes
//     nothing.
//
//   sources — RENEGADE_MODULES=sources: the sources module alone
//     (no dependencies) registers and performs its real operation:
//     create a citation source and read it back.
import { readFile } from 'node:fs/promises'

import { getPayload, type Payload } from 'payload'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { loadConfig } from '../../src/modules/core/config'
import {
  createDeploymentApplyEffects,
  createFileProfileStore,
  runModuleApplyJob,
} from '../../src/modules/module-apply'
import { registeredPayloadDomains } from '../../src/modules/payload-domains'
import { provisionOnboardingSite } from '../../src/modules/operations/onboarding'

const pgUrl = process.env.A10_PG_URL
const phase = process.env.A10_PHASE ?? 'profiles'
const profileFile = process.env.A10_PROFILE_FILE ?? '/tmp/a10-module-profile.json'
const EVENT_SLUG = 'a10-fit-probe'

const onboardingInput = (slug: string, name: string) => ({
  name,
  slug,
  description: 'A10 disposable-install fixture site.',
  primaryUrl: `http://${slug}.localhost:3000`,
  locale: 'en',
  timezone: 'America/Chicago',
  themeId: 'neutral-starter',
  starterType: 'blank-minimal' as const,
  featureProfile: 'Lean' as const,
  optionalConnections: [] as never[],
  starterContent: false,
})

describe.skipIf(!pgUrl)(`A10 fit on a real install (phase: ${phase})`, () => {
  let payload: Payload | undefined

  beforeAll(async () => {
    if (!pgUrl!.endsWith('_release_acceptance'))
      throw new Error('A10_PG_URL must name a dedicated *_release_acceptance database.')
    if (phase === 'apply') return
    payload = await getPayload({ config })
  }, 180_000)

  afterAll(async () => {
    await payload?.destroy().catch(() => undefined)
  }, 60_000)

  it('profiles: boot counts match the A00 baseline plus the named EXTENSION-PRO deltas', () => {
    if (phase !== 'profiles') return
    const profile = process.env.RENEGADE_MODULES ?? ''
    // A00 boot baseline: floor 92/2/30, selected 131/2/39, all
    // 289/3/63 (collections/globals/tasks). Since A00, the only
    // registration growth is EXTENSION-PRO's own, all claimed by the
    // integrations module: A07 +2 collections, A08 +2 collections
    // +2 tasks, A09 +5 collections +1 task. Floor and selected are
    // therefore unchanged; all is 298/3/66.
    const expected: Record<string, { collections: number; globals: number; tasks: number }> = {
      '': { collections: 92, globals: 2, tasks: 30 },
      'commerce,newsletter': { collections: 131, globals: 2, tasks: 39 },
      all: { collections: 298, globals: 3, tasks: 66 },
    }
    const want = expected[profile]
    if (!want)
      throw new Error(`profiles phase: unexpected RENEGADE_MODULES=${JSON.stringify(profile)}`)
    const cfg = payload!.config as any
    expect(Object.keys(payload!.collections).length).toBe(want.collections)
    expect(cfg.globals.length).toBe(want.globals)
    expect(cfg.jobs.tasks.length).toBe(want.tasks)
    if (profile === '') {
      // Missing optional collections at floor: module claims are not
      // registered, and the extension services fail closed there
      // (proven in A02/A09); registration absence is asserted here.
      for (const slug of ['events', 'subscribers', 'extension-records', 'extension-commerce-facts'])
        expect((payload!.collections as Record<string, unknown>)[slug]).toBeUndefined()
    }
    if (profile === 'all') {
      for (const slug of ['events', 'subscribers', 'extension-records', 'extension-commerce-facts'])
        expect((payload!.collections as Record<string, unknown>)[slug]).toBeDefined()
    }
  })

  it('apply: the operator apply job applies the events profile through the shared controls', async () => {
    if (phase !== 'apply') return
    const full = registeredPayloadDomains(
      loadConfig({
        DATABASE_URL: pgUrl!,
        PAYLOAD_SECRET: process.env.PAYLOAD_SECRET ?? '',
        APP_URL: process.env.APP_URL ?? 'http://localhost:3000',
      } as never),
    )
    const record = await runModuleApplyJob({
      full,
      store: createFileProfileStore(profileFile),
      effects: createDeploymentApplyEffects({ profilePath: profileFile, full }),
      requestedRaw: 'events',
      actor: { id: 'a10-operator', isOperator: true },
    })
    expect(record.status).toBe('applied')
    expect(record.after).toEqual(['events'])
    const written = JSON.parse(await readFile(profileFile, 'utf8'))
    expect(written.modules).toEqual(['events'])
    const marker = JSON.parse(await readFile(`${profileFile}.restart-requested.json`, 'utf8'))
    expect(marker.modules).toEqual(['events'])
  })

  it('setup: events register from the applied profile file and a real event is created and publicly read', async () => {
    if (phase !== 'setup') return
    expect(process.env.RENEGADE_MODULES ?? '').toBe('')
    expect(payload!.collections['events']).toBeDefined()
    expect(payload!.collections['calendar-entries']).toBeDefined()
    // Neighbouring modules stay off: the profile file named events
    // alone (its closure is empty), so subscribers remain absent.
    expect(payload!.collections['subscribers']).toBeUndefined()

    const alpha = await provisionOnboardingSite(
      payload as never,
      'owner-a10-events@example.com',
      onboardingInput('a10-events', 'A10 Events'),
    )
    const site = String((alpha as any).site.id)

    const event = (await payload!.create({
      collection: 'events',
      data: {
        site,
        title: 'A10 Fit Probe Event',
        slug: EVENT_SLUG,
        canonicalPath: `/events/${EVENT_SLUG}`,
        summary: 'Created by the EXTENSION-PRO A10 fit proof.',
        status: 'published',
        visibility: 'public',
        removeFromDiscovery: false,
        startsAt: '2027-03-07T15:00:00.000Z',
        endsAt: '2027-03-07T16:00:00.000Z',
        timeZone: 'America/Chicago',
        attendanceMode: 'virtual',
        onlineUrl: 'https://meet.example.test/a10',
      },
      overrideAccess: true,
    } as never)) as any
    expect(event.id).toBeTruthy()
    expect(event.canonicalPath).toBe(`/events/${EVENT_SLUG}`)

    // The collection's own read access is public; an unauthenticated,
    // access-checked read (no override) finds the published event.
    const found = await payload!.find({
      collection: 'events',
      where: { slug: { equals: EVENT_SLUG } },
      overrideAccess: false,
    } as never)
    expect(found.docs).toHaveLength(1)
  })

  it('disabled: floor boot unregisters events while the data row survives', async () => {
    if (phase !== 'disabled') return
    expect(payload!.collections['events']).toBeUndefined()
    const client = new Client({ connectionString: pgUrl })
    await client.connect()
    try {
      const result = await client.query('select count(*)::int as n from events where slug = $1', [
        EVENT_SLUG,
      ])
      expect(result.rows[0].n).toBe(1)
    } finally {
      await client.end()
    }
  })

  it('sources: the sources module alone performs its real operation', async () => {
    if (phase !== 'sources') return
    expect(payload!.collections['sources']).toBeDefined()
    expect(payload!.collections['events']).toBeUndefined()

    const alpha = await provisionOnboardingSite(
      payload as never,
      'owner-a10-sources@example.com',
      onboardingInput('a10-sources', 'A10 Sources'),
    )
    const site = String((alpha as any).site.id)

    const source = (await payload!.create({
      collection: 'sources',
      data: {
        site,
        title: 'A10 Fit Probe Source',
        url: 'https://example.test/a10-fit-probe-source',
        sourceType: 'article',
        publisher: 'Example Test Press',
      },
      overrideAccess: true,
    } as never)) as any
    expect(source.id).toBeTruthy()

    const found = await payload!.find({
      collection: 'sources',
      where: { url: { equals: 'https://example.test/a10-fit-probe-source' } },
      overrideAccess: true,
    } as never)
    expect(found.docs).toHaveLength(1)
    expect((found.docs[0] as any).title).toBe('A10 Fit Probe Source')
  })
})
