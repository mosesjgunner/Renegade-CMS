import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
/** Fixture-only mapping and provider event references, no live merchant configuration. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`CREATE TABLE app_builder_store_fixture_mappings(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, app_id uuid NOT NULL, spec_revision integer NOT NULL,
 platform text NOT NULL CHECK(platform IN ('android','ios')), package_id text NOT NULL,
 environment text NOT NULL CHECK(environment='fixture'), territory text NOT NULL CHECK(territory ~ '^[A-Z]{2}$'),
 store_product_id text NOT NULL, product_id uuid NOT NULL, offer_id text NOT NULL, offer_version integer NOT NULL CHECK(offer_version>0),
 plan_revision_id uuid NOT NULL, merchant_id uuid NOT NULL, sales_enabled boolean NOT NULL DEFAULT false,
 UNIQUE(site_id,app_id,platform,package_id,environment,store_product_id,territory));
 CREATE TABLE app_builder_store_fixture_links(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mapping_id uuid NOT NULL REFERENCES app_builder_store_fixture_mappings(id),
 provider_key text NOT NULL, original_digest text NOT NULL CHECK(original_digest ~ '^[a-f0-9]{64}$'),
 account_digest text NOT NULL CHECK(account_digest ~ '^[a-f0-9]{64}$'), member_id uuid NOT NULL, subscription_id uuid NOT NULL UNIQUE,
 UNIQUE(provider_key,original_digest));
 CREATE TABLE app_builder_store_fixture_receipts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), link_id uuid NOT NULL REFERENCES app_builder_store_fixture_links(id), provider_key text NOT NULL,
 event_digest text NOT NULL CHECK(event_digest ~ '^[a-f0-9]{64}$'), transaction_digest text NOT NULL CHECK(transaction_digest ~ '^[a-f0-9]{64}$'),
 evidence_digest text NOT NULL CHECK(evidence_digest ~ '^[a-f0-9]{64}$'), sequence integer NOT NULL CHECK(sequence>0),
 kind text NOT NULL CHECK(kind IN ('pending','paid','restored','grace','cancel-scheduled','canceled','refunded')),
 occurred_at timestamptz NOT NULL, disposition text NOT NULL CHECK(disposition IN ('pending','ignored','forwarded')), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(provider_key,event_digest), UNIQUE(link_id,sequence));
 CREATE INDEX app_builder_store_receipt_transaction ON app_builder_store_fixture_receipts(link_id,transaction_digest,kind);
 `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_store_fixture_receipts) OR EXISTS(SELECT 1 FROM app_builder_store_fixture_links) OR EXISTS(SELECT 1 FROM app_builder_store_fixture_mappings) THEN RAISE EXCEPTION 'Store verification history must be preserved'; END IF; END $$; DROP TABLE app_builder_store_fixture_receipts,app_builder_store_fixture_links,app_builder_store_fixture_mappings;`,
  )
}
