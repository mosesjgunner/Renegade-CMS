import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`CREATE TABLE app_builder_store_handoffs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, app_id uuid NOT NULL, origin text NOT NULL,
 spec_revision integer NOT NULL, actor_id uuid NOT NULL, device_id uuid NOT NULL, session_id uuid NOT NULL,
 cart_id uuid NOT NULL, cart_version integer NOT NULL, review_digest text NOT NULL CHECK(review_digest ~ '^[a-f0-9]{64}$'),
 idempotency_key uuid NOT NULL, request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 consumed_at timestamptz, confirmed_session_id uuid,
 UNIQUE(device_id,idempotency_key), CHECK((consumed_at IS NULL)=(confirmed_session_id IS NULL)));
 CREATE INDEX app_builder_store_handoff_scope ON app_builder_store_handoffs(site_id,actor_id,created_at DESC);
 `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`DO $$ BEGIN IF EXISTS (SELECT 1 FROM app_builder_store_handoffs) THEN RAISE EXCEPTION 'Store handoff history must be preserved'; END IF; END $$; DROP TABLE app_builder_store_handoffs;`,
  )
}
