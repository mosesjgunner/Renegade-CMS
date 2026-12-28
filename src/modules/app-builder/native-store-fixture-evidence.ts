import { createHash, type KeyObject, verify } from 'node:crypto'
import { z } from 'zod'
import type { Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { NextResponse } from 'next/server'
import { AppSpecSchema, canonicalAppJSON } from './contracts'
import { commerceTransactionDb } from '../commerce/transactions'
import { commerceRelationId } from '../commerce/cart-access'
import { catalogProductFromDocument } from '../commerce/catalog'
import { ensureSubscriptionOrder } from '../commerce/subscription-order'
import { processVerifiedSubscriptionEvent } from '../commerce/subscription-event-processor'
import type {
  NormalizedSubscriptionEvent,
  RecurringPaymentProvider,
} from '../commerce/payment-provider'

const id = z.string().uuid(),
  ref = z
    .string()
    .min(1)
    .max(180)
    .regex(/^[A-Za-z0-9._:-]+$/),
  date = z.iso.datetime()
export const FixtureReceiptSchema = z.strictObject({
  environment: z.literal('fixture'),
  platform: z.enum(['android', 'ios']),
  packageId: z
    .string()
    .max(180)
    .regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){1,7}$/),
  siteId: id,
  appId: id,
  specRevision: z.number().int().positive(),
  territory: z.string().regex(/^[A-Z]{2}$/),
  storeProductId: ref,
  accountToken: ref,
  originalTransactionId: ref,
  transactionId: ref,
  eventId: ref,
  sequence: z.number().int().min(1).max(2147483647),
  kind: z.enum([
    'pending',
    'paid',
    'restored',
    'grace',
    'cancel-scheduled',
    'canceled',
    'refunded',
  ]),
  occurredAt: date,
  currentPeriodStart: date,
  currentPeriodEnd: date,
  amountMinor: z.string().regex(/^(0|[1-9][0-9]{0,11})$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
})
export type FixtureReceipt = z.infer<typeof FixtureReceiptSchema>
export const fixtureStoreDigest = (v: unknown) =>
  createHash('sha256').update(canonicalAppJSON(v)).digest('hex')
export const fixtureStoreProvider = (platform: FixtureReceipt['platform']) =>
  'native-store-fixture:' + platform
export const fixtureStoreIds = (
  r: Pick<
    FixtureReceipt,
    | 'platform'
    | 'packageId'
    | 'originalTransactionId'
    | 'accountToken'
    | 'transactionId'
    | 'eventId'
  >,
) => {
  const scope = [r.platform, r.packageId, 'fixture']
  return {
    original: fixtureStoreDigest([...scope, 'original', r.originalTransactionId]),
    account: fixtureStoreDigest([...scope, 'account', r.accountToken]),
    transaction: fixtureStoreDigest([...scope, 'transaction', r.transactionId]),
    event: fixtureStoreDigest([...scope, 'event', r.eventId]),
  }
}
const fail = (status: number) =>
  NextResponse.json({ error: 'Fixture store evidence unavailable.' }, { status })
const response = (state: string, status = 202) =>
  NextResponse.json({ received: true, fixture: true, state }, { status })
type Binding = {
  link_id: string
  member_id: string
  subscription_id: string
  product_id: string
  offer_id: string
  offer_version: number
  plan_revision_id: string
  merchant_id: string
  spec: unknown
  spec_digest: string
}
/** This deliberately cannot serve public requests, register a payment provider,
 * or verify actual Apple/Google transactions. Test harness supplies its own P256
 * public key; live/sandbox adapters need independently reviewed provider proof. */
export async function acceptFixtureStoreEvidence(
  payload: Payload,
  fixturePublicKey: KeyObject,
  raw: string,
  signature: string,
): Promise<NextResponse> {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_FIXTURE_SEED !== 'true')
    return fail(404)
  const dbName = (
    await payload.db.pool.query<{ name: string }>('SELECT current_database() AS name')
  ).rows[0]?.name
  if (!dbName?.endsWith('_release_acceptance')) return fail(404)
  if (
    raw.length > 16_384 ||
    !/^[A-Za-z0-9_-]{80,100}$/.test(signature) ||
    fixturePublicKey.type !== 'public' ||
    fixturePublicKey.asymmetricKeyType !== 'ec' ||
    fixturePublicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  )
    return fail(400)
  try {
    if (
      !verify(
        'sha256',
        Buffer.from(raw),
        { key: fixturePublicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      )
    )
      return fail(401)
  } catch {
    return fail(401)
  }
  let parsed: ReturnType<typeof FixtureReceiptSchema.safeParse>
  try {
    parsed = FixtureReceiptSchema.safeParse(JSON.parse(raw))
  } catch {
    return fail(400)
  }
  if (!parsed.success) return fail(400)
  const r = parsed.data,
    now = Date.now(),
    start = Date.parse(r.currentPeriodStart),
    end = Date.parse(r.currentPeriodEnd),
    occurred = Date.parse(r.occurredAt)
  if (
    !(start < end) ||
    occurred > now + 60_000 ||
    end - start > 366 * 86400_000 ||
    ((r.kind === 'paid' || r.kind === 'restored') && end <= now)
  )
    return fail(400)
  const digests = fixtureStoreIds(r),
    provider = fixtureStoreProvider(r.platform),
    rawDigest = createHash('sha256').update(raw).digest('hex')
  const subscriptionRef = 'fixture-sub:' + digests.original,
    customerRef = 'fixture-account:' + digests.account,
    invoiceRef = 'fixture-invoice:' + digests.transaction
  // Existing signed financial obligations are reconciled even when sales, the
  // merchant, member, or current app revision is disabled. Validate the immutable
  // linked historical spec, agreement and product mapping, not current UI state.
  // Resolve an authoritative link before dispatch; re-resolve and lock it inside
  // the canonical provider transaction before any event/entitlement mutation.
  const match = await payload.db.pool.query<{ subscription_id: string }>(
    `SELECT l.subscription_id FROM app_builder_store_fixture_links l JOIN app_builder_store_fixture_mappings m ON m.id=l.mapping_id
 WHERE l.provider_key=$1 AND l.original_digest=$2 AND l.account_digest=$3 AND m.site_id=$4 AND m.app_id=$5 AND m.spec_revision=$6 AND m.platform=$7 AND m.package_id=$8 AND m.environment='fixture' AND m.territory=$9 AND m.store_product_id=$10`,
    [
      provider,
      digests.original,
      digests.account,
      r.siteId,
      r.appId,
      r.specRevision,
      r.platform,
      r.packageId,
      r.territory,
      r.storeProductId,
    ],
  )
  if (match.rows.length !== 1) return fail(404)
  const subscriptionId = match.rows[0].subscription_id
  const kind: NormalizedSubscriptionEvent['kind'] =
    r.kind === 'grace'
      ? 'invoice_failed'
      : r.kind === 'cancel-scheduled'
        ? 'cancel_scheduled'
        : r.kind === 'canceled'
          ? 'canceled'
          : r.kind === 'refunded'
            ? 'payment_refunded'
            : 'invoice_paid'
  const state: Awaited<ReturnType<RecurringPaymentProvider['reconcileSubscription']>>['state'] =
    r.kind === 'grace'
      ? 'past_due'
      : r.kind === 'canceled'
        ? 'canceled'
        : r.kind === 'refunded'
          ? 'paused'
          : r.kind === 'pending'
            ? 'incomplete'
            : 'active'
  const adapter: Pick<
    RecurringPaymentProvider,
    'resolveSubscriptionPayment' | 'reconcileSubscription'
  > = {
    resolveSubscriptionPayment: async () => ({
      subscriptionReference: subscriptionRef,
      fullyRefunded: r.kind === 'refunded',
    }),
    reconcileSubscription: async (ref) => {
      if (ref !== subscriptionRef) throw Error('Fixture subscription mismatch')
      return {
        state,
        customerReference: customerRef,
        currentPeriodStart: r.currentPeriodStart,
        currentPeriodEnd: r.currentPeriodEnd,
        cancelAtPeriodEnd: r.kind === 'cancel-scheduled',
        priceReference: r.storeProductId,
      }
    },
  }
  const event: NormalizedSubscriptionEvent = {
    providerEventId: digests.event,
    subscriptionId,
    subscriptionReference: subscriptionRef,
    customerReference: customerRef,
    priceReference: r.storeProductId,
    invoiceReference: invoiceRef,
    kind,
    occurredAt: r.occurredAt,
    sequence: r.sequence,
    evidence: {
      fixture: true,
      receiptDigest: rawDigest,
      invoiceReference: invoiceRef,
      amountMinor: r.amountMinor,
      currency: r.currency,
    },
  }
  return processVerifiedSubscriptionEvent(
    payload,
    provider,
    event,
    adapter,
    async (scoped, eventKey, txid) => {
      const tx = commerceTransactionDb(payload, txid)
      const hit = (
        await tx.execute(sql`SELECT l.id AS link_id,l.member_id,l.subscription_id,m.product_id,m.offer_id,m.offer_version,m.plan_revision_id,m.merchant_id,rev.spec,rev.spec_digest
  FROM app_builder_store_fixture_links l JOIN app_builder_store_fixture_mappings m ON m.id=l.mapping_id
  JOIN app_builder_apps a ON a.site_id=m.site_id AND a.app_id=m.app_id
  JOIN app_builder_revisions rev ON rev.site_id=m.site_id AND rev.app_id=m.app_id AND rev.revision=m.spec_revision
  JOIN sites site ON site.id=m.site_id JOIN members member ON member.id=l.member_id
  JOIN subscriptions sub ON sub.id=l.subscription_id JOIN supporters sp ON sp.id=sub.supporter_id
  JOIN products product ON product.id=m.product_id JOIN plan_revisions plan ON plan.id=m.plan_revision_id JOIN merchant_connections merchant ON merchant.id=m.merchant_id
  WHERE l.provider_key=${provider} AND l.original_digest=${digests.original} AND l.account_digest=${digests.account}
  AND l.subscription_id=${subscriptionId}::uuid AND m.site_id=${r.siteId}::uuid AND m.app_id=${r.appId}::uuid AND m.spec_revision=${r.specRevision}
  AND m.platform=${r.platform} AND m.package_id=${r.packageId} AND m.environment='fixture' AND m.territory=${r.territory} AND m.store_product_id=${r.storeProductId}
  AND sub.site_id=m.site_id AND sub.plan_revision_id=m.plan_revision_id AND sub.provider_key=${provider} AND sub.provider_subscription_reference=${subscriptionRef} AND sub.provider_customer_reference=${customerRef}
  AND sp.site_id=m.site_id AND sp.member_id=l.member_id AND product.site_id=m.site_id AND plan.site_id=m.site_id AND merchant.site_id=m.site_id
  FOR UPDATE OF l,sub FOR SHARE OF m,a,rev,site,member,sp,product,plan,merchant`)
      ).rows[0] as Binding | undefined
      if (!hit) return fail(404)
      const app = AppSpecSchema.safeParse(hit.spec)
      if (
        !app.success ||
        createHash('sha256').update(canonicalAppJSON(app.data)).digest('hex') !== hit.spec_digest ||
        app.data.siteId !== r.siteId ||
        app.data.appId !== r.appId ||
        app.data.revision !== r.specRevision ||
        app.data.audience !== 'reader' ||
        !app.data.features.includes('store') ||
        !app.data.features.includes('membership') ||
        (r.platform === 'android' ? app.data.androidId : app.data.iosId) !== r.packageId
      )
        return fail(404)
      const existing = (
        await tx.execute(
          sql`SELECT evidence_digest,link_id,disposition FROM app_builder_store_fixture_receipts WHERE provider_key=${provider} AND event_digest=${digests.event}`,
        )
      ).rows[0]
      if (existing)
        return existing.link_id === hit.link_id && existing.evidence_digest === rawDigest
          ? response('replay', 200)
          : fail(409)
      const seq = (
        await tx.execute(
          sql`SELECT sequence,occurred_at FROM app_builder_store_fixture_receipts WHERE link_id=${hit.link_id}::uuid ORDER BY sequence DESC LIMIT 1`,
        )
      ).rows[0] as { sequence: number; occurred_at: string } | undefined
      const sequenceCollision = await tx.execute(
        sql`SELECT id FROM app_builder_store_fixture_receipts WHERE link_id=${hit.link_id}::uuid AND sequence=${r.sequence} LIMIT 1`,
      )
      if (sequenceCollision.rows.length) return fail(409)
      const old = Boolean(
        seq && (seq.sequence > r.sequence || Date.parse(seq.occurred_at) > occurred),
      )
      const sub = await scoped.findByID({
        collection: 'subscriptions',
        id: subscriptionId,
        depth: 0,
        overrideAccess: true,
      })
      const product = await scoped.findByID({
        collection: 'products',
        id: hit.product_id,
        depth: 0,
        overrideAccess: true,
      })
      const plan = await scoped.findByID({
        collection: 'plan-revisions',
        id: hit.plan_revision_id,
        depth: 0,
        overrideAccess: true,
      })
      const merchant = await scoped.findByID({
        collection: 'merchant-connections',
        id: hit.merchant_id,
        depth: 0,
        overrideAccess: true,
      })
      const catalog = catalogProductFromDocument(product as unknown as Record<string, unknown>)
      const offer = catalog.offers.find(
        (o) => o.id === hit.offer_id && o.version === hit.offer_version,
      )
      const snapshot = sub.planSnapshot as Record<string, unknown>,
        maps = plan.providerMappings as Record<string, unknown>,
        subMaps = snapshot.providerMappings as Record<string, unknown>
      if (
        !['subscription', 'membership'].includes(product.kind ?? '') ||
        !catalog.capabilities.includes('subscription') ||
        !offer?.recurring ||
        offer.amountMinor !== plan.amountMinor ||
        offer.currency !== plan.currency ||
        offer.recurring.interval !== plan.interval ||
        offer.recurring.intervalCount !== plan.intervalCount ||
        snapshot.id !== plan.id ||
        snapshot.amountMinor !== plan.amountMinor ||
        snapshot.currency !== plan.currency ||
        maps?.[provider] !== r.storeProductId ||
        subMaps?.[provider] !== r.storeProductId ||
        r.currency !== plan.currency ||
        commerceRelationId(merchant.site) !== r.siteId ||
        commerceRelationId(product.merchantConnection) !== hit.merchant_id
      )
        return fail(409)
      if (['paid', 'restored', 'refunded'].includes(r.kind) && r.amountMinor !== plan.amountMinor)
        return fail(409)
      // A refunded transaction cannot later be revived by a restore. A new paid
      // transaction is a different verified invoice and can recover access.
      if (!old && ['paid', 'restored'].includes(r.kind)) {
        const refunded = await tx.execute(
          sql`SELECT id FROM app_builder_store_fixture_receipts WHERE link_id=${hit.link_id}::uuid AND transaction_digest=${digests.transaction} AND kind='refunded' AND disposition='forwarded' LIMIT 1`,
        )
        if (refunded.rows.length) return fail(409)
      }
      const disposition = old ? 'ignored' : r.kind === 'pending' ? 'pending' : 'forwarded'
      await tx.execute(
        sql`INSERT INTO app_builder_store_fixture_receipts(link_id,provider_key,event_digest,transaction_digest,evidence_digest,sequence,kind,occurred_at,disposition) VALUES(${hit.link_id}::uuid,${provider},${digests.event},${digests.transaction},${rawDigest},${r.sequence},${r.kind},${r.occurredAt}::timestamptz,${disposition})`,
      )
      if (disposition !== 'forwarded') return response(disposition)
      if (['paid', 'restored'].includes(r.kind))
        await ensureSubscriptionOrder(scoped, sub, hit.merchant_id)
      // Continue through the exact existing canonical event/order/entitlement path.
      return null
    },
  )
}
