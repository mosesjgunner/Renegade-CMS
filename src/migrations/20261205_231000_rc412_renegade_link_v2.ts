import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-12 (#70): Renegade Link v2 storage.
 * - renegade_peer_links_peer_public_keys: named rotation keys alongside
 *   the legacy single peer_public_key (treated as keyId 'legacy').
 * - syndicated_items gains replay/ordering receipts: last_sequence,
 *   delivery_ids (seen delivery UUIDs), provenance_origin (first via).
 * - renegade_deliveries: the durable sender-side outbox (envelope,
 *   status, attempts, peer receipt).
 * - payload jobs gain the 'renegade-delivery' task slug.
 * Hand-written in the RC3-22 generated style.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "renegade_peer_links_peer_public_keys" (
      "id" varchar PRIMARY KEY,
      "_order" integer NOT NULL,
      "_parent_id" uuid NOT NULL,
      "key_id" varchar NOT NULL,
      "public_key_pem" varchar NOT NULL,
      "status" varchar NOT NULL DEFAULT 'active'
    );
    CREATE INDEX IF NOT EXISTS "renegade_peer_links_peer_public_keys_order_idx" ON "renegade_peer_links_peer_public_keys"("_order");
    CREATE INDEX IF NOT EXISTS "renegade_peer_links_peer_public_keys_parent_idx" ON "renegade_peer_links_peer_public_keys"("_parent_id");
    DO $$ BEGIN
      ALTER TABLE "renegade_peer_links_peer_public_keys"
        ADD CONSTRAINT "renegade_peer_links_peer_public_keys_parent_fk"
        FOREIGN KEY ("_parent_id") REFERENCES "public"."renegade_peer_links"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    ALTER TABLE "syndicated_items" ADD COLUMN IF NOT EXISTS "last_sequence" numeric;
    ALTER TABLE "syndicated_items" ADD COLUMN IF NOT EXISTS "delivery_ids" jsonb;
    ALTER TABLE "syndicated_items" ADD COLUMN IF NOT EXISTS "provenance_origin" varchar;

    CREATE TABLE IF NOT EXISTS "renegade_deliveries" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "link_id" uuid NOT NULL,
      "source_item_id" varchar NOT NULL,
      "kind" varchar NOT NULL DEFAULT 'item',
      "envelope" jsonb NOT NULL,
      "status" varchar NOT NULL DEFAULT 'queued',
      "attempts" numeric NOT NULL DEFAULT 0,
      "receipt" jsonb,
      "last_error" varchar,
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      "created_at" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS "renegade_deliveries_link_source_item_idx" ON "renegade_deliveries"("link_id", "source_item_id");
    CREATE INDEX IF NOT EXISTS "renegade_deliveries_updated_at_idx" ON "renegade_deliveries"("updated_at");
    CREATE INDEX IF NOT EXISTS "renegade_deliveries_created_at_idx" ON "renegade_deliveries"("created_at");
    DO $$ BEGIN
      ALTER TABLE "renegade_deliveries"
        ADD CONSTRAINT "renegade_deliveries_link_id_renegade_peer_links_id_fk"
        FOREIGN KEY ("link_id") REFERENCES "public"."renegade_peer_links"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;

    ALTER TABLE "payload_locked_documents_rels"
      ADD COLUMN IF NOT EXISTS "renegade_deliveries_id" uuid;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels"
        ADD CONSTRAINT "payload_locked_documents_rels_renegade_deliveries_fk"
        FOREIGN KEY ("renegade_deliveries_id") REFERENCES "public"."renegade_deliveries"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_renegade_deliveries_id_idx" ON "payload_locked_documents_rels" USING btree ("renegade_deliveries_id");

    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'renegade-delivery';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'renegade-delivery';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "renegade_deliveries_id";
    DROP TABLE IF EXISTS "renegade_deliveries";
    ALTER TABLE "syndicated_items" DROP COLUMN IF EXISTS "provenance_origin";
    ALTER TABLE "syndicated_items" DROP COLUMN IF EXISTS "delivery_ids";
    ALTER TABLE "syndicated_items" DROP COLUMN IF EXISTS "last_sequence";
    DROP TABLE IF EXISTS "renegade_peer_links_peer_public_keys";
    -- The 'renegade-delivery' enum values are intentionally left in
    -- place: Postgres cannot drop enum values, and historical job rows
    -- may reference them.
  `)
}
