import { optionalPublicExportTasks } from './modules/provenance/ipfs/task'
import { configureEditorialLocks } from './modules/editorial/document-locks'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor, RelationshipFeature } from '@payloadcms/richtext-lexical'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'

import { loadConfig } from './modules/core/config'
import { restoreValidationFieldErrorsHook } from './modules/core/validation-error-response'
import {
  applyCoreGlobalGroups,
  applyProgressiveDisclosure,
} from './modules/admin/progressive-disclosure'
import { jobsQueueAdmissionHook } from './modules/operations/job-admission'
import { registeredPayloadDomains } from './modules/payload-domains'
import { gatePayloadRegistrations } from './modules/module-registry'
import { resolveEnabledModules } from './modules/module-profile-file'
import { seed } from './scripts/seed'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const config = loadConfig()
// Register the lean floor by default; optional modules are switched on via
// RENEGADE_MODULES. See src/modules/module-registry.ts for the full contract.
// EXTENSION-PRO A05: managed deployments may instead stage the profile in
// the file named by RENEGADE_MODULE_PROFILE_FILE (written by the operator
// apply job); an explicit RENEGADE_MODULES still wins. See
// src/modules/module-profile-file.ts for the precedence rules.
const enabledModules = resolveEnabledModules(process.env)
const domainRegistrations = gatePayloadRegistrations(registeredPayloadDomains(config), {
  enabled: enabledModules,
  allowUnsafeCollectionCount: process.env.RENEGADE_ALLOW_UNSAFE_COLLECTION_COUNT === 'true',
})
const users = domainRegistrations.collections.find(({ slug }) => slug === 'users')

if (!users) throw new Error('Identity domain must register the users collection')

export default buildConfig({
  // Disposable acceptance fixtures must not emit third-party telemetry.
  telemetry: process.env.ALLOW_FIXTURE_SEED !== 'true',
  admin: {
    user: users.slug,
    importMap: { baseDir: dirname },
    components: {
      // RC2-DEBT-23: annotates the stock chrome with the semantics it
      // omits (nav aria-current, field-error alerts / aria-invalid).
      providers: ['./modules/admin/AdminA11yBridge'],
      beforeNavLinks: ['./modules/admin/PublishingLinks', './modules/admin/CapabilityCenterLink'],
      views: {
        dashboard: { Component: './modules/admin/PublisherDashboard', path: '/' },
        designSystem: { Component: './modules/admin/DesignSystemShowcase', path: '/design-system' },
        capabilities: { Component: './modules/admin/CapabilityCenter', path: '/capabilities' },
        security: { Component: './modules/admin/SecurityCenter', path: '/security' },
        posts: { Component: './modules/admin/PublishingCenter', path: '/posts' },
        pages: { Component: './modules/admin/PublishingCenter', path: '/pages' },
        history: { Component: './modules/admin/RevisionHistoryAdmin', path: '/history' },
        navigation: { Component: './modules/admin/NavigationCenter', path: '/navigation' },
        mediaLibrary: { Component: './modules/admin/MediaLibrary', path: '/media-library' },
        indexing: { Component: './modules/admin/IndexingCenter', path: '/indexing' },
        redirects: { Component: './modules/admin/RedirectManager', path: '/redirects' },
        // RC2-DEBT-07: the rendered-quality surface persists into the
        // quality module's collections, so the view registers only when
        // that module is enabled — on the lean floor the route answers
        // a clean 503 instead (see the discovery audit route).
        ...(enabledModules.has('quality')
          ? {
              renderedQuality: {
                Component: './modules/admin/RenderedQualityCenter',
                path: '/rendered-quality',
              },
              // SITE-03 CX-03: the launch control center reads the
              // quality module's findings store, so it registers under
              // the same gate; its API routes answer 503 without it.
              launchControl: {
                Component: './modules/admin/LaunchControlCenter',
                path: '/launch-control',
              },
            }
          : {}),
        // V1-UX-01: no Payload views are registered for /workflow,
        // /releases, /email-composer, /audience or /telemetry. Those
        // five paths are served by the (frontend)/admin/* pages, which
        // render the same components (EditorialWorkflowCenter,
        // ReleaseCenter, EmailComposer, AudienceCommandCenter,
        // TelemetryCommandCenter) inside the operator shell; the view
        // registrations were unreachable duplicates (UX-01 shell
        // experiment, docs/v1/ux/evidence/UX-01/raw/shell-experiment.json).
        moderation: { Component: './modules/admin/CommunityModerationCenter', path: '/moderation' },
      },
    },
  },
  bin: [
    { key: 'seed', scriptPath: path.resolve(dirname, 'scripts/seed.ts') },
    {
      key: 'recover-installation',
      scriptPath: path.resolve(dirname, 'scripts/recover-installation.ts'),
    },
    {
      key: 'mint-bootstrap',
      scriptPath: path.resolve(dirname, 'scripts/mint-bootstrap.ts'),
    },
    {
      key: 'seed-renegadecms',
      scriptPath: path.resolve(dirname, 'scripts/seed-renegadecms.ts'),
    },
  ],
  // RC3-03 / F1: Payload's error formatter drops per-field validation
  // data in this build's module graph; restore it at the afterError
  // seam so the admin can render errors at the field (see the module).
  hooks: { afterError: [restoreValidationFieldErrorsHook] },
  collections: applyProgressiveDisclosure(domainRegistrations.collections),
  globals: applyCoreGlobalGroups(domainRegistrations.globals),
  db: postgresAdapter({
    idType: 'uuid',
    migrationDir: path.resolve(dirname, 'migrations'),
    // HARD-11 / HC-95: explicit pool bounds from validated config,
    // never library defaults (the previous connectionString-only pool
    // waited forever for a connection on a saturated/dead database).
    // statement_timeout is passed only when an operator opted in
    // (> 0); by default statement execution is not time-boxed.
    pool: {
      connectionString: config.databaseUrl,
      max: config.database.poolMax,
      connectionTimeoutMillis: config.database.poolConnectionTimeoutMs,
      idleTimeoutMillis: config.database.poolIdleTimeoutMs,
      ...(config.database.statementTimeoutMs > 0
        ? { statement_timeout: config.database.statementTimeoutMs }
        : {}),
    },
    push: false,
  }),
  cors: [config.appUrl],
  csrf: [config.appUrl],
  editor: lexicalEditor({
    // Default Lexical supplies headings, paragraphs, links, lists and quotes.
    // This explicit allow-list is the safe inline-reference contract for PUB-02.
    features: ({ defaultFeatures }) => [
      ...defaultFeatures,
      RelationshipFeature({ enabledCollections: ['media-assets', 'content'] }),
    ],
  }),
  endpoints: [],
  jobs: {
    access: {
      cancel: ({ req }) => req.user?.role === 'owner',
      queue: ({ req }) => req.user?.role === 'owner',
      run: ({ req }) => req.user?.role === 'owner',
    },
    deleteJobOnComplete: false,
    enableConcurrencyControl: true,
    // Admission note (HARD-07 F7-8 + CARP-02): Payload 3.90.2 only
    // routes jobs.queue / job updates through the jobs collection's
    // hooks when jobs.runHooks is set, but enabling runHooks in this
    // tree breaks the runner (claimed jobs never complete — the
    // existing operations-jobs integration suite fails 2/3 with
    // runHooks alone, no custom hook involved). runHooks therefore
    // stays OFF. The F7-8 admission hook below is the seam for direct
    // collection creates of payload-jobs; the jobs.queue path is
    // guarded by CARP-02's atomic wrapper (`queueJobGuarded` in
    // job-admission.ts), which every production enqueue callsite
    // routes through.
    jobsCollectionOverrides: ({ defaultJobsCollection }) => ({
      ...defaultJobsCollection,
      admin: {
        ...defaultJobsCollection.admin,
        group: 'System',
        hidden: true,
      },
      hooks: {
        ...defaultJobsCollection.hooks,
        beforeChange: [
          ...(defaultJobsCollection.hooks?.beforeChange ?? []),
          // HARD-07 F7-8: per-queue admission caps on direct
          // payload-jobs creates (the jobs.queue path is guarded by
          // the CARP-02 wrapper — see job-admission.ts).
          jobsQueueAdmissionHook,
        ],
      },
    }),
    processingOrder: 'createdAt',
    tasks: [...domainRegistrations.tasks, ...optionalPublicExportTasks()],
  },
  onInit: async (payload) => {
    configureEditorialLocks(payload)
    if (process.env.SEED_ON_INIT === 'true') await seed(payload)
  },
  secret: config.payloadSecret,
  serverURL: config.appUrl,
  // autoGenerate is off so a floor/default build never rewrites the committed
  // full-set payload-types.ts to the gated subset. Types are (re)generated
  // explicitly via `npm run generate:types`, which forces RENEGADE_MODULES=all
  // so the checked-in types always describe every collection in the codebase.
  typescript: { autoGenerate: false, outputFile: path.resolve(dirname, 'payload-types.ts') },
})
