import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A09: the five commerce collections —
 * extension_commerce_facts (the settlement fact log), orders,
 * entitlements (the canonical ledger), outbox (the transactional
 * event feed) and deliveries (per-consumer pump rows). Hand-written
 * in the house style; the DDL mirrors what Payload's schema builder
 * produces for the collections and is idempotent — the
 * fresh-migration verifier runs every migration twice. The
 * payload_locked_documents_rels columns are part of that mirror, as
 * in the A07/A08 migrations.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_facts_kind" AS ENUM('settled', 'pending', 'refunded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_facts_outcome" AS ENUM('applied', 'duplicate', 'stale', 'unmatched');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_orders_kind" AS ENUM('one-time', 'subscription');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_orders_state" AS ENUM('pending', 'fulfilled', 'paid-pending', 'refunded', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_entitlements_state" AS ENUM('active', 'revoked');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_commerce_deliveries_status" AS ENUM('pending', 'delivered', 'dead-letter');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "extension_commerce_facts" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fact_id character varying NOT NULL,
    kind enum_extension_commerce_facts_kind NOT NULL,
    site_id character varying NOT NULL,
    order_id character varying NOT NULL,
    revision numeric DEFAULT 0 NOT NULL,
    amount_minor character varying,
    currency character varying,
    renewal boolean DEFAULT false,
    period_ends_at timestamp(3) with time zone,
    outcome enum_extension_commerce_facts_outcome DEFAULT 'applied'::enum_extension_commerce_facts_outcome NOT NULL,
    occurred_at timestamp(3) with time zone NOT NULL,
    applied_at timestamp(3) with time zone NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_facts_fact_id_uidx" ON "extension_commerce_facts" (fact_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_facts_site_id_idx" ON "extension_commerce_facts" (site_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_facts_order_id_idx" ON "extension_commerce_facts" (order_id);
CREATE TABLE IF NOT EXISTS "extension_commerce_orders" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_key character varying NOT NULL,
    site_id character varying NOT NULL,
    account_id character varying NOT NULL,
    offer_id character varying NOT NULL,
    plugin character varying,
    offer_revision character varying NOT NULL,
    entitlement character varying NOT NULL,
    line_id character varying NOT NULL,
    amount_minor character varying NOT NULL,
    currency character varying NOT NULL,
    kind enum_extension_commerce_orders_kind NOT NULL,
    state enum_extension_commerce_orders_state DEFAULT 'pending'::enum_extension_commerce_orders_state NOT NULL,
    checkout_key character varying NOT NULL,
    fact_revision numeric DEFAULT 0 NOT NULL,
    fulfillment_key character varying NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_orders_order_key_uidx" ON "extension_commerce_orders" (order_key);
CREATE INDEX IF NOT EXISTS "extension_commerce_orders_site_id_idx" ON "extension_commerce_orders" (site_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_orders_account_id_idx" ON "extension_commerce_orders" (account_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_orders_offer_id_idx" ON "extension_commerce_orders" (offer_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_orders_plugin_idx" ON "extension_commerce_orders" (plugin);
CREATE INDEX IF NOT EXISTS "extension_commerce_orders_state_idx" ON "extension_commerce_orders" (state);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_orders_checkout_key_uidx" ON "extension_commerce_orders" (checkout_key);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_orders_fulfillment_key_uidx" ON "extension_commerce_orders" (fulfillment_key);
CREATE TABLE IF NOT EXISTS "extension_commerce_entitlements" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fulfillment_key character varying NOT NULL,
    site_id character varying NOT NULL,
    account_id character varying NOT NULL,
    entitlement character varying NOT NULL,
    plugin character varying,
    offer_id character varying NOT NULL,
    order_id character varying NOT NULL,
    line_id character varying NOT NULL,
    state enum_extension_commerce_entitlements_state DEFAULT 'active'::enum_extension_commerce_entitlements_state NOT NULL,
    source_fact_id character varying NOT NULL,
    starts_at timestamp(3) with time zone NOT NULL,
    ends_at timestamp(3) with time zone,
    revoked_at timestamp(3) with time zone,
    revoke_reason character varying,
    revision numeric DEFAULT 1 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_entitlements_fulfillment_key_uidx" ON "extension_commerce_entitlements" (fulfillment_key);
CREATE INDEX IF NOT EXISTS "extension_commerce_entitlements_site_id_idx" ON "extension_commerce_entitlements" (site_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_entitlements_account_id_idx" ON "extension_commerce_entitlements" (account_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_entitlements_entitlement_idx" ON "extension_commerce_entitlements" (entitlement);
CREATE INDEX IF NOT EXISTS "extension_commerce_entitlements_plugin_idx" ON "extension_commerce_entitlements" (plugin);
CREATE INDEX IF NOT EXISTS "extension_commerce_entitlements_order_id_idx" ON "extension_commerce_entitlements" (order_id);
CREATE TABLE IF NOT EXISTS "extension_commerce_outbox" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_key character varying NOT NULL,
    sequence numeric NOT NULL,
    plugin character varying,
    site_id character varying NOT NULL,
    kind character varying NOT NULL,
    aggregate character varying NOT NULL,
    revision numeric DEFAULT 1 NOT NULL,
    body jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_commerce_outbox_event_key_uidx" ON "extension_commerce_outbox" (event_key);
CREATE INDEX IF NOT EXISTS "extension_commerce_outbox_sequence_idx" ON "extension_commerce_outbox" (sequence);
CREATE INDEX IF NOT EXISTS "extension_commerce_outbox_plugin_idx" ON "extension_commerce_outbox" (plugin);
CREATE INDEX IF NOT EXISTS "extension_commerce_outbox_site_id_idx" ON "extension_commerce_outbox" (site_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_outbox_aggregate_idx" ON "extension_commerce_outbox" (aggregate);
CREATE TABLE IF NOT EXISTS "extension_commerce_deliveries" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    delivery_key character varying NOT NULL,
    event_id character varying NOT NULL,
    plugin character varying NOT NULL,
    site_id character varying NOT NULL,
    status enum_extension_commerce_deliveries_status DEFAULT 'pending'::enum_extension_commerce_deliveries_status NOT NULL,
    attempts numeric DEFAULT 0 NOT NULL,
    duplicate boolean DEFAULT false,
    last_error character varying,
    delivered_at timestamp(3) with time zone,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "extension_commerce_deliveries_delivery_key_idx" ON "extension_commerce_deliveries" (delivery_key);
CREATE INDEX IF NOT EXISTS "extension_commerce_deliveries_event_id_idx" ON "extension_commerce_deliveries" (event_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_deliveries_plugin_idx" ON "extension_commerce_deliveries" (plugin);
CREATE INDEX IF NOT EXISTS "extension_commerce_deliveries_site_id_idx" ON "extension_commerce_deliveries" (site_id);
CREATE INDEX IF NOT EXISTS "extension_commerce_deliveries_status_idx" ON "extension_commerce_deliveries" (status);
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_commerce_facts_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_commerce_orders_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_commerce_entitlements_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_commerce_outbox_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_commerce_deliveries_id" uuid;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_commerce_deliveries_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_commerce_outbox_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_commerce_entitlements_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_commerce_orders_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_commerce_facts_id";
DROP TABLE IF EXISTS "extension_commerce_deliveries";
DROP TABLE IF EXISTS "extension_commerce_outbox";
DROP TABLE IF EXISTS "extension_commerce_entitlements";
DROP TABLE IF EXISTS "extension_commerce_orders";
DROP TABLE IF EXISTS "extension_commerce_facts";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_deliveries_status";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_entitlements_state";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_orders_state";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_orders_kind";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_facts_outcome";
DROP TYPE IF EXISTS "public"."enum_extension_commerce_facts_kind";
  `)
}
