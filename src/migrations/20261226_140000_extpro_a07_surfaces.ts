import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A07: the two host-owned surface collections —
 * extension_surface_placements (slot → contribution references with
 * stored instance props) and extension_custom_records (scoped plugin
 * storage for versioned custom records). Hand-written in the house
 * style; the DDL mirrors what Payload's schema builder produces for
 * the collections and is idempotent — the fresh-migration verifier
 * runs every migration twice. The payload_locked_documents_rels
 * columns are part of that mirror: Payload's locked-document lookups
 * select one rel column per collection, so a migrations-built
 * database without them fails those lookups at runtime (the same
 * columns the integrations migration added for its collections).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_surface_placements_slot" AS ENUM('menu', 'dashboard', 'settings', 'account', 'public-theme', 'puck');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_surface_placements_status" AS ENUM('draft', 'published');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "extension_surface_placements" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slot enum_extension_surface_placements_slot NOT NULL,
    theme_slot character varying,
    contribution_id character varying NOT NULL,
    plugin character varying NOT NULL,
    site_id character varying,
    props jsonb DEFAULT '{}'::jsonb NOT NULL,
    props_version numeric DEFAULT 1 NOT NULL,
    status enum_extension_surface_placements_status DEFAULT 'draft'::enum_extension_surface_placements_status NOT NULL,
    position numeric DEFAULT 0 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "extension_surface_placements_slot_idx" ON "extension_surface_placements" (slot);
CREATE INDEX IF NOT EXISTS "extension_surface_placements_contribution_id_idx" ON "extension_surface_placements" (contribution_id);
CREATE INDEX IF NOT EXISTS "extension_surface_placements_plugin_idx" ON "extension_surface_placements" (plugin);
CREATE INDEX IF NOT EXISTS "extension_surface_placements_site_id_idx" ON "extension_surface_placements" (site_id);
CREATE TABLE IF NOT EXISTS "extension_custom_records" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    plugin character varying NOT NULL,
    definition character varying NOT NULL,
    definition_version numeric DEFAULT 1 NOT NULL,
    site_id character varying,
    record_key character varying NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    revision numeric DEFAULT 1 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "extension_custom_records_plugin_idx" ON "extension_custom_records" (plugin);
CREATE INDEX IF NOT EXISTS "extension_custom_records_definition_idx" ON "extension_custom_records" (definition);
CREATE INDEX IF NOT EXISTS "extension_custom_records_site_id_idx" ON "extension_custom_records" (site_id);
CREATE INDEX IF NOT EXISTS "extension_custom_records_record_key_idx" ON "extension_custom_records" (record_key);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_custom_records_scope_key_uidx" ON "extension_custom_records" (plugin, definition, COALESCE(site_id, ''), record_key);
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_surface_placements_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_custom_records_id" uuid;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_custom_records_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_surface_placements_id";
DROP TABLE IF EXISTS "extension_custom_records";
DROP TABLE IF EXISTS "extension_surface_placements";
DROP TYPE IF EXISTS "public"."enum_extension_surface_placements_status";
DROP TYPE IF EXISTS "public"."enum_extension_surface_placements_slot";
  `)
}
