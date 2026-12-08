import ThemeCenter from './ThemeCenter'
import Link from 'next/link'
import type { AdminViewServerProps } from 'payload'

import { CapabilityLifecycleService } from '../core/capabilities'
import { loadConfig } from '../core/config'
import { probeAudioEngine } from '../media/ffmpeg'
import AudioEngineFixButton from './AudioEngineFixButton'
import { migrations } from '../../migrations'
import { buildOperationsDiagnostics, isOperator } from '../operations/diagnostics'
import { capabilityPresentationState, operationalOverview } from './progressive-disclosure'

const capabilityRoutes: Record<string, { label: string; href: string; description: string }> = {
  'core.publishing': {
    label: 'Core publishing',
    href: '/admin/collections/content',
    description: 'Local public reading and publishing foundations.',
  },
  'editorial.workflow': {
    label: 'Editorial workflow',
    href: '/admin/collections/content',
    description: 'Draft, review, revision, and release workflow.',
  },
  'media.processing': {
    label: 'Advanced media',
    href: '/admin/collections/media-derivatives',
    description: 'Derivatives, DAM workflow, and processing.',
  },
  'social.distribution': {
    label: 'Social scheduling',
    href: '/admin/collections/social-accounts',
    description: 'Connected accounts, drafts, and publishing queue.',
  },
  'audience.transactional-email': {
    label: 'Audience delivery',
    href: '/admin/collections/subscribers',
    description: 'Subscribers and email delivery operations.',
  },
  'commerce.checkout': {
    label: 'Commerce & POS',
    href: '/admin/collections/products',
    description: 'Products, payments, orders, and point of sale.',
  },
  'analytics.reporting': {
    label: 'Advanced analytics',
    href: '/admin/collections/analytics-rollups',
    description: 'Analytics rollups, goals, and reports.',
  },
  'experiences.experiments': {
    label: 'Experiments',
    href: '/admin/collections/experiments',
    description: 'Controlled experiences and analysis.',
  },
  'quality.scanning': {
    label: 'Quality Center',
    href: '/admin/collections/quality-scans',
    description: 'Policies, scans, issues, and waivers.',
  },
  'networking.federation': {
    label: 'Experimental network',
    href: '/admin/collections/network-relationships',
    description:
      'Local signing, outbox, and failure diagnostics. Remote interoperability is deferred for RC.',
  },
}

const statusClass = (status: string) =>
  status === 'healthy' ? 'success' : status === 'degraded' ? 'warning' : 'neutral'

/** Supported Payload custom view; authorization remains collection/global access. */
export default async function CapabilityCenter({ initPageResult }: AdminViewServerProps) {
  const req = initPageResult.req
  if (!isOperator(req.user)) {
    return (
      <main className="gutter--left gutter--right">
        <h1>Capability Center</h1>
        <p>Owner access is required.</p>
      </main>
    )
  }

  const config = loadConfig()
  const audioEngine = await probeAudioEngine()
  const audioEngineSource =
    audioEngine.ffmpeg.source === 'bundled'
      ? 'bundled with Renegade'
      : audioEngine.ffmpeg.source === 'env'
        ? 'from a server setting'
        : audioEngine.ffmpeg.source === 'explicit'
          ? 'from a custom path'
          : 'installed on the server'
  const diagnostics = await buildOperationsDiagnostics(req.payload, config, {
    expectedMigrations: migrations.map((migration) => migration.name),
  })
  const settings = (await req.payload.findGlobal({ slug: 'site-settings', req, depth: 0 })) as {
    adminExperience?: {
      optionalCapabilities?: {
        mediaProcessing?: boolean
        socialDistribution?: boolean
        transactionalEmail?: boolean
        commerceCheckout?: boolean
        analyticsReporting?: boolean
        experiments?: boolean
        qualityScanning?: boolean
      }
    }
  }
  const configured = settings.adminExperience?.optionalCapabilities
  const enabled: Record<string, boolean> = {
    'media.processing': configured?.mediaProcessing ?? false,
    'social.distribution': configured?.socialDistribution ?? false,
    'audience.transactional-email': configured?.transactionalEmail ?? false,
    'commerce.checkout': configured?.commerceCheckout ?? false,
    'analytics.reporting': configured?.analyticsReporting ?? false,
    'experiences.experiments': configured?.experiments ?? false,
    'quality.scanning': configured?.qualityScanning ?? false,
    'networking.federation': config.networking.enabled,
  }
  const capabilities = new CapabilityLifecycleService({
    profile: config.deploymentProfile,
    coreVersion: config.version,
    schemaVersion: '1.0.0',
    evidence: Object.fromEntries(
      diagnostics.capabilities.map((item) => [
        item.key,
        { enabled: enabled[item.key] ?? item.required },
      ]),
    ),
    workers: Object.fromEntries(
      diagnostics.capabilities
        .filter((item) => item.reason?.code === 'worker_unavailable')
        .map((item) => [item.key, 'unavailable']),
    ),
  }).read()

  return (
    <main className="gutter--left gutter--right" style={{ maxWidth: 1180, margin: '0 auto' }}>
      <h1>Capability Center</h1>
      <ThemeCenter />
      <p>
        Core publishing stays focused. Optional systems remain installed and can be enabled here
        without removing their records.
      </p>
      <p>
        <Link href="/admin/globals/site-settings">Configure optional capabilities</Link> ·{' '}
        <Link href="#operational-overview">Operational overview</Link>
      </p>
      <section style={{ marginTop: 28 }}>
        <h2>Runtime identity</h2>
        <p>
          Application {diagnostics.version.app} · Schema{' '}
          {diagnostics.version.schemaVersion ?? 'unknown'} · Build{' '}
          {diagnostics.version.buildSha ?? 'not supplied'} · Profile{' '}
          {diagnostics.version.deploymentProfile ?? 'unknown'}
        </p>
        <p>
          Migrations: {diagnostics.migrations.status} ({diagnostics.migrations.applied}/
          {diagnostics.migrations.expected}) · Worker: {diagnostics.worker.status}
        </p>
      </section>
      <section style={{ marginTop: 28 }}>
        <h2>Capability readiness</h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: 16,
          }}
        >
          {capabilities
            .filter((item) => !item.required)
            .map((capability) => {
              const item = capabilityRoutes[capability.key]
              if (!item) return null
              const state = capabilityPresentationState(capability)
              return (
                <article key={capability.key} className="card" style={{ padding: 16 }}>
                  <h3>{item.label}</h3>
                  <p>{item.description}</p>
                  <p>
                    {capability.requiresExternalProvider ? 'External provider required. ' : ''}
                    {capability.requiresWorker ? 'Worker-backed. ' : ''}
                  </p>
                  <p>
                    <strong className={`status ${statusClass(state)}`}>{state}</strong>
                  </p>
                  <p>
                    {state === 'disabled' ? (
                      <Link href="/admin/globals/site-settings">Enable or configure</Link>
                    ) : (
                      <Link href={item.href}>Open {item.label}</Link>
                    )}
                  </p>
                  {capability.reason ? <small>{capability.reason.detail}</small> : null}
                </article>
              )
            })}
        </div>
      </section>
      <section style={{ marginTop: 32 }}>
        <h2>Discovery and optional connections</h2>
        <p>
          <strong>Local publishing:</strong> No external AI provider, graph database, or remote
          federation is required to publish.
        </p>
        <ul>
          <li>
            <Link href="/admin/indexing">Indexing Center</Link>: inspect indexing status and the
            next correction for affected content. Indexing is not a ranking guarantee.
          </li>
          <li>
            <Link href="/admin/ai">AI proposals</Link>: preview what a selected provider receives,
            then review its suggestion separately from applying it.
          </li>
          <li>
            <Link href="/connections">Connections</Link>: see required setup and recorded
            verification. A saved connection is not proof of live behavior.
          </li>
          <li>
            <Link href="/api/graphql-playground">GraphQL playground (developer tool)</Link>: explore
            the API when the playground is enabled. It does not change API permissions.
          </li>
        </ul>
        <p>
          Graph connections such as Neo4j are optional. Federation signing and outbox diagnostics
          are local; remote interoperability is not verified here.
        </p>
      </section>
      <section style={{ marginTop: 32 }}>
        <h2>Further optional tools</h2>
        <p>
          These remain available to authorized operators and are intentionally outside everyday
          publishing navigation.
        </p>
        <p>
          <Link href="/admin/collections/content-releases">Coordinated releases</Link> ·{' '}
          <Link href="/admin/calendar">Interactive calendar</Link> ·{' '}
          <span aria-disabled="true">
            Enterprise identity (federation requires configured signing; remote interoperability
            unverified)
          </span>{' '}
          · <Link href="/connections">Connections, AI & providers</Link>
        </p>
      </section>
      <section style={{ marginTop: 32 }} id="operational-overview">
        <h2>Operational overview</h2>
        <p>Safe status only; credentials and provider secrets are never displayed.</p>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: 12,
          }}
        >
          {operationalOverview(diagnostics).map(([label, status]) => (
            <div key={label} className="card" style={{ padding: 14 }}>
              <strong>{label}</strong>
              <br />
              <span className={`status ${statusClass(status)}`}>{status}</span>
            </div>
          ))}
          <div className="card" style={{ padding: 14 }}>
            <strong>Audio engine</strong>
            <br />
            {audioEngine.status === 'ready' ? (
              <span className={`status ${statusClass('healthy')}`}>
                Ready — ffmpeg {audioEngine.ffmpeg.version ?? 'unknown version'} (
                {audioEngineSource})
              </span>
            ) : (
              <>
                <span className={`status ${statusClass('degraded')}`}>Not set up yet</span>
                <p>
                  Podcast recording, rendering and live streaming need the audio engine (ffmpeg).
                </p>
                <AudioEngineFixButton />
              </>
            )}
          </div>
        </div>
      </section>
    </main>
  )
}
