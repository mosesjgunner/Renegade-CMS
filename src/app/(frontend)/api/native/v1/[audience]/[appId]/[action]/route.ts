import config from '@payload-config'
import { getPayload } from 'payload'
import { z } from 'zod'
import { readBoundedText } from '@/modules/core/external-boundary'
import { enforceAuthRateLimit } from '@/modules/identity/member-identity'
import { audienceClientKey } from '@/modules/audience/public-rate-limit'
import {
  appNativePool,
  checkNativeActor,
  nativeBrowserActor,
  resolveNativeApp,
} from '@/modules/app-builder/native-authority'
import { nativeArticles, nativeCapabilities } from '@/modules/app-builder/native-capabilities'
import {
  nativeReaderArticle,
  nativeReaderSearch,
  nativeReaderPodcasts,
  readerEtag,
} from '@/modules/app-builder/native-reader'
import {
  NativeAuthorizationStore,
  NativeAuthorizeInput,
  NativeExchangeInput,
} from '@/modules/app-builder/native-grants'
import {
  nativeProtectedPodcastAudio,
  nativeProtectedPodcasts,
} from '@/modules/app-builder/native-protected-podcast'
import {
  nativeRooms,
  nativeRoom,
  nativeThreads,
  nativeThread,
} from '@/modules/app-builder/native-community'
import {
  nativeCommunityRelation,
  nativeCommunitySafety,
  nativeCommunityRelations,
  updateNativeCommunityRelation,
  reportNativeCommunity,
} from '@/modules/app-builder/native-community-write'
import {
  nativeTerms,
  nativeForums,
  acceptNativeTerms,
  postNativeCommunity,
} from '@/modules/app-builder/native-community-posting'
import {
  readNativePushPreferences,
  updateNativePushPreferences,
} from '@/modules/app-builder/native-push-consent'
import { nativeFixturePushTap } from '@/modules/app-builder/native-push-jobs'
import { nativeInboxStream } from '@/modules/app-builder/native-inbox-stream'
import {
  nativeInboxAuthority,
  nativeInbox,
  nativeInboxNotice,
} from '@/modules/app-builder/native-inbox'
import { markNativeInboxRead } from '@/modules/app-builder/native-inbox-write'
import { nativeMembershipAccess } from '@/modules/app-builder/native-membership'
import {
  nativeStoreReview,
  nativeStoreReviewConfigured,
} from '@/modules/app-builder/native-store-review'
import {
  nativeStorePrepare,
  nativeStoreBrowser,
  nativeStoreSignInPath,
} from '@/modules/app-builder/native-store-handoff'
import { formatMinorMoney } from '@/modules/commerce/money'
import { nativeProtectedArticle } from '@/modules/app-builder/native-protected-reader'
import { nativeSelfProfile, updateNativeSelfProfile } from '@/modules/app-builder/native-account'
import {
  staffPublishBrowser,
  staffPublishSignInPath,
  staffPublishOriginSupported,
} from '@/modules/app-builder/native-staff-publish'
import { nativeStaffEditorial } from '@/modules/app-builder/native-staff-editorial'
import { nativeStaffJobActions } from '@/modules/app-builder/native-staff-job-actions'
import { nativeStaffUpload } from '@/modules/app-builder/native-staff-upload'
import { readBoundedUploadBody, uploadChunkLimit } from '@/modules/media/upload-staging'
import { MediaWorkflowError } from '@/modules/media/workflow'
import { nativeStaffModeration } from '@/modules/app-builder/native-staff-moderation'
import { nativeStaffDrafts } from '@/modules/app-builder/native-staff-drafts'
import { nativeStaffDashboard } from '@/modules/app-builder/native-staff-dashboard'
import { validNativeAuthorize } from '@/modules/app-builder/native-access'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
type Context = { params: Promise<{ audience: string; appId: string; action: string }> }
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
const hidden = () => json({ error: 'Native app access unavailable.' }, 404)
const invalid = () => json({ error: 'Invalid native request.' }, 400)
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const UUID = z.string().uuid()
const bearer = (request: Request) =>
  request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] ?? ''
const esc = (v: string) =>
  v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const html = (body: string, status = 200) =>
  new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connect app</title><main>' +
      body +
      '</main></html>',
    {
      status,
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        'X-Frame-Options': 'DENY',
      },
    },
  )
async function context(request: Request, ctx: Context) {
  const { audience, appId, action } = await ctx.params
  const payload = await getPayload({ config })
  const spec = await resolveNativeApp(payload, request.headers.get('host'), audience, appId)
  if (!spec) return null
  const store = new NativeAuthorizationStore(appNativePool(payload))
  const check = (actor: Parameters<typeof checkNativeActor>[2]) =>
    checkNativeActor(payload, spec, actor)
  const path = '/api/native/v1/' + spec.audience + '/' + spec.appId
  return { payload, spec, store, check, path, action }
}
export async function GET(request: Request, ctx: Context) {
  try {
    const c = await context(request, ctx)
    if (!c) return hidden()
    const { payload, spec, store, check, path, action } = c
    if (action === 'capabilities') {
      const physicalCartReview = await nativeStoreReviewConfigured(payload, spec)
      return json({
        ...nativeCapabilities(
          spec,
          new Date(),
          Boolean(payload.collections['podcast-episodes'] && payload.collections['podcast-shows']),
          physicalCartReview,
        ),
        ...(spec.audience === 'reader' && spec.features.includes('store')
          ? { storefront: { physicalCartReview, digitalPurchases: false } }
          : {}),
      })
    }
    if (action === 'store-confirm') {
      const q = new URL(request.url).searchParams,
        id = q.get('handoff') ?? ''
      if (
        spec.audience !== 'reader' ||
        !spec.features.includes('store') ||
        q.size !== 1 ||
        !UUID.safeParse(id).success ||
        request.headers.has('authorization')
      )
        return hidden()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      if (!actor)
        return html(
          '<h1>Sign in to review your physical cart</h1><p>Use the same member account as the app. Nothing is purchased automatically.</p><a href="' +
            esc(nativeStoreSignInPath(spec, id)) +
            '">Sign in</a>',
          428,
        )
      const result = await nativeStoreBrowser(payload, spec, actor, id, false)
      if (result.status !== 200 || !result.lines)
        return result.status === 404
          ? hidden()
          : json({ error: 'Cart changed. Review the current cart in your app.' }, result.status)
      if (result.confirmed)
        return html(
          '<h1>Cart review confirmed</h1><p>Nothing has been purchased.</p><a href="/cart">Continue to cart</a>',
        )
      const lines = result.lines
        .map(
          (line) =>
            '<li>' +
            esc(line.title) +
            ' × ' +
            line.quantity +
            ' (' +
            esc(formatMinorMoney(line.unitPriceMinor, line.currency, spec.locale)) +
            ' per item)</li>',
        )
        .join('')
      return html(
        '<h1>Review physical cart</h1><ul>' +
          lines +
          '</ul><p>Tax, shipping and discounts are reviewed in the ordinary checkout. This action does not place an order or collect payment.</p><form method="post" action="' +
          esc(path + '/store-confirm') +
          '"><input type="hidden" name="handoff" value="' +
          esc(id) +
          '"><button type="submit">Continue to cart</button></form>',
      )
    }
    if (action === 'publish-confirm') {
      const query = new URL(request.url).searchParams
      const id = query.get('intent') ?? ''
      if (
        spec.audience !== 'staff' ||
        !staffPublishOriginSupported(spec) ||
        query.size !== 1 ||
        !UUID.safeParse(id).success ||
        request.headers.has('authorization')
      )
        return hidden()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      const result = actor
        ? await staffPublishBrowser(payload, spec, actor, id, false)
        : { status: 428 }
      if (result.status === 428)
        return html(
          '<h1>Verify this publication with a passkey</h1><p>Use a new passkey sign-in, then review the exact revision. This does not publish automatically.</p><a href="' +
            esc(staffPublishSignInPath(spec, id)) +
            '">Sign in with passkey</a>',
          428,
        )
      if (result.status !== 200 || !result.title || !result.revisionId) return hidden()
      if (result.confirmed)
        return html(
          '<h1>Revision confirmed</h1><p>Return to your staff app to review and explicitly publish. Nothing has been published yet.</p>',
        )
      return html(
        '<h1>Confirm publication of ' +
          esc(result.title) +
          '</h1><p>Approved revision: ' +
          esc(result.revisionId) +
          '</p><p>This confirmation permits only this exact revision. Return to your staff app to publish it.</p><form method="post" action="' +
          esc(path + '/publish-confirm') +
          '"><input type="hidden" name="intent" value="' +
          esc(id) +
          '"><button type="submit">Confirm this revision</button></form><p>Close this page to cancel.</p>',
      )
    }
    if (action === 'consent') {
      const id = new URL(request.url).searchParams.get('request') ?? ''
      if (!(await store.inspect(spec, id))) return hidden()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) {
        const next = path + '/consent?request=' + encodeURIComponent(id)
        const signin =
          (spec.audience === 'reader' ? '/member-auth' : '/login') +
          '?next=' +
          encodeURIComponent(next)
        return html(
          '<h1>Sign in to connect ' +
            esc(spec.name) +
            '</h1><p>Use your existing ' +
            esc(spec.audience) +
            ' account. Only members or operators with current access to this site can connect.</p><a href="' +
            esc(signin) +
            '">Sign in</a>',
        )
      }
      return html(
        '<h1>Connect ' +
          esc(spec.name) +
          '?</h1><p>Allow this ' +
          esc(spec.audience) +
          ' app to use your current account on this site. You can revoke the device or sign out later. No passwords are shared.</p><form method="post" action="' +
          esc(path + '/confirm') +
          '"><input type="hidden" name="request" value="' +
          esc(id) +
          '"><button type="submit">Allow app connection</button></form><p>Close this page to cancel.</p>',
      )
    }
    if (action === 'devices') {
      const actor = request.headers.has('authorization')
        ? await store.authenticate(spec, bearer(request), check)
        : await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) return hidden()
      const devices = await store.listDevices(spec, actor, check)
      return devices ? json({ devices }) : hidden()
    }
    if (action === 'session') {
      const actor = await store.authenticate(spec, bearer(request), check)
      return actor
        ? json({
            deviceId: actor.deviceId,
            audience: actor.audience,
            siteId: spec.siteId,
            appId: spec.appId,
          })
        : hidden()
    }
    if (action === 'staff-editorial' || action === 'staff-proposals') {
      const query = new URL(request.url).searchParams
      if (spec.audience !== 'staff') return hidden()
      if (
        query.size !== (action === 'staff-proposals' && query.has('proposalId') ? 3 : 2) ||
        query.getAll('id').length !== 1 ||
        query.getAll('permissionRevision').length !== 1
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffEditorial(payload, spec, actor, bearer(request), {
        action: action === 'staff-proposals' ? 'proposal-read' : 'read',
        ...(action === 'staff-proposals' && query.has('proposalId')
          ? { proposalId: query.get('proposalId') }
          : {}),
        articleId: query.get('id'),
        specRevision: spec.revision,
        permissionRevision: Number(query.get('permissionRevision')),
      })
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Reload current editorial access.' }, result.status)
    }
    if (action === 'staff-jobs') {
      if (spec.audience !== 'staff') return hidden()
      const q = new URL(request.url).searchParams
      const epoch = q.get('permissionRevision'),
        after = q.get('after')
      if (
        [...q.keys()].some(
          (k) => !['permissionRevision', 'after'].includes(k) || q.getAll(k).length !== 1,
        ) ||
        (epoch !== null && !/^[1-9][0-9]{0,9}$/.test(epoch)) ||
        (after !== null && (!UUID.safeParse(after).success || epoch === null))
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffJobActions(payload, spec, actor, bearer(request), {
        action: 'list',
        specRevision: spec.revision,
        ...(epoch !== null ? { permissionRevision: Number(epoch) } : {}),
        ...(after ? { after } : {}),
      })
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Job access changed. Reload.' }, result.status)
    }
    if (action === 'staff-upload') {
      if (spec.audience !== 'staff') return hidden()
      const q = new URL(request.url).searchParams
      const id = q.get('uploadId'),
        epoch = q.get('permissionRevision')
      if (
        [...q.keys()].some(
          (k) => !['uploadId', 'permissionRevision'].includes(k) || q.getAll(k).length !== 1,
        ) ||
        (id !== null && (!UUID.safeParse(id).success || epoch === null)) ||
        (epoch !== null && !/^[1-9][0-9]{0,9}$/.test(epoch))
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffUpload(
        payload,
        spec,
        actor,
        bearer(request),
        id
          ? {
              action: 'status',
              specRevision: spec.revision,
              permissionRevision: Number(epoch),
              uploadId: id,
            }
          : {
              action: 'list',
              specRevision: spec.revision,
              ...(epoch !== null ? { permissionRevision: Number(epoch) } : {}),
            },
      )
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Upload access or state changed.' }, result.status)
    }
    if (action === 'staff-moderation') {
      if (spec.audience !== 'staff') return hidden()
      const q = new URL(request.url).searchParams
      const roomId = q.get('roomId'),
        epoch = q.get('permissionRevision'),
        after = q.get('after'),
        sequence = q.get('afterSequence')
      const keys = roomId
        ? ['roomId', 'permissionRevision', 'afterSequence']
        : ['permissionRevision', 'after']
      if (
        [...q.keys()].some((k) => !keys.includes(k) || q.getAll(k).length !== 1) ||
        (roomId !== null && (!UUID.safeParse(roomId).success || epoch === null)) ||
        (epoch !== null && !/^[1-9][0-9]{0,9}$/.test(epoch)) ||
        (after !== null && (!UUID.safeParse(after).success || epoch === null)) ||
        (sequence !== null && !/^[0-9]{1,10}$/.test(sequence))
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffModeration(
        payload,
        spec,
        actor,
        bearer(request),
        roomId
          ? {
              action: 'review',
              specRevision: spec.revision,
              permissionRevision: Number(epoch),
              roomId,
              ...(sequence !== null ? { afterSequence: Number(sequence) } : {}),
            }
          : {
              action: 'rooms',
              specRevision: spec.revision,
              ...(epoch !== null ? { permissionRevision: Number(epoch) } : {}),
              ...(after ? { after } : {}),
            },
      )
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Reload current room moderation access.' }, result.status)
    }
    if (action === 'staff-drafts') {
      if (spec.audience !== 'staff') return hidden()
      const query = new URL(request.url).searchParams
      if (
        [...query.keys()].some((key) => !['permissionRevision', 'cursor'].includes(key)) ||
        query.getAll('permissionRevision').length > 1 ||
        query.getAll('cursor').length > 1
      )
        return invalid()
      const revision = query.get('permissionRevision')
      if (revision !== null && !/^[1-9][0-9]{0,9}$/.test(revision)) return invalid()
      const cursor = query.get('cursor')
      if (cursor !== null && (revision === null || !/^[A-Za-z0-9_-]{86}$/.test(cursor)))
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffDrafts(
        payload,
        spec,
        actor,
        {
          cursor,
          permissionRevision: revision === null ? null : Number(revision),
        },
        async () => {
          const active = await resolveNativeApp(
            payload,
            request.headers.get('host'),
            'staff',
            spec.appId,
          )
          if (!active || active.revision !== spec.revision || active.origin !== spec.origin)
            return false
          const current = await store.authenticate(active, bearer(request), check)
          return current?.deviceId === actor.deviceId
        },
      )
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Reload current editorial access.' }, result.status)
    }
    if (action === 'staff-dashboard') {
      if (spec.audience !== 'staff') return hidden()
      const query = new URL(request.url).searchParams
      if (query.size > 1 || (query.size && !query.has('permissionRevision'))) return invalid()
      const revision = query.get('permissionRevision')
      if (revision !== null && !/^[1-9][0-9]{0,9}$/.test(revision)) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeStaffDashboard(payload, spec, actor, async () => {
        const active = await resolveNativeApp(
          payload,
          request.headers.get('host'),
          'staff',
          spec.appId,
        )
        if (!active || active.revision !== spec.revision || active.origin !== spec.origin)
          return false
        const current = await store.authenticate(active, bearer(request), check)
        return current?.deviceId === actor.deviceId
      })
      if (!data) return hidden()
      if (revision !== null && Number(revision) !== data.permissionRevision)
        return json({ error: 'Staff permissions changed. Reload the dashboard.' }, 409)
      return json(data)
    }
    if (action === 'profile') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeSelfProfile(payload, spec, actor)
      return data ? json(data) : hidden()
    }
    if (
      ['community-threads', 'community-thread', 'community-rooms', 'community-room'].includes(
        action,
      )
    ) {
      const query = new URL(request.url).searchParams
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      let data: unknown
      if (action === 'community-rooms') {
        if (query.size) return invalid()
        data = await nativeRooms(payload, spec, actor)
      } else if (action === 'community-threads') {
        if (query.size > 1 || [...query.keys()].some((k) => k !== 'page')) return invalid()
        data = await nativeThreads(payload, spec, actor, Number(query.get('page') ?? 1))
      } else {
        const key = action === 'community-room' ? 'after' : 'page'
        if (
          query.getAll('id').length !== 1 ||
          query.getAll(key).length > 1 ||
          [...query.keys()].some((k) => k !== 'id' && k !== key)
        )
          return invalid()
        data =
          action === 'community-room'
            ? await nativeRoom(payload, spec, actor, query.get('id')!, Number(query.get(key) ?? 0))
            : await nativeThread(
                payload,
                spec,
                actor,
                query.get('id')!,
                Number(query.get(key) ?? 1),
              )
      }
      return data ? json(data) : hidden()
    }
    if (action === 'community-safety') {
      const query = new URL(request.url).searchParams
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const selector =
        query.size === 1 && query.has('relationId')
          ? { relationId: query.get('relationId') }
          : query.size === 3 &&
              ['threadId', 'postId', 'page'].every((k) => query.getAll(k).length === 1)
            ? {
                post: {
                  threadId: query.get('threadId'),
                  postId: query.get('postId'),
                  page: Number(query.get('page')),
                },
              }
            : null
      if (!selector) return invalid()
      const data = await nativeCommunitySafety(payload, spec, actor, selector)
      return data ? json(data) : hidden()
    }
    if (action === 'community-relationships') {
      const query = new URL(request.url).searchParams
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      if (query.size > 1 || [...query.keys()].some((k) => k !== 'target')) return invalid()
      const data = query.has('target')
        ? await nativeCommunityRelation(payload, spec, actor, query.get('target')!)
        : await nativeCommunityRelations(payload, spec, actor)
      return data ? json(data) : hidden()
    }
    if (action === 'community-terms' || action === 'community-forums') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data =
        action === 'community-terms'
          ? await nativeTerms(payload, spec, actor)
          : await nativeForums(payload, spec, actor)
      return data ? json(data) : hidden()
    }
    if (action === 'push-preferences') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await readNativePushPreferences(payload, spec, actor)
      return data ? json(data) : hidden()
    }
    if (action === 'push-tap') {
      const query = new URL(request.url).searchParams
      if (query.size !== 1 || query.getAll('id').length !== 1) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeFixturePushTap(payload, spec, actor, query.get('id')!)
      const current = await store.authenticate(spec, bearer(request), check)
      return data && current?.deviceId === actor.deviceId ? json(data) : hidden()
    }
    if (action === 'inbox-notice') {
      const query = new URL(request.url).searchParams
      if (query.size !== 1 || query.getAll('id').length !== 1) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeInboxNotice(payload, spec, actor, query.get('id')!)
      return data ? json(data) : hidden()
    }
    if (action === 'inbox-stream') {
      if (new URL(request.url).searchParams.size) return invalid()
      const access = bearer(request)
      const actor = await store.authenticate(spec, access, check)
      if (!actor || !(await nativeInboxAuthority(payload, spec, actor))) return hidden()
      return nativeInboxStream({
        siteId: spec.siteId,
        memberId: actor.actorId,
        signal: request.signal,
        authorize: async () => {
          const currentSpec = await resolveNativeApp(
            payload,
            request.headers.get('host'),
            spec.audience,
            spec.appId,
          )
          if (
            !currentSpec ||
            currentSpec.revision !== spec.revision ||
            currentSpec.origin !== spec.origin ||
            currentSpec.siteId !== spec.siteId
          )
            return false
          const current = await store.authenticate(currentSpec, access, check)
          return Boolean(
            current &&
              current.deviceId === actor.deviceId &&
              (await nativeInboxAuthority(payload, currentSpec, current)),
          )
        },
      })
    }
    if (action === 'inbox') {
      const query = new URL(request.url).searchParams
      if (query.size > 1 || [...query.keys()].some((k) => k !== 'cursor')) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeInbox(payload, spec, actor, query.get('cursor'))
      const current = await store.authenticate(spec, bearer(request), check)
      return data && current?.deviceId === actor.deviceId ? json(data) : hidden()
    }
    if (action === 'store-review') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeStoreReview(payload, spec, actor)
      const current = await store.authenticate(spec, bearer(request), check)
      return data && current?.deviceId === actor.deviceId ? json(data) : hidden()
    }
    if (action === 'membership') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeMembershipAccess(payload, spec, actor)
      return data ? json(data) : hidden()
    }
    if (action === 'protected-podcasts') {
      const query = new URL(request.url).searchParams
      if (query.size > 1 || [...query.keys()].some((k) => k !== 'page')) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeProtectedPodcasts(
        payload,
        spec,
        actor,
        Number(query.get('page') ?? 1),
      )
      return data ? json(data) : hidden()
    }
    if (action === 'protected-podcast-audio') {
      const query = new URL(request.url).searchParams
      if (query.size !== 1 || query.getAll('id').length !== 1) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      return await nativeProtectedPodcastAudio(
        payload,
        spec,
        actor,
        query.get('id')!,
        request.headers.get('range'),
        request.headers.get('x-renegade-audio-revision'),
      )
    }
    if (action === 'protected-article') {
      const query = new URL(request.url).searchParams
      if (query.size !== 1 || query.getAll('path').length !== 1) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const data = await nativeProtectedArticle(payload, spec, actor, query.get('path')!)
      // No public ETag or conditional 304 for protected content.
      return data ? json(data) : hidden()
    }
    if (action === 'articles') {
      const supplied = request.headers.has('authorization')
      const actor = supplied ? await store.authenticate(spec, bearer(request), check) : null
      if (supplied && !actor) return hidden()
      const articles = await nativeArticles(payload, spec, actor)
      return articles ? json({ articles }) : hidden()
    }
    if (['article', 'search', 'podcasts'].includes(action)) {
      const supplied = request.headers.has('authorization')
      if (supplied && !(await store.authenticate(spec, bearer(request), check))) return hidden()
      const query = new URL(request.url).searchParams
      let data: unknown = null
      if (action === 'article') {
        if (query.size !== 1) return invalid()
        const id = query.get('id'),
          path = query.get('path')
        if ((id === null) === (path === null)) return invalid()
        data = await nativeReaderArticle(payload, spec, id !== null ? { id } : { path: path! })
      } else if (action === 'podcasts') {
        if (query.size !== 0) return invalid()
        data = await nativeReaderPodcasts(payload, spec)
      } else {
        if (
          query.size < 1 ||
          query.size > 2 ||
          [...query.keys()].some((k) => k !== 'q' && k !== 'page') ||
          query.getAll('q').length !== 1 ||
          query.getAll('page').length > 1
        )
          return invalid()
        const q = query.get('q') ?? '',
          page = Number(query.get('page') ?? '1')
        if (!q.trim() || q.length > 120 || !Number.isInteger(page) || page < 1 || page > 100)
          return invalid()
        const throttle = await enforceAuthRateLimit(
          payload,
          'native-reader:' + spec.siteId + ':' + audienceClientKey(request.headers),
        )
        if (!throttle.allowed) return json({ error: 'Too many requests. Try again shortly.' }, 429)
        data = await nativeReaderSearch(payload, spec, q, page)
      }
      if (data === null) return hidden()
      const etag = readerEtag(data)
      if (request.headers.get('if-none-match') === etag)
        return new Response(null, { status: 304, headers: { ...headers, ETag: etag } })
      return Response.json(data, { status: 200, headers: { ...headers, ETag: etag } })
    }
    return hidden()
  } catch {
    return hidden()
  }
}
export async function POST(request: Request, ctx: Context) {
  try {
    const c = await context(request, ctx)
    if (!c) return hidden()
    const { payload, spec, store, check, path, action } = c
    const throttle = await enforceAuthRateLimit(
      payload,
      'native:' + spec.siteId + ':' + audienceClientKey(request.headers),
    )
    if (!throttle.allowed)
      return Response.json(
        { error: 'Too many requests. Try again shortly.' },
        { status: 429, headers: { ...headers, 'Retry-After': String(throttle.retryAfter) } },
      )
    const text = await readBoundedText(request, 4096).catch(() => null)
    if (text === null) return invalid()
    if (action === 'store-confirm') {
      if (
        spec.audience !== 'reader' ||
        !spec.features.includes('store') ||
        request.headers.has('authorization') ||
        new URL(request.url).searchParams.size ||
        request.headers.get('origin') !== spec.origin ||
        !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')
      )
        return hidden()
      const params = new URLSearchParams(text),
        id = params.get('handoff') ?? ''
      if (params.size !== 1 || !UUID.safeParse(id).success) return invalid()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) return hidden()
      const result = await nativeStoreBrowser(payload, spec, actor, id, true)
      return result.status === 200
        ? new Response(null, { status: 303, headers: { ...headers, Location: '/cart' } })
        : result.status === 404
          ? hidden()
          : json({ error: 'Cart changed. Review the current cart in your app.' }, result.status)
    }
    if (action === 'publish-confirm') {
      if (
        spec.audience !== 'staff' ||
        !staffPublishOriginSupported(spec) ||
        request.headers.has('authorization') ||
        new URL(request.url).searchParams.size ||
        request.headers.get('origin') !== spec.origin ||
        !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')
      )
        return hidden()
      const params = new URLSearchParams(text),
        id = params.get('intent') ?? ''
      if (params.size !== 1 || !UUID.safeParse(id).success) return invalid()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) return hidden()
      const result = await staffPublishBrowser(payload, spec, actor, id, true)
      return result.status === 200
        ? html(
            '<h1>Revision confirmed</h1><p>Return to your staff app to review and explicitly publish. Nothing has been published yet.</p>',
          )
        : result.status === 428
          ? html(
              '<h1>New passkey sign-in required</h1><a href="' +
                esc(staffPublishSignInPath(spec, id)) +
                '">Sign in with passkey</a>',
              428,
            )
          : hidden()
    }
    if (action === 'confirm') {
      // The only cookie-authorized mutation demands exact same-origin form POST.
      if (
        request.headers.get('origin') !== spec.origin ||
        !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')
      )
        return hidden()
      const params = new URLSearchParams(text),
        id = params.get('request') ?? ''
      if (!UUID.safeParse(id).success || params.size !== 1) return invalid()
      const actor = await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) return hidden()
      const approval = await store.approve(spec, id, actor, check)
      if (!approval) return hidden()
      // Custom-scheme redirect carries only one-use PKCE-bound code and state.
      const location =
        approval.returnUri +
        '?' +
        new URLSearchParams({ code: approval.code, state: approval.state }).toString()
      return new Response(null, { status: 303, headers: { ...headers, Location: location } })
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) return invalid()
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return invalid()
    }
    if (action === 'store-handoff') {
      if (spec.audience !== 'reader' || new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStorePrepare(payload, spec, actor, bearer(request), input)
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json({ error: 'Cart review changed. Reload current cart.' }, result.status)
    }
    if (action === 'staff-editorial' || action === 'staff-proposals') {
      if (spec.audience !== 'staff') return hidden()
      if (
        new URL(request.url).searchParams.size ||
        !input ||
        typeof input !== 'object' ||
        !('action' in input) ||
        !(
          action === 'staff-proposals'
            ? ['proposal-decide']
            : ['submit', 'approve', 'publish-prepare', 'publish']
        ).includes(String(input.action))
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffEditorial(payload, spec, actor, bearer(request), input)
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  'Editorial action was not applied. Review current access, revision, workflow and publication confirmation.',
              },
              result.status,
            )
    }
    if (action === 'staff-jobs') {
      if (
        spec.audience !== 'staff' ||
        new URL(request.url).searchParams.size ||
        !input ||
        typeof input !== 'object' ||
        !('action' in input) ||
        input.action !== 'decide'
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffJobActions(payload, spec, actor, bearer(request), input)
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error: 'Job action not confirmed. Review current job, permission and worker state.',
              },
              result.status,
            )
    }
    if (action === 'staff-upload') {
      if (
        spec.audience !== 'staff' ||
        new URL(request.url).searchParams.size ||
        !input ||
        typeof input !== 'object' ||
        !('action' in input) ||
        !['create', 'finalize', 'cancel'].includes(String(input.action))
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffUpload(payload, spec, actor, bearer(request), input)
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json(
              { error: 'Upload not confirmed. Reload progress or retry exact request.' },
              result.status,
            )
    }
    if (action === 'staff-moderation') {
      if (
        spec.audience !== 'staff' ||
        new URL(request.url).searchParams.size ||
        !input ||
        typeof input !== 'object' ||
        !('action' in input) ||
        input.action !== 'decide'
      )
        return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await nativeStaffModeration(payload, spec, actor, bearer(request), input)
      return result.data
        ? json(result.data, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  'Moderation not applied. Review current room, permissions, target and reason.',
              },
              result.status,
            )
    }
    if (action === 'inbox-mark-read') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await markNativeInboxRead(payload, spec, actor, bearer(request), input)
      return result.receipt
        ? json(result.receipt, result.status)
        : result.status === 404
          ? hidden()
          : json(
              { error: 'Unable to mark notice read. Reload or retry the same request.' },
              result.status,
            )
    }
    if (action === 'push-preferences') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await updateNativePushPreferences(payload, spec, actor, bearer(request), input)
      return result.receipt
        ? json(result.receipt, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  result.status === 503
                    ? 'Push delivery is not configured.'
                    : 'Reload current notification preferences before retrying.',
              },
              result.status,
            )
    }
    if (['community-terms', 'community-thread-create', 'community-reply'].includes(action)) {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result =
        action === 'community-terms'
          ? await acceptNativeTerms(payload, spec, actor, bearer(request), input)
          : await postNativeCommunity(
              payload,
              spec,
              actor,
              bearer(request),
              action === 'community-thread-create' ? 'thread' : 'reply',
              input,
            )
      return result.receipt
        ? json(result.receipt, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  result.status === 409
                    ? 'Review current community terms, or reload changed request.'
                    : 'Community action unavailable.',
              },
              result.status,
            )
    }
    if (action === 'community-relationship' || action === 'community-report') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result =
        action === 'community-relationship'
          ? await updateNativeCommunityRelation(payload, spec, actor, bearer(request), input)
          : await reportNativeCommunity(payload, spec, actor, bearer(request), input)
      return 'receipt' in result
        ? json(result.receipt, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  result.status === 409
                    ? 'Request changed; reload before retrying.'
                    : 'Community action unavailable.',
              },
              result.status,
            )
    }
    if (action === 'profile') {
      if (new URL(request.url).searchParams.size) return invalid()
      const actor = await store.authenticate(spec, bearer(request), check)
      if (!actor) return hidden()
      const result = await updateNativeSelfProfile(payload, spec, actor, bearer(request), input)
      return result.receipt
        ? json(result.receipt, result.status)
        : result.status === 404
          ? hidden()
          : json(
              {
                error:
                  result.status === 409
                    ? 'Profile changed or request key already used. Reload before retrying.'
                    : 'Profile update unavailable.',
              },
              result.status,
            )
    }
    if (action === 'authorize') {
      const parsed = NativeAuthorizeInput.safeParse(input)
      if (!parsed.success || !validNativeAuthorize(spec, parsed.data)) return invalid()
      const id = await store.begin(spec, parsed.data)
      return json(
        { browserUrl: spec.origin + path + '/consent?request=' + encodeURIComponent(id) },
        201,
      )
    }
    if (action === 'exchange') {
      const parsed = NativeExchangeInput.safeParse(input)
      if (!parsed.success) return invalid()
      const result = await store.exchange(spec, parsed.data, check)
      return result ? json(result) : hidden()
    }
    if (action === 'refresh') {
      const parsed = z.strictObject({ refreshToken: token }).safeParse(input)
      if (!parsed.success) return invalid()
      const result = await store.refresh(spec, parsed.data.refreshToken, check)
      return result ? json(result) : hidden()
    }
    if (action === 'revoke-device') {
      const parsed = z.strictObject({ deviceId: UUID }).safeParse(input)
      if (!parsed.success) return invalid()
      const supplied = request.headers.has('authorization')
      if (!supplied && request.headers.get('origin') !== spec.origin) return hidden()
      const actor = supplied
        ? await store.authenticate(spec, bearer(request), check)
        : await nativeBrowserActor(payload, spec, request.headers)
      if (!actor) return hidden()
      return (await store.revokeDevice(spec, actor, parsed.data.deviceId, check))
        ? json({ revoked: true })
        : hidden()
    }
    if (action === 'logout') {
      if (!z.strictObject({}).safeParse(input).success) return invalid()
      return (await store.revoke(spec, bearer(request), check)) ? json({ revoked: true }) : hidden()
    }
    return hidden()
  } catch {
    return hidden()
  }
}

// Separate binary handler. Authenticate and validate unchanged scoped upload
// receipt before reading bytes, then re-authorize under the canonical lock.
export async function PUT(request: Request, ctx: Context) {
  try {
    const c = await context(request, ctx)
    if (!c || c.action !== 'staff-upload-chunk' || c.spec.audience !== 'staff') return hidden()
    const { payload, spec, store, check } = c
    const q = new URL(request.url).searchParams
    const uploadId = q.get('uploadId') ?? '',
      epoch = q.get('permissionRevision') ?? ''
    const range = request.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/)
    const index = request.headers.get('x-upload-chunk-index') ?? ''
    const checksum = request.headers.get('x-upload-chunk-sha256') ?? ''
    const key = request.headers.get('idempotency-key') ?? ''
    if (
      q.size !== 2 ||
      q.getAll('uploadId').length !== 1 ||
      q.getAll('permissionRevision').length !== 1 ||
      !UUID.safeParse(uploadId).success ||
      !/^[1-9][0-9]{0,9}$/.test(epoch) ||
      !range ||
      !/^\d{1,10}$/.test(index) ||
      !/^sha256:[0-9a-f]{64}$/.test(checksum) ||
      key !== uploadId + ':' + Number(index) ||
      request.headers.get('content-type') !== 'application/octet-stream'
    )
      return invalid()
    const start = Number(range[1]),
      end = Number(range[2]),
      total = Number(range[3]),
      length = end - start + 1
    if (
      ![start, end, total, length].every(Number.isSafeInteger) ||
      start < 0 ||
      end < start ||
      end >= total ||
      length < 1 ||
      length > uploadChunkLimit
    )
      return json({ error: 'Invalid bounded chunk range.' }, 413)
    const actor = await store.authenticate(spec, bearer(request), check)
    if (!actor) return hidden()
    const throttle = await enforceAuthRateLimit(
      payload,
      'native-upload:' + spec.siteId + ':' + actor.deviceId,
    )
    if (!throttle.allowed)
      return Response.json(
        { error: 'Too many upload requests. Retry shortly.' },
        { status: 429, headers: { ...headers, 'Retry-After': String(throttle.retryAfter) } },
      )
    const authority = { specRevision: spec.revision, permissionRevision: Number(epoch), uploadId }
    const preflight = await nativeStaffUpload(payload, spec, actor, bearer(request), {
      ...authority,
      action: 'status',
    })
    if (preflight.status !== 200 || !preflight.data)
      return preflight.status === 404
        ? hidden()
        : json({ error: 'Upload unavailable.' }, preflight.status)
    const session = (
      preflight.data as { session?: { state: string; chunkSize: number; expectedSize: number } }
    ).session
    if (
      !session ||
      !['open', 'failed'].includes(session.state) ||
      session.expectedSize !== total ||
      start !== Number(index) * session.chunkSize ||
      length !== Math.min(session.chunkSize, total - start)
    )
      return json({ error: 'Chunk does not match the upload session.' }, 409)
    const bytes = await readBoundedUploadBody(request, uploadChunkLimit, length)
    const result = await nativeStaffUpload(
      payload,
      spec,
      actor,
      bearer(request),
      {
        ...authority,
        action: 'chunk',
        idempotencyKey: key,
        index: Number(index),
        start,
        total,
        checksum,
      },
      bytes,
    )
    return result.data
      ? json(result.data, result.status)
      : result.status === 404
        ? hidden()
        : json(
            { error: 'Chunk not confirmed. Reload progress and retry the exact bytes.' },
            result.status,
          )
  } catch (e) {
    return e instanceof MediaWorkflowError
      ? json({ error: 'Invalid upload chunk.' }, e.status)
      : hidden()
  }
}
export const PATCH = PUT
