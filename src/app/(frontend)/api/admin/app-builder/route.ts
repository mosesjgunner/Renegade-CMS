import config from '@payload-config'
import { renderAppleSourceKit } from '@/modules/app-builder/ios-template'
import { draftSubmissionPacket } from '@/modules/app-builder/submission-desk'
import {
  readSubmissionPacket,
  saveSubmissionPacket,
} from '@/modules/app-builder/submission-packets'
import { renderAndroidBuildProject } from '@/modules/app-builder/android-offline-build'
import {
  SigningProfileWriteFields,
  readSigningProfiles,
  writeSigningProfile,
} from '@/modules/app-builder/signing-profiles'
import { requireAdminSession } from '@/modules/operations/passkey-auth'
import { loadConfig } from '@/modules/core/config'
import {
  issueBuildAuthority,
  buildScopeForSession,
  authorizeBuildScope,
} from '@/modules/app-builder/build-authority'
import {
  AppBuildArtifacts,
  privateBuildArtifactStorage,
} from '@/modules/app-builder/build-artifacts'
import {
  configuredAppBuildIntents,
  nativeRunnerSupported,
} from '@/modules/app-builder/build-worker'
import { getPayload, type Payload } from 'payload'
import { renderAndroidSourceKit } from '@/modules/app-builder/app-source-kit'
import { loadGovernedAppBrandBytes } from '@/modules/app-builder/app-brand-assets'
import { Resolver } from 'node:dns/promises'
import { z } from 'zod'
import { parseEnabledModules } from '@/modules/module-registry'
import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import { resolveSiteSettings } from '@/modules/core/site-settings'
import { readBoundedText } from '@/modules/core/external-boundary'
import { samePublicOrigin } from '@/modules/public/site-scope'
import { readThemeState, themePool } from '@/modules/presentation/lifecycle'
import {
  configureCommunityTerms,
  readCommunityTerms,
  CommunityTermsText,
} from '@/modules/community/terms'
import { CommunityError } from '@/modules/community/service'
import {
  StaffDashboardGrantInput,
  readStaffDashboardGrant,
  setStaffDashboardGrant,
} from '@/modules/app-builder/native-staff-dashboard'
import { tokenDefaults } from '@/modules/presentation/tokens'
import { mediaRightsIssue } from '@/modules/media/workflow'
import {
  AppSettingsError,
  AppSettingsWriteSchema,
  domainProofHost,
  issueAppDomainChallenge,
  issuePreviewPair,
  redeemPreviewPair,
  readAppSettings,
  saveAppSettings,
  validateSettingsDraft,
  verifyAppDomainChallenge,
  type AppSettingsPool,
  type ImageReceipt,
  type SettingsScope,
} from '@/modules/app-builder/settings'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
const id = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : value && typeof value === 'object' && 'id' in value
      ? String(value.id)
      : ''
const uuid = z.string().uuid()
const audienceSchema = z.enum(['reader', 'staff'])
const buildSelection = {
  siteId: uuid,
  audience: audienceSchema,
  revision: z.number().int().positive(),
}
const operation = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('submission-packet'),
    ...buildSelection,
    platform: z.enum(['android', 'ios']),
    idempotencyKey: uuid,
  }),
  z.strictObject({
    action: z.literal('signing-profile'),
    ...buildSelection,
    ...SigningProfileWriteFields,
  }),
  z.strictObject({
    action: z.literal('build-review'),
    ...buildSelection,
    target: z.enum(['android', 'ios']),
    output: z.enum(['apk', 'aab', 'ipa', 'ios-simulator']),
    idempotencyKey: uuid,
  }),
  z.strictObject({
    action: z.literal('build-execute'),
    ...buildSelection,
    intentId: uuid,
    intentDigest: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: uuid,
  }),
  z.strictObject({ action: z.literal('build-cancel'), ...buildSelection, runId: uuid }),
  z.strictObject({ action: z.literal('build-ticket'), ...buildSelection, runId: uuid }),
  z.strictObject({
    action: z.enum(['build-download', 'build-revoke-ticket']),
    ...buildSelection,
    runId: uuid,
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  z.strictObject({
    action: z.literal('staff-dashboard-grant'),
    siteId: uuid,
    input: StaffDashboardGrantInput,
  }),
  z.strictObject({
    action: z.literal('community-terms'),
    siteId: uuid,
    expectedVersion: z.number().int().nonnegative(),
    idempotencyKey: uuid,
    text: CommunityTermsText,
  }),
  z.strictObject({ action: z.literal('save'), siteId: uuid, input: AppSettingsWriteSchema }),
  z.strictObject({ action: z.literal('challenge'), siteId: uuid }),
  z.strictObject({ action: z.literal('verify-domain'), siteId: uuid }),
  z.strictObject({ action: z.literal('pair-preview'), siteId: uuid, audience: audienceSchema }),
  z.strictObject({ action: z.literal('redeem-preview'), siteId: uuid, token: z.string().max(64) }),
  z.strictObject({
    action: z.enum(['export', 'export-source', 'export-apple-source']),
    siteId: uuid,
    audience: audienceSchema,
    revision: z.number().int().positive(),
  }),
])
const hide = () => new AppSettingsError('app:not-found', 404, 'App settings are unavailable.')
function enabled() {
  return parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder')
}

async function access(payload: Payload, request: Request, selected?: string) {
  if (!enabled()) throw hide()
  const { user } = await payload.auth({ headers: request.headers })
  if (!user || !['owner', 'administrator'].includes(user.role)) throw hide()
  const grant = await resolveOperatorGrantContext(payload, user)
  if (!grant.authorized || grant.authorizedSiteIds.length === 0) throw hide()
  const sites = await payload.find({
    collection: 'sites',
    where: { and: [{ id: { in: grant.authorizedSiteIds } }, { lifecycle: { equals: 'active' } }] },
    limit: 100,
    depth: 0,
    overrideAccess: false,
    user,
  })
  const active =
    sites.docs.find((site) => String(site.id) === selected) ?? (!selected ? sites.docs[0] : null)
  if (!active) throw hide()
  const siteId = String(active.id)
  const settings = await resolveSiteSettings(payload, { includeTheme: false })
  const candidate = settings.canonicalOriginsBySite[siteId]
  const host = domainProofHost(candidate)
  // Exact explicit per-site mapping only. Global fallback and duplicate host
  // assignments cannot serve as proof of an app's origin.
  const canonicalOrigin =
    host &&
    Object.values(settings.canonicalOriginsBySite).filter(
      (origin) => domainProofHost(origin) === host,
    ).length === 1
      ? candidate
      : null
  const scope: SettingsScope = {
    siteId,
    actorId: String(user.id),
    canRead: true,
    canWrite: user.role === 'owner',
    enabled: true,
    canonicalOrigin,
  }
  return {
    scope,
    active,
    sites: sites.docs.map(({ id, name }) => ({ id: String(id), name })),
    settings,
    user,
  }
}
function pool(payload: Payload) {
  return (payload.db as unknown as { pool: AppSettingsPool }).pool
}
async function imageReceipt(
  payload: Payload,
  actor: Awaited<ReturnType<typeof access>>,
  mediaId: string,
): Promise<ImageReceipt | null> {
  const { scope, user } = actor
  const asset = await payload
    .findByID({ collection: 'media-assets', id: mediaId, depth: 0, overrideAccess: false, user })
    .catch(() => null)
  if (
    !asset ||
    id(asset.site) !== scope.siteId ||
    !['image', 'cover', 'thumbnail', 'graphic'].includes(asset.kind) ||
    !id(asset.originalBlob) ||
    asset.rightsStatus !== 'approved' ||
    mediaRightsIssue({
      rightsStatus: asset.rightsStatus ?? undefined,
      rightsExpiresAt: asset.rightsExpiresAt,
      embargoUntil: asset.embargoUntil,
    }) ||
    asset.originalExportAllowed !== true ||
    asset.retentionMode === 'tombstone' ||
    asset.retentionMode === 'archive' ||
    Boolean(asset.tombstoneLabel)
  )
    return null
  const original = await payload
    .findByID({
      collection: 'media-blobs',
      id: id(asset.originalBlob),
      depth: 0,
      overrideAccess: false,
      user,
    })
    .catch(() => null)
  if (
    !original ||
    id(original.site) !== scope.siteId ||
    original.state !== 'ready' ||
    original.checksum !== asset.checksum
  )
    return null
  return {
    mediaId: String(asset.id),
    siteId: scope.siteId,
    // DAM stores canonical SHA-256 as sha256:<hex>; AppSpec carries the bare digest.
    sha256: original.checksum.replace(/^sha256:/, ''),
    approved: true,
    exportAllowed: true,
    mimeType: original.mimeType,
    width: asset.width ?? 0,
    height: asset.height ?? 0,
  }
}
async function sourceBrandBytes(
  payload: Payload,
  actor: Awaited<ReturnType<typeof access>>,
  expected: { mediaId: string; sha256: string },
) {
  const current = await imageReceipt(payload, actor, expected.mediaId)
  if (!current || current.sha256 !== expected.sha256)
    throw new AppSettingsError('app:conflict', 409, 'Brand asset changed. Review and save again.')
  return loadGovernedAppBrandBytes(payload, actor.scope.siteId, actor.user, expected)
}
function errorResponse(error: unknown) {
  if (error instanceof AppSettingsError || error instanceof CommunityError)
    return json({ error: error.message, code: error.code }, error.status)
  return json(
    { error: 'App settings could not be loaded or saved. Retry after checking your connection.' },
    503,
  )
}
async function ownerBuildSession(
  payload: Payload,
  request: Request,
  actor: Awaited<ReturnType<typeof access>>,
) {
  if (!actor.scope.canWrite) throw hide()
  const admin = await requireAdminSession(
    payload,
    loadConfig().payloadSecret,
    request.headers,
  ).catch(() => null)
  if (!admin || admin.id !== actor.scope.actorId) throw hide()
  return { actorId: admin.id, sessionId: admin.sessionId }
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url)
    const selected = url.searchParams.get('site') ?? undefined
    const audience = audienceSchema.safeParse(url.searchParams.get('audience') ?? 'reader')
    if ((selected && !uuid.safeParse(selected).success) || !audience.success) throw hide()
    const payload = await getPayload({ config })
    const actor = await access(payload, request, selected)
    const submissionId = url.searchParams.get('submissionPacket')
    if (submissionId !== null) {
      if (
        !selected ||
        !uuid.safeParse(submissionId).success ||
        [...url.searchParams.keys()].some(
          (k) =>
            !['site', 'audience', 'submissionPacket'].includes(k) ||
            url.searchParams.getAll(k).length !== 1,
        )
      )
        throw hide()
      const view = await readAppSettings(pool(payload), actor.scope, audience.data)
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      const session = await ownerBuildSession(payload, request, actor)
      return json(
        await readSubmissionPacket(pool(payload), view.spec, submissionId, async () => {
          const latest = await access(payload, request, actor.scope.siteId)
          const next = await ownerBuildSession(payload, request, latest)
          return (
            next.sessionId === session.sessionId &&
            next.actorId === session.actorId &&
            latest.scope.canonicalOrigin === view.spec?.origin
          )
        }),
      )
    }
    if (url.searchParams.has('signingProfiles')) {
      if (
        !selected ||
        url.searchParams.get('signingProfiles') !== '1' ||
        [...url.searchParams.keys()].some(
          (k) =>
            !['site', 'audience', 'signingProfiles'].includes(k) ||
            url.searchParams.getAll(k).length !== 1,
        )
      )
        throw hide()
      const view = await readAppSettings(pool(payload), actor.scope, audience.data)
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      const session = await ownerBuildSession(payload, request, actor)
      return json(
        await readSigningProfiles(pool(payload), view.spec, async () => {
          const latest = await access(payload, request, actor.scope.siteId)
          const next = await ownerBuildSession(payload, request, latest)
          return (
            next.sessionId === session.sessionId &&
            next.actorId === session.actorId &&
            latest.scope.canonicalOrigin === view.spec?.origin
          )
        }),
      )
    }
    if (url.searchParams.has('buildLatest')) {
      if (
        !selected ||
        url.searchParams.get('buildLatest') !== '1' ||
        [...url.searchParams.keys()].some(
          (k) =>
            !['site', 'audience', 'buildLatest'].includes(k) ||
            url.searchParams.getAll(k).length !== 1,
        )
      )
        throw hide()
      const view = await readAppSettings(pool(payload), actor.scope, audience.data)
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      const session = await ownerBuildSession(payload, request, actor)
      const scope = await buildScopeForSession(payload, view.spec, session)
      return json({ status: scope ? await configuredAppBuildIntents(payload).latest(scope) : null })
    }
    const buildRun = url.searchParams.get('buildRun')
    if (buildRun !== null) {
      const allowed = ['site', 'audience', 'buildRun', 'after', 'stream']
      if (
        !selected ||
        !uuid.safeParse(buildRun).success ||
        [...url.searchParams.keys()].some(
          (k) => !allowed.includes(k) || url.searchParams.getAll(k).length !== 1,
        )
      )
        throw hide()
      const afterRaw = url.searchParams.get('after') ?? request.headers.get('last-event-id') ?? '0'
      if (!/^\d{1,10}$/.test(afterRaw) || Number(afterRaw) > 2147483647) throw hide()
      const view = await readAppSettings(pool(payload), actor.scope, audience.data)
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      const session = await ownerBuildSession(payload, request, actor)
      const scope = await buildScopeForSession(payload, view.spec, session)
      if (!scope) throw hide()
      const store = configuredAppBuildIntents(payload)
      const first = await store.events(scope, buildRun, Number(afterRaw))
      if (url.searchParams.get('stream') !== '1') return json(first)
      const encoder = new TextEncoder()
      let cancelled = false
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            let page = first
            const deadline = Date.now() + 25000
            while (!cancelled && !request.signal.aborted && Date.now() < deadline) {
              for (const event of page.events) {
                controller.enqueue(
                  encoder.encode(
                    'id: ' +
                      event.sequence +
                      '\nevent: build\ndata: ' +
                      JSON.stringify(event) +
                      '\n\n',
                  ),
                )
              }
              controller.enqueue(
                encoder.encode('event: status\ndata: ' + JSON.stringify(page.status) + '\n\n'),
              )
              const terminal =
                page.status.state === 'failed' ||
                page.status.state === 'cancelled' ||
                page.status.state === 'succeeded'
              if (terminal && page.events.length === 0) break
              if (!page.events.length) await new Promise((resolve) => setTimeout(resolve, 1000))
              if (cancelled || request.signal.aborted) break
              page = await store.events(scope, buildRun, page.nextSequence)
            }
          } catch {
            /* revoked/expired or disconnected: never expose internal errors */
          } finally {
            if (!cancelled) controller.close()
          }
        },
        cancel() {
          cancelled = true
        },
      })
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'private, no-store',
          'X-Accel-Buffering': 'no',
          'Referrer-Policy': 'no-referrer',
        },
      })
    }
    const staffActor = url.searchParams.get('staffActor')
    if (staffActor !== null) {
      if (audience.data !== 'staff' || !uuid.safeParse(staffActor).success || !actor.scope.canWrite)
        throw hide()
      const view = await readAppSettings(pool(payload), actor.scope, 'staff')
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      return json({
        grant: await readStaffDashboardGrant(payload, actor.scope, view.spec, staffActor),
      })
    }
    const [state, theme, assets] = await Promise.all([
      readAppSettings(pool(payload), actor.scope, audience.data),
      readThemeState(themePool(payload), actor.scope.siteId),
      payload.find({
        collection: 'media-assets',
        where: {
          and: [
            { site: { equals: actor.scope.siteId } },
            { rightsStatus: { equals: 'approved' } },
            { originalExportAllowed: { equals: true } },
            { kind: { in: ['image', 'cover', 'thumbnail', 'graphic'] } },
          ],
        },
        limit: 100,
        depth: 0,
        overrideAccess: false,
        user: actor.user,
      }),
    ])
    const choices = assets.docs
      .filter(
        (asset) =>
          !mediaRightsIssue({
            rightsStatus: asset.rightsStatus ?? undefined,
            rightsExpiresAt: asset.rightsExpiresAt,
            embargoUntil: asset.embargoUntil,
          }) &&
          id(asset.originalBlob) &&
          asset.retentionMode !== 'tombstone' &&
          asset.retentionMode !== 'archive' &&
          !asset.tombstoneLabel &&
          Boolean(asset.width && asset.height),
      )
      .map((asset) => ({
        id: String(asset.id),
        title: asset.title,
        width: asset.width,
        height: asset.height,
      }))
    const owned = (id: string | null) =>
      id && choices.some((choice) => choice.id === id) ? id : ''
    const tokens = { ...tokenDefaults, ...theme.active?.tokens }
    return json({
      site: actor.scope.siteId,
      sites: actor.sites,
      canWrite: actor.scope.canWrite,
      origin: actor.scope.canonicalOrigin,
      state,
      communityTerms: await readCommunityTerms(payload, actor.scope.siteId),
      choices,
      seed: {
        name: actor.active.name,
        shortName: actor.active.name.slice(0, 30),
        locale: actor.settings.locale || 'en-US',
        colors: {
          primary: tokens['color.accent'],
          background: tokens['color.canvas'],
          foreground: tokens['color.ink'],
        },
        icon: owned(actor.settings.faviconId) || owned(actor.settings.logoId),
        splash: owned(actor.settings.logoId) || owned(actor.settings.defaultSocialImageId),
      },
    })
  } catch (error) {
    return errorResponse(error)
  }
}
async function sameAdminOrigin(payload: Payload, request: Request) {
  const incoming = request.headers.get('origin')
  if (!incoming) return false
  try {
    const configured = new URL(process.env.APP_URL ?? 'http://localhost:3000').origin
    if (incoming === configured && new URL(incoming).host === request.headers.get('host'))
      return true
  } catch {}
  return samePublicOrigin(payload, request, true)
}
export async function POST(request: Request) {
  try {
    if (!enabled()) throw hide()
    const payload = await getPayload({ config })
    if (!(await sameAdminOrigin(payload, request))) throw hide()
    let raw: string | null
    try {
      raw = await readBoundedText(request, 64 * 1024)
    } catch {
      return json({ error: 'App settings request too large.' }, 413)
    }
    let parsed: ReturnType<typeof operation.safeParse>
    try {
      parsed = operation.safeParse(JSON.parse(raw ?? ''))
    } catch {
      return json({ error: 'Invalid app settings request.' }, 422)
    }
    if (!parsed.success) return json({ error: 'Invalid app settings request.' }, 422)
    const data = parsed.data
    const actor = await access(payload, request, data.siteId)
    if (data.action === 'redeem-preview') {
      const pair = await redeemPreviewPair(pool(payload), actor.scope, data.token)
      return pair
        ? json({ preview: pair })
        : json({ error: 'Preview code is expired, used or not available.' }, 404)
    }
    if (!actor.scope.canWrite) throw hide()
    const fresh = async () => (await access(payload, request, data.siteId)).scope
    if (
      data.action === 'build-ticket' ||
      data.action === 'build-download' ||
      data.action === 'build-revoke-ticket'
    ) {
      const view = await readAppSettings(pool(payload), actor.scope, data.audience)
      if (!view.spec || view.revision !== data.revision || view.domainStatus !== 'verified')
        throw hide()
      const session = await ownerBuildSession(payload, request, actor)
      const scope = await buildScopeForSession(payload, view.spec, session)
      if (!scope) throw hide()
      // This route cannot promote an artifact or configure a signer. It may only
      // retrieve private, previously verified bytes for the current owner.
      const artifacts = new AppBuildArtifacts(
        pool(payload),
        privateBuildArtifactStorage(loadConfig()),
        (s) => authorizeBuildScope(payload, s),
        nativeRunnerSupported,
      )
      if (data.action === 'build-ticket')
        return json(await artifacts.issueTicket(scope, session.sessionId, data.runId))
      if (data.action === 'build-revoke-ticket')
        return json({
          revoked: await artifacts.revokeTicket(scope, session.sessionId, data.runId, data.ticket),
        })
      const downloaded = await artifacts.download(scope, session.sessionId, data.runId, data.ticket)
      return new Response(new Uint8Array(downloaded.bytes), {
        headers: {
          'Content-Type': downloaded.mimeType,
          'Content-Length': String(downloaded.bytes.length),
          'Content-Disposition': 'attachment; filename="renegade-app.' + downloaded.format + '"',
          'Cache-Control': 'private, no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'X-Artifact-SHA256': downloaded.digest,
        },
      })
    }
    if (data.action === 'submission-packet') {
      const view = await readAppSettings(pool(payload), actor.scope, data.audience)
      if (
        !view.spec ||
        !view.digest ||
        view.revision !== data.revision ||
        view.domainStatus !== 'verified'
      )
        return json({ error: 'Review the current revision and verify your domain first.' }, 409)
      const spec = view.spec
      if (!(data.platform === 'android' ? spec.androidId : spec.iosId))
        return json({ error: 'Platform is not configured for this app.' }, 422)
      const session = await ownerBuildSession(payload, request, actor)
      const icon = await sourceBrandBytes(payload, actor, spec.icon)
      const splash =
        spec.icon.mediaId === spec.splash.mediaId
          ? icon
          : await sourceBrandBytes(payload, actor, spec.splash)
      const appleProject =
        data.platform === 'ios'
          ? await renderAppleSourceKit({ spec, specDigest: view.digest, icon, splash })
          : null
      const project = appleProject
        ? {
            files: appleProject.files,
            specDigest: appleProject.specDigest,
            digest: appleProject.projectDigest,
          }
        : await renderAndroidBuildProject({ spec, specDigest: view.digest, icon, splash })
      const packet = draftSubmissionPacket(spec, view.digest, data.platform, project)
      return json(
        await saveSubmissionPacket(
          pool(payload),
          spec,
          session.actorId,
          data.idempotencyKey,
          packet,
          async () => {
            const latest = await access(payload, request, actor.scope.siteId)
            const next = await ownerBuildSession(payload, request, latest)
            const [currentIcon, currentSplash] = await Promise.all([
              imageReceipt(payload, latest, spec.icon.mediaId),
              imageReceipt(payload, latest, spec.splash.mediaId),
            ])
            return (
              next.sessionId === session.sessionId &&
              next.actorId === session.actorId &&
              latest.scope.canonicalOrigin === spec.origin &&
              currentIcon?.sha256 === spec.icon.sha256 &&
              currentSplash?.sha256 === spec.splash.sha256
            )
          },
        ),
      )
    }
    if (data.action === 'signing-profile') {
      const view = await readAppSettings(pool(payload), actor.scope, data.audience)
      if (!view.spec || view.revision !== data.revision || view.domainStatus !== 'verified')
        return json({ error: 'Review the current revision and verify your domain first.' }, 409)
      const session = await ownerBuildSession(payload, request, actor)
      const { channel, expectedProfileRevision, certificateFingerprint, active, idempotencyKey } =
        data
      return json(
        await writeSigningProfile(
          pool(payload),
          view.spec,
          session.actorId,
          { channel, expectedProfileRevision, certificateFingerprint, active, idempotencyKey },
          async () => {
            const latest = await access(payload, request, actor.scope.siteId)
            const next = await ownerBuildSession(payload, request, latest)
            return (
              next.sessionId === session.sessionId &&
              next.actorId === session.actorId &&
              latest.scope.canonicalOrigin === view.spec?.origin
            )
          },
        ),
      )
    }
    if (
      data.action === 'build-review' ||
      data.action === 'build-execute' ||
      data.action === 'build-cancel'
    ) {
      const view = await readAppSettings(pool(payload), actor.scope, data.audience)
      if (
        !view.spec ||
        !view.digest ||
        view.revision !== data.revision ||
        view.domainStatus !== 'verified'
      )
        return json({ error: 'Review the current revision and verify your domain first.' }, 409)
      const session = await ownerBuildSession(payload, request, actor)
      const scope =
        data.action === 'build-review'
          ? await issueBuildAuthority(payload, view.spec, session)
          : await buildScopeForSession(payload, view.spec, session)
      if (!scope) throw hide()
      const store = configuredAppBuildIntents(payload)
      if (data.action === 'build-review') {
        const reviewed = await store.review(scope, {
          protocol: view.spec.protocol,
          ...scope,
          specRevision: view.revision,
          specDigest: view.digest,
          target: data.target,
          output: data.output,
          correlationId: data.idempotencyKey,
          idempotencyKey: data.idempotencyKey,
        })
        return json({ ...reviewed, supported: nativeRunnerSupported() })
      }
      if (data.action === 'build-cancel') {
        await store.cancel(scope, data.runId)
        return json({ status: await store.status(scope, data.runId) })
      }
      const run = await store.executeReviewed(
        scope,
        data.intentId,
        data.intentDigest,
        data.idempotencyKey,
      )
      return json({ status: await store.status(scope, run.id) })
    }
    if (data.action === 'staff-dashboard-grant') {
      const view = await readAppSettings(pool(payload), actor.scope, 'staff')
      if (!view.spec || view.domainStatus !== 'verified') throw hide()
      return json({
        grant: await setStaffDashboardGrant(payload, actor.scope, view.spec, data.input, fresh),
      })
    }
    if (data.action === 'community-terms') {
      const current = await fresh()
      if (!current.canWrite) throw hide()
      const terms = await configureCommunityTerms(payload, {
        siteId: actor.scope.siteId,
        ownerId: actor.scope.actorId,
        expectedVersion: data.expectedVersion,
        idempotencyKey: data.idempotencyKey,
        text: data.text,
      })
      return json({ communityTerms: terms })
    }
    if (data.action === 'save') {
      return json({
        state: await saveAppSettings(
          pool(payload),
          actor.scope,
          data.input,
          (id) => imageReceipt(payload, actor, id),
          fresh,
        ),
      })
    }
    if (
      data.action === 'export' ||
      data.action === 'export-source' ||
      data.action === 'export-apple-source'
    ) {
      const view = await readAppSettings(pool(payload), actor.scope, data.audience)
      if (!view.spec || view.revision !== data.revision || view.domainStatus !== 'verified')
        return json({ error: 'Review the current revision and verify your domain first.' }, 409)
      const { spec } = view
      const checked = await validateSettingsDraft(
        actor.scope,
        {
          audience: data.audience,
          expectedRevision: view.revision,
          idempotencyKey: '00000000-0000-4000-8000-000000000000',
          draft: { ...spec, icon: spec.icon.mediaId, splash: spec.splash.mediaId },
        },
        spec.appId,
        spec.revision,
        (id) => imageReceipt(payload, actor, id),
      )
      if (
        checked.icon.sha256 !== spec.icon.sha256 ||
        checked.splash.sha256 !== spec.splash.sha256 ||
        checked.origin !== spec.origin
      )
        return json({ error: 'Brand assets or domain changed. Review and save again.' }, 409)
      const after = await fresh()
      if (!after.canWrite || after.canonicalOrigin !== spec.origin) throw hide()
      if (data.action === 'export-source' || data.action === 'export-apple-source') {
        const apple = data.action === 'export-apple-source'
        if (!(apple ? spec.iosId : spec.androidId) || !view.digest)
          return json({ error: 'Choose the platform app identity first.' }, 422)
        const icon = await sourceBrandBytes(payload, actor, spec.icon)
        const splash =
          spec.splash.mediaId === spec.icon.mediaId
            ? icon
            : await sourceBrandBytes(payload, actor, spec.splash)
        const kit = await (apple ? renderAppleSourceKit : renderAndroidSourceKit)({
          spec,
          specDigest: view.digest,
          icon,
          splash,
        })
        const latestActor = await access(payload, request, data.siteId)
        if (!latestActor.scope.canWrite || latestActor.scope.canonicalOrigin !== spec.origin)
          throw hide()
        const currentView = await readAppSettings(pool(payload), latestActor.scope, data.audience)
        const [currentIcon, currentSplash] = await Promise.all([
          imageReceipt(payload, latestActor, spec.icon.mediaId),
          imageReceipt(payload, latestActor, spec.splash.mediaId),
        ])
        if (
          currentView.revision !== view.revision ||
          currentView.digest !== view.digest ||
          currentView.domainStatus !== 'verified' ||
          currentIcon?.sha256 !== spec.icon.sha256 ||
          currentSplash?.sha256 !== spec.splash.sha256
        )
          return json({ error: 'App or brand assets changed. Reload the current revision.' }, 409)
        return new Response(new Uint8Array(kit.bytes), {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': apple
              ? 'attachment; filename="renegade-apple-source.zip"'
              : 'attachment; filename="renegade-android-source.zip"',
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Renegade-Artifact-Sha256': kit.digest,
            'X-Renegade-Source-Digest': kit.projectDigest,
          },
        })
      }
      return json({ spec, digest: view.digest })
    }
    if (data.action === 'pair-preview')
      return json({ pair: await issuePreviewPair(pool(payload), actor.scope, data.audience) })
    if (data.action === 'challenge')
      return json({ challenge: await issueAppDomainChallenge(pool(payload), actor.scope) })
    // Only a user-triggered verification in a configured installation may
    // query public DNS. The disposable acceptance environment never does.
    if (process.env.LOCAL_E2E_TEST_MODE === 'true')
      return json({ error: 'Live DNS verification is unavailable in the local fixture.' }, 409)
    const resolver = new Resolver({ timeout: 2000, tries: 1 })
    const verified = await verifyAppDomainChallenge(
      pool(payload),
      actor.scope,
      (name) => resolver.resolveTxt(name).catch(() => []),
      fresh,
    )
    return json({ verified, domainStatus: verified ? 'verified' : 'unverified' })
  } catch (error) {
    return errorResponse(error)
  }
}
