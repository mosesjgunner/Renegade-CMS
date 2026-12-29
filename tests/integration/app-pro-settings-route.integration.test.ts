import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import config from '@payload-config'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'
import { loadConfig } from '@/modules/core/config'
import {
  AppBuildArtifacts,
  privateBuildArtifactStorage,
} from '@/modules/app-builder/build-artifacts'
import { createPasskeySession } from '@/modules/operations/passkey-auth'
import { uploadMedia } from '@/modules/media/workflow'
import {
  verifyAppDomainChallenge,
  type AppSettingsPool,
  type SettingsScope,
} from '@/modules/app-builder/settings'
import { GET, POST } from '../../src/app/(frontend)/api/admin/app-builder/route'

let payload: Payload
let scope: SettingsScope
let token: string
let assetId: string
let foreignId: string
let oldOrigins: Record<string, string>
const tag = randomUUID().slice(0, 8)
const base = new URL(process.env.APP_URL ?? 'http://localhost:3000').origin
const host = new URL(base).host
let requestBase: string
const request = (method: 'GET' | 'POST', body?: unknown, query = '') =>
  new Request(base + '/api/admin/app-builder' + query, {
    method,
    headers: {
      host,
      origin: base,
      cookie: 'renegade-passkey=' + token,
      'content-type': 'application/json',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
beforeAll(async () => {
  assertFixtureSafeDatabase(process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL)
  payload = await getPayload({ config })
  const a = await payload.create({
    collection: 'sites',
    data: {
      name: 'Route fixture ' + tag,
      slug: 'app-route-' + tag,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  const b = await payload.create({
    collection: 'sites',
    data: {
      name: 'Other route ' + tag,
      slug: 'app-route-b-' + tag,
      lifecycle: 'active',
      communityRegistrationPolicy: 'open',
      commentReactionCodes: ['thumbs_up'],
    },
    overrideAccess: true,
  })
  foreignId = String(b.id)
  const owner = await payload.create({
    collection: 'users',
    data: { email: 'app-route-' + tag + '@example.test', role: 'owner', isGlobalOwner: true },
    overrideAccess: true,
  })
  const localConfig = loadConfig()
  scope = {
    siteId: String(a.id),
    actorId: String(owner.id),
    canonicalOrigin: 'https://route-' + tag + '.example.test',
    canRead: true,
    canWrite: true,
    enabled: true,
  }
  token = (
    await createPasskeySession(
      { id: String(owner.id), email: owner.email },
      localConfig.payloadSecret,
      async (sid, expires) => {
        await payload.db.pool.query(
          'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES($1,$2,$3)',
          [sid, owner.id, expires],
        )
      },
    )
  ).token
  const png = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: '#345678' },
  })
    .png()
    .toBuffer()
  const asset = await uploadMedia(payload, localConfig, {
    user: owner as never,
    scope: { kind: 'site', siteId: scope.siteId },
    title: 'App icon fixture',
    originalFilename: 'app-icon.png',
    bytes: png,
  })
  assetId = String(asset.id)
  const settings = await payload.findGlobal({
    slug: 'site-settings',
    depth: 0,
    overrideAccess: true,
  })
  oldOrigins = (settings.canonicalOriginsBySite ?? {}) as Record<string, string>
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      canonicalOriginsBySite: {
        ...oldOrigins,
        [scope.siteId]: scope.canonicalOrigin,
        [foreignId]: 'https://foreign-' + tag + '.example.test',
      },
    },
    overrideAccess: true,
  })
  requestBase = '?site=' + scope.siteId + '&audience=reader'
})
afterAll(async () => {
  if (payload && oldOrigins)
    await payload.updateGlobal({
      slug: 'site-settings',
      data: { canonicalOriginsBySite: oldOrigins },
      overrideAccess: true,
    })
  await payload?.destroy()
})
describe('APP-01A actual owner settings route', () => {
  it(
    'loads canonical site, saves and reopens a real governed image, verifies and exports a stored revision',
    async () => {
      const read = await GET(request('GET', undefined, requestBase))
      expect(read.status).toBe(200)
      const context = await read.json()
      expect(context.origin).toBe(scope.canonicalOrigin)
      expect(context.choices).toContainEqual(expect.objectContaining({ id: assetId }))
      expect(context.communityTerms).toBeNull()
      const termsCommand = {
        action: 'community-terms',
        siteId: scope.siteId,
        expectedVersion: 0,
        idempotencyKey: randomUUID(),
        text: 'Synthetic fixture rules.',
      }
      const configured = await POST(request('POST', termsCommand))
      expect(configured.status).toBe(200)
      const terms = (await configured.json()).communityTerms
      expect(terms).toMatchObject({ version: 1, text: 'Synthetic fixture rules.' })
      expect(await (await POST(request('POST', termsCommand))).json()).toEqual({
        communityTerms: terms,
      })
      expect(
        (await POST(request('POST', { ...termsCommand, text: 'Changed replay' }))).status,
      ).toBe(409)
      expect(
        (await POST(request('POST', { ...termsCommand, idempotencyKey: randomUUID() }))).status,
      ).toBe(409)
      expect((await GET(request('GET', undefined, requestBase))).status).toBe(200)
      expect(
        (await (await GET(request('GET', undefined, requestBase))).json()).communityTerms,
      ).toEqual(terms)

      const input = {
        audience: 'reader',
        expectedRevision: 0,
        idempotencyKey: randomUUID(),
        draft: {
          name: 'Route reader',
          shortName: 'Reader',
          locale: 'en-US',
          locales: ['en-US'],
          colors: { primary: '#345678', background: '#ffffff', foreground: '#111111' },
          androidId: 'com.example.route' + tag,
          iosId: 'com.example.routeios' + tag,
          versionName: '0.1.0',
          versionCode: 1,
          features: ['articles', 'podcasts'],
          navigation: ['podcasts', 'articles'],
          usageDescriptions: [],
          metadata: { supportPath: '/support', privacyPath: '/privacy', ageRating: 'unrated' },
          icon: assetId,
          splash: assetId,
        },
      }
      const saved = await POST(request('POST', { action: 'save', siteId: scope.siteId, input }))
      expect(saved.status, JSON.stringify(await saved.clone().json())).toBe(200)
      const receipt = await saved.json()
      expect(receipt.state.spec.icon.mediaId).toBe(assetId)
      expect(receipt.state.revision).toBe(1)
      const reopened = await GET(request('GET', undefined, requestBase))
      expect((await reopened.json()).state).toEqual(receipt.state)
      expect(
        (await POST(request('POST', { action: 'save', siteId: foreignId, input }))).status,
      ).toBe(422)
      const exp = { action: 'export', siteId: scope.siteId, audience: 'reader', revision: 1 }
      expect((await POST(request('POST', exp))).status).toBe(409)
      const challenge = await (
        await POST(request('POST', { action: 'challenge', siteId: scope.siteId }))
      ).json()
      const pool = (payload.db as unknown as { pool: AppSettingsPool }).pool
      expect(
        await verifyAppDomainChallenge(
          pool,
          scope,
          async () => [[challenge.challenge.value]],
          async () => scope,
        ),
      ).toBe(true)
      const exported = await POST(request('POST', exp))
      expect(exported.status, JSON.stringify(await exported.clone().json())).toBe(200)
      expect((await exported.json()).digest).toBe(receipt.state.digest)
      const sourceCommand = {
        action: 'export-source',
        siteId: scope.siteId,
        audience: 'reader',
        revision: 1,
      }
      const source = await POST(request('POST', sourceCommand))
      expect(source.status, await source.clone().text()).toBe(200)
      expect(source.headers.get('content-type')).toContain('application/zip')
      expect(source.headers.get('content-disposition')).toContain('renegade-android-source.zip')
      const bytes = Buffer.from(await source.arrayBuffer())
      expect(bytes.readUInt32LE(0)).toBe(0x04034b50)
      const digest = createHash('sha256').update(bytes).digest('hex')
      expect(source.headers.get('x-renegade-artifact-sha256')).toBe(digest)
      const names = []
      let pos = 0
      while (bytes.readUInt32LE(pos) === 0x04034b50) {
        const size = bytes.readUInt32LE(pos + 18),
          n = bytes.readUInt16LE(pos + 26),
          extra = bytes.readUInt16LE(pos + 28)
        const name = bytes.subarray(pos + 30, pos + 30 + n).toString()
        names.push(name)
        pos += 30 + n + extra + size
      }
      expect(names).toContain('app/src/main/java/org/renegade/nativeapp/MainActivity.java')
      expect(names).toContain('README-source-kit.txt')
      expect(names.some((name) => /\.apk$|\.keystore$/.test(name))).toBe(false)
      const appleCommand = { ...sourceCommand, action: 'export-apple-source' }
      const appleResponse = await POST(request('POST', appleCommand))
      expect(appleResponse.status, await appleResponse.clone().text()).toBe(200)
      expect(appleResponse.headers.get('content-disposition')).toContain(
        'renegade-apple-source.zip',
      )
      const appleBytes = Buffer.from(await appleResponse.arrayBuffer())
      expect(appleBytes.includes(Buffer.from('Renegade.xcodeproj/project.pbxproj'))).toBe(true)
      expect(appleBytes.includes(Buffer.from('NOT an IPA'))).toBe(true)
      expect(appleResponse.headers.get('x-renegade-artifact-sha256')).toBe(
        createHash('sha256').update(appleBytes).digest('hex'),
      )
      expect(
        Buffer.from(await (await POST(request('POST', appleCommand))).arrayBuffer()).equals(
          appleBytes,
        ),
      ).toBe(true)
      const repeated = await POST(request('POST', sourceCommand))
      expect(Buffer.from(await repeated.arrayBuffer()).equals(bytes)).toBe(true)
      // APP-02A: actual owner session-bound worker authority, real source stage,
      // durable queue signal, and explicit blocked result instead of a fake APK.
      const { requireAdminSession, createPasskeySession } = await import(
        '@/modules/operations/passkey-auth'
      )
      const { issueBuildAuthority, authorizeBuildScope } = await import(
        '@/modules/app-builder/build-authority'
      )
      const { AppBuildIntents } = await import('@/modules/app-builder/build-intents')
      const { prepareClaimedAndroidSource, recoverAppBuildDispatches } = await import(
        '@/modules/app-builder/build-worker'
      )
      const { runJobByIdOnce } = await import('@/modules/operations/job-runner')
      const { canonicalAppJSON } = await import('@/modules/app-builder/contracts')
      const localConfig = loadConfig(),
        admin = await requireAdminSession(
          payload,
          localConfig.payloadSecret,
          request('GET').headers,
        )
      const app = receipt.state.spec,
        grant = await issueBuildAuthority(payload, app, {
          actorId: admin.id,
          sessionId: admin.sessionId,
        })
      expect(grant).toBeTruthy()
      expect(await authorizeBuildScope(payload, grant!)).toBe(true)
      const reviewCommand = {
        action: 'build-review',
        siteId: scope.siteId,
        audience: 'reader',
        revision: 1,
        target: 'android',
        output: 'apk',
        idempotencyKey: randomUUID(),
      }
      const reviewResponse = await POST(request('POST', reviewCommand))
      expect(reviewResponse.status, await reviewResponse.clone().text()).toBe(200)
      const reviewed = await reviewResponse.json()
      expect(reviewed).toMatchObject({
        supported: false,
        intent: {
          siteId: scope.siteId,
          appId: app.appId,
          actorId: scope.actorId,
          target: 'android',
          output: 'apk',
        },
      })
      expect(await (await POST(request('POST', reviewCommand))).json()).toEqual(reviewed)
      const executeResponse = await POST(
        request('POST', {
          action: 'build-execute',
          siteId: scope.siteId,
          audience: 'reader',
          revision: 1,
          intentId: reviewed.id,
          intentDigest: reviewed.digest,
          idempotencyKey: randomUUID(),
        }),
      )
      expect(executeResponse.status).toBe(422)
      const builds = new AppBuildIntents(
        pool,
        (scope) => authorizeBuildScope(payload, scope),
        () => true,
      )
      const reviewBuild = (output: 'apk' | 'aab' = 'apk') =>
        builds.review(grant!, {
          protocol: app.protocol,
          ...grant!,
          specRevision: app.revision,
          specDigest: createHash('sha256').update(canonicalAppJSON(app)).digest('hex'),
          target: 'android',
          output,
          correlationId: randomUUID(),
          idempotencyKey: randomUUID(),
        })
      const enqueue = async (output: 'apk' | 'aab' = 'apk') => {
        const reviewed = await reviewBuild(output)
        return builds.execute(grant!, {
          protocol: app.protocol,
          ...grant!,
          specRevision: app.revision,
          specDigest: reviewed.intent.specDigest,
          correlationId: reviewed.intent.correlationId,
          intentId: reviewed.id,
          intentDigest: reviewed.digest,
          idempotencyKey: randomUUID(),
        })
      }
      const sourceRun = await enqueue(),
        prepared = await prepareClaimedAndroidSource(
          payload,
          builds,
          sourceRun.id,
          'fixture-source-worker',
        )
      expect(prepared).toMatchObject({
        state: 'failed',
        failureCode: 'unconfigured',
        sourceDigest: digest,
      })
      expect(await builds.status(grant!, sourceRun.id)).toMatchObject({
        state: 'failed',
        failureCode: 'unconfigured',
        sourceDigest: digest,
        sourceBytes: bytes.length,
      })
      const eventQuery = '?site=' + scope.siteId + '&audience=reader&buildRun=' + sourceRun.id
      const history = await GET(request('GET', undefined, eventQuery))
      expect(history.status).toBe(200)
      const historyBody = await history.json()
      expect(historyBody.status).toMatchObject({ state: 'failed', failureCode: 'unconfigured' })
      const kinds = historyBody.events.map((e: { kind: string }) => e.kind)
      expect(kinds).toEqual([
        'queued',
        'claimed',
        'progress',
        'progress',
        'source-prepared',
        'failed',
      ])
      const retryHistory = await GET(request('GET', undefined, eventQuery + '&after=3'))
      expect(
        (await retryHistory.json()).events.map((e: { sequence: number }) => e.sequence),
      ).toEqual([4, 5, 6])
      const stream = await GET(request('GET', undefined, eventQuery + '&after=3&stream=1'))
      expect(stream.headers.get('content-type')).toContain('text/event-stream')
      const streamText = await stream.text()
      expect(streamText).toContain('id: 4')
      expect(streamText).toContain('id: 6')
      expect(streamText).not.toContain('id: 3')
      const signalRun = await enqueue()
      expect(await recoverAppBuildDispatches(payload)).toBeGreaterThanOrEqual(1)
      const signals = () =>
        payload.find({
          collection: 'payload-jobs',
          where: {
            and: [
              { taskSlug: { equals: 'app-builder-run' } },
              { 'input.runId': { equals: signalRun.id } },
            ],
          },
          depth: 0,
          overrideAccess: true,
          limit: 10,
        })
      expect((await signals()).docs).toHaveLength(1)
      await recoverAppBuildDispatches(payload)
      expect((await signals()).docs).toHaveLength(1)
      const signal = (await signals()).docs[0]
      expect(await runJobByIdOnce(payload, signal.id)).toMatchObject({ ran: true })
      expect(await builds.status(grant!, signalRun.id)).toMatchObject({
        state: 'failed',
        failureCode: 'unconfigured',
      })
      const cancelledRun = await enqueue()
      const cancellation = await POST(
        request('POST', {
          action: 'build-cancel',
          siteId: scope.siteId,
          audience: 'reader',
          revision: 1,
          runId: cancelledRun.id,
        }),
      )
      expect(cancellation.status).toBe(200)
      expect(await builds.status(grant!, cancelledRun.id)).toMatchObject({ state: 'cancelled' })
      // Controlled storage/HTTP contract fixture. No claim of a real APK from these bytes.
      const binary = Buffer.from('synthetic verified-executor download fixture')
      const binaryDigest = createHash('sha256').update(binary).digest('hex')
      const artifactRun = await enqueue()
      const artifactClaim = (await builds.claim('fixture-artifact-worker', 60, artifactRun.id))!
      expect(
        await builds.recordPreparedSource(
          artifactRun.id,
          'fixture-artifact-worker',
          artifactClaim.epoch,
          digest,
          bytes.length,
        ),
      ).toBe(true)
      const artifacts = new AppBuildArtifacts(
        pool,
        privateBuildArtifactStorage(loadConfig()),
        (s) => authorizeBuildScope(payload, s),
        () => true,
        async (b, a) => Buffer.from(b).equals(binary) && a.signerFingerprint === 'a'.repeat(64),
      )
      // Expire the prior worker after reaching verification, then prove the new
      // worker resumes without lowering progress or trusting old output.
      expect(
        await builds.progress(
          artifactRun.id,
          'fixture-artifact-worker',
          artifactClaim.epoch,
          75,
          120,
        ),
      ).toBe(true)
      await pool.query(
        "UPDATE app_builder_build_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
        [artifactRun.id],
      )
      const completedRun = await prepareClaimedAndroidSource(
        payload,
        builds,
        artifactRun.id,
        'fixture-recovered-executor',
        {
          artifacts,
          execute: async (input, signal) => {
            expect(signal.aborted).toBe(false)
            expect(input.spec).toEqual(app)
            expect(input.specDigest).toBe(artifactClaim.intent.specDigest)
            expect(input.sourceDigest).toBe(digest)
            expect(input.output).toBe('apk')
            expect(input.icon.length).toBeGreaterThan(0)
            expect(input.splash.length).toBeGreaterThan(0)
            return {
              bytes: binary,
              signerFingerprint: 'a'.repeat(64),
              builderVersion: 'route-contract-fixture',
            }
          },
        },
      )
      expect(completedRun).toMatchObject({ state: 'succeeded', sourceDigest: digest })
      if (completedRun.state !== 'succeeded') throw Error('Expected verified fixture completion')
      const attestation = completedRun.attestation
      expect(
        await builds.progress(artifactRun.id, 'fixture-artifact-worker', artifactClaim.epoch, 50),
      ).toBe(false)
      const ticketCommand = {
        action: 'build-ticket',
        siteId: scope.siteId,
        audience: 'reader',
        revision: 1,
        runId: artifactRun.id,
      }
      const ticketResponse = await POST(request('POST', ticketCommand))
      expect(ticketResponse.status, await ticketResponse.clone().text()).toBe(200)
      const ticket = await ticketResponse.json()
      expect(ticket).toMatchObject({ digest: binaryDigest, format: 'apk', bytes: binary.length })
      expect(ticket).not.toHaveProperty('storage_key')
      const downloadCommand = { ...ticketCommand, action: 'build-download', ticket: ticket.token }
      expect((await POST(request('POST', { ...downloadCommand, siteId: foreignId }))).status).toBe(
        404,
      )
      const download = await POST(request('POST', downloadCommand))
      expect(download.status, await download.clone().text()).toBe(200)
      expect(download.headers.get('content-disposition')).toBe(
        'attachment; filename="renegade-app.apk"',
      )
      expect(download.headers.get('cache-control')).toBe('private, no-store')
      expect(download.headers.get('x-artifact-sha256')).toBe(binaryDigest)
      expect(Buffer.from(await download.arrayBuffer())).toEqual(binary)
      expect((await POST(request('POST', downloadCommand))).status).toBe(404)
      const completed = await GET(
        request(
          'GET',
          undefined,
          '?site=' + scope.siteId + '&audience=reader&buildRun=' + artifactRun.id + '&stream=1',
        ),
      )
      expect(await completed.text()).toContain('"state":"succeeded"')
      const latest = await GET(
        request('GET', undefined, '?site=' + scope.siteId + '&audience=reader&buildLatest=1'),
      )
      expect(latest.status).toBe(200)
      expect(await latest.json()).toMatchObject({
        status: { id: artifactRun.id, state: 'succeeded', attestation },
      })
      const lateRun = await enqueue()
      expect(
        await prepareClaimedAndroidSource(payload, builds, lateRun.id, 'fixture-late-result', {
          artifacts,
          execute: async () => {
            expect(await builds.cancel(grant!, lateRun.id)).toBe(true)
            return {
              bytes: binary,
              signerFingerprint: 'a'.repeat(64),
              builderVersion: 'late-fixture',
            }
          },
        }),
      ).toMatchObject({ state: 'fenced' })
      expect(await builds.status(grant!, lateRun.id)).toMatchObject({ state: 'cancelled' })
      expect(
        (await pool.query('SELECT id FROM app_builder_artifacts WHERE run_id=$1', [lateRun.id]))
          .rows,
      ).toHaveLength(0)
      const rejectedRun = await enqueue()
      expect(
        await prepareClaimedAndroidSource(
          payload,
          builds,
          rejectedRun.id,
          'fixture-invalid-signer',
          {
            artifacts,
            execute: async () => ({
              bytes: binary,
              signerFingerprint: 'b'.repeat(64),
              builderVersion: 'wrong-signer-fixture',
            }),
          },
        ),
      ).toMatchObject({ state: 'failed', failureCode: 'runner-failed' })
      expect(
        (await pool.query('SELECT id FROM app_builder_artifacts WHERE run_id=$1', [rejectedRun.id]))
          .rows,
      ).toHaveLength(0)
      // Opt-in actual SDK proof, deliberately excluded from ordinary CI. The
      // debug fixture key and pinned SDK/cache are supplied by the test operator,
      // never by the Settings or public API. The real owner route still gates
      // production builds as unsupported.
      const nativeToolchainPath = process.env.APP_PRO_FIXTURE_ANDROID_TOOLCHAIN
      if (nativeToolchainPath) {
        const { readFile } = await import('node:fs/promises')
        const { independentAndroidVerifier } = await import(
          '@/modules/app-builder/android-independent-verifier'
        )
        const { fixtureAndroidJobExecutor } = await import(
          '../fixtures/app-pro-v1/native-android-job-executor'
        )
        const nativeTools = JSON.parse(await readFile(nativeToolchainPath, 'utf8'))
        const nativeArtifacts = new AppBuildArtifacts(
          pool,
          privateBuildArtifactStorage(loadConfig()),
          (s) => authorizeBuildScope(payload, s),
          () => true,
          independentAndroidVerifier({
            javaHome: nativeTools.javaHome,
            sdkRoot: nativeTools.sdkRoot,
            signerFingerprint: nativeTools.debugCertificateSha256,
          }),
        )
        for (const output of ['apk', 'aab'] as const) {
          const nativeRun = await enqueue(output)
          const actual = await prepareClaimedAndroidSource(
            payload,
            builds,
            nativeRun.id,
            'actual-offline-fixture-worker',
            {
              artifacts: nativeArtifacts,
              execute: fixtureAndroidJobExecutor(nativeToolchainPath),
            },
          )
          expect(actual).toMatchObject({ state: 'succeeded', sourceDigest: digest })
          if (actual.state !== 'succeeded')
            throw Error('Actual native fixture build did not complete')
          expect(actual.attestation).toMatchObject({
            specDigest: artifactClaim.intent.specDigest,
            signerFingerprint: nativeTools.debugCertificateSha256,
            output,
          })
          const nativeTicket = await POST(
            request('POST', { ...ticketCommand, runId: nativeRun.id }),
          )
          expect(nativeTicket.status).toBe(200)
          const issued = await nativeTicket.json()
          const nativeDownloadCommand = {
            ...downloadCommand,
            runId: nativeRun.id,
            ticket: issued.token,
          }
          const nativeDownload = await POST(request('POST', nativeDownloadCommand))
          expect(nativeDownload.status).toBe(200)
          expect(nativeDownload.headers.get('content-disposition')).toBe(
            'attachment; filename="renegade-app.' + output + '"',
          )
          const nativeBytes = Buffer.from(await nativeDownload.arrayBuffer())
          expect(nativeBytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
          expect(nativeBytes.length).toBe(actual.attestation.artifactBytes)
          expect(createHash('sha256').update(nativeBytes).digest('hex')).toBe(
            actual.attestation.artifactDigest,
          )
          expect((await POST(request('POST', nativeDownloadCommand))).status).toBe(404)
          const nativeStatus = await builds.status(grant!, nativeRun.id)
          expect(nativeStatus).toMatchObject({
            state: 'succeeded',
            progress: 100,
            attestation: actual.attestation,
          })
          console.log(
            'ACTUAL ANDROID OWNER DOWNLOAD PROOF',
            JSON.stringify({
              output,
              runId: nativeRun.id,
              specDigest: actual.attestation.specDigest,
              artifactDigest: actual.attestation.artifactDigest,
              artifactBytes: nativeBytes.length,
              signerFingerprint: actual.attestation.signerFingerprint,
            }),
          )
        }
      }
      const submissionCommand = {
        action: 'submission-packet',
        siteId: scope.siteId,
        audience: 'reader',
        revision: 1,
        platform: 'android',
        idempotencyKey: randomUUID(),
      }
      const submissionResponse = await POST(request('POST', submissionCommand))
      expect(submissionResponse.status, await submissionResponse.clone().text()).toBe(200)
      const submission = await submissionResponse.json()
      expect(submission).toMatchObject({
        packet: {
          schema: 1,
          platform: 'android',
          readiness: 'blocked',
          submission: { state: 'not-submitted' },
          artifact: null,
          source: { permissions: expect.arrayContaining(['android.permission.INTERNET']) },
        },
      })
      expect(await (await POST(request('POST', submissionCommand))).json()).toEqual(submission)
      const submissionQuery =
        '?site=' + scope.siteId + '&audience=reader&submissionPacket=' + submission.id
      expect(await (await GET(request('GET', undefined, submissionQuery))).json()).toEqual(
        submission,
      )
      expect(
        (await POST(request('POST', { ...submissionCommand, platform: 'ios' }))).status,
      ).not.toBe(200)
      expect(
        (await GET(request('GET', undefined, submissionQuery.replace(scope.siteId, foreignId))))
          .status,
      ).toBe(404)
      const signingCommand = {
        action: 'signing-profile',
        siteId: scope.siteId,
        audience: 'reader',
        revision: 1,
        channel: 'android-direct',
        expectedProfileRevision: 0,
        certificateFingerprint: createHash('sha256')
          .update('disposable public fixture fingerprint')
          .digest('hex'),
        active: true,
        idempotencyKey: randomUUID(),
      }
      const signingResponse = await POST(request('POST', signingCommand))
      expect(signingResponse.status, await signingResponse.clone().text()).toBe(200)
      const signingBody = await signingResponse.json()
      expect(signingBody).toMatchObject({
        profile: {
          revision: 1,
          channel: 'android-direct',
          certificateFingerprint: signingCommand.certificateFingerprint,
          active: true,
          verified: false,
        },
        signerConfigured: false,
      })
      expect(await (await POST(request('POST', signingCommand))).json()).toEqual(signingBody)
      expect(
        (await POST(request('POST', { ...signingCommand, certificateFingerprint: 'a'.repeat(64) })))
          .status,
      ).toBe(409)
      expect(
        (
          await POST(
            request('POST', {
              ...signingCommand,
              idempotencyKey: randomUUID(),
              expectedProfileRevision: 1,
              certificateFingerprint: 'b'.repeat(64),
            }),
          )
        ).status,
      ).toBe(409)
      const signingQuery = '?site=' + scope.siteId + '&audience=reader&signingProfiles=1'
      const signingReadback = await GET(request('GET', undefined, signingQuery))
      expect(signingReadback.status).toBe(200)
      expect(await signingReadback.json()).toMatchObject({
        profiles: [signingBody.profile],
        signerConfigured: false,
      })
      const disabledSigning = await POST(
        request('POST', {
          ...signingCommand,
          active: false,
          expectedProfileRevision: 1,
          idempotencyKey: randomUUID(),
        }),
      )
      expect(disabledSigning.status).toBe(200)
      expect(await disabledSigning.json()).toMatchObject({
        profile: { revision: 2, active: false, verified: false },
      })
      const oldSigning = await POST(request('POST', signingCommand))
      expect(oldSigning.status).toBe(200)
      expect(await oldSigning.json()).toEqual(signingBody)
      expect(await (await GET(request('GET', undefined, signingQuery))).json()).toMatchObject({
        profiles: [{ revision: 2, active: false }],
        signerConfigured: false,
      })
      const newer = await createPasskeySession(
        { id: admin.id, email: admin.email },
        localConfig.payloadSecret,
        async (sid, expires) => {
          await payload.db.pool.query(
            'INSERT INTO admin_sessions(id,user_id,expires_at) VALUES($1,$2,$3)',
            [sid, admin.id, expires],
          )
        },
      )
      const next = await issueBuildAuthority(payload, app, {
        actorId: admin.id,
        sessionId: newer.sessionId,
      })
      expect(next?.permissionRevision).toBe(grant!.permissionRevision + 1)
      expect(await authorizeBuildScope(payload, grant!)).toBe(false)
      expect(await authorizeBuildScope(payload, next!)).toBe(true)
      await payload.db.pool.query('UPDATE admin_sessions SET revoked_at=now() WHERE id=$1', [
        newer.sessionId,
      ])
      expect(await authorizeBuildScope(payload, next!)).toBe(false)
      expect((await POST(request('POST', { ...sourceCommand, revision: 2 }))).status).toBe(409)
      expect(
        (await POST(request('POST', { ...sourceCommand, siteId: foreignId }))).status,
      ).not.toBe(200)
      await payload.update({
        collection: 'media-assets',
        id: assetId,
        overrideAccess: true,
        data: { originalExportAllowed: false },
      })
      try {
        expect((await POST(request('POST', sourceCommand))).status).not.toBe(200)
      } finally {
        await payload.update({
          collection: 'media-assets',
          id: assetId,
          overrideAccess: true,
          data: { originalExportAllowed: true },
        })
      }
      const pair = await (
        await POST(
          request('POST', { action: 'pair-preview', siteId: scope.siteId, audience: 'reader' }),
        )
      ).json()
      expect(
        (
          await POST(
            request('POST', {
              action: 'redeem-preview',
              siteId: scope.siteId,
              token: pair.pair.token,
            }),
          )
        ).status,
      ).toBe(200)
      expect(
        (
          await POST(
            request('POST', {
              action: 'redeem-preview',
              siteId: scope.siteId,
              token: pair.pair.token,
            }),
          )
        ).status,
      ).toBe(404)
      await payload.update({
        collection: 'media-assets',
        id: assetId,
        data: { rightsStatus: 'restricted' },
        overrideAccess: true,
      })
      expect((await POST(request('POST', exp))).status).toBe(422)
    },
    process.env.APP_PRO_FIXTURE_ANDROID_TOOLCHAIN ? 20 * 60_000 : 60_000,
  )
  it('refuses signed-out site reads without disclosing other memberships', async () => {
    expect((await GET(new Request(base + '/api/admin/app-builder' + requestBase))).status).toBe(404)
    const command = {
      action: 'community-terms',
      siteId: scope.siteId,
      expectedVersion: 1,
      idempotencyKey: randomUUID(),
      text: 'Unauthorized fixture.',
    }
    expect(
      (
        await POST(
          new Request(base + '/api/admin/app-builder', {
            method: 'POST',
            headers: { host, origin: base, 'content-type': 'application/json' },
            body: JSON.stringify(command),
          }),
        )
      ).status,
    ).toBe(404)
    expect(
      (
        await POST(
          new Request(base + '/api/admin/app-builder', {
            method: 'POST',
            headers: {
              host,
              origin: 'https://foreign.example.test',
              cookie: 'renegade-passkey=' + token,
              'content-type': 'application/json',
            },
            body: JSON.stringify(command),
          }),
        )
      ).status,
    ).toBe(404)
  })
})
