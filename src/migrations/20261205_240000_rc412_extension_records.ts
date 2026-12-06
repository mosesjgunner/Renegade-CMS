import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-12 (#72): durable extension lifecycle records. Hand-written in the
 * house style; the DDL mirrors what Payload's schema builder produces for
 * the `extension-records` collection and is idempotent — the
 * fresh-migration verifier runs every migration twice.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_records_state" AS ENUM('discovered', 'compatible', 'incompatible', 'installed', 'disabled', 'enabled', 'degraded', 'update-available', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "extension_records" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    key character varying NOT NULL,
    manifest jsonb NOT NULL,
    source character varying NOT NULL,
    state enum_extension_records_state DEFAULT 'discovered'::enum_extension_records_state NOT NULL,
    diagnostics jsonb DEFAULT '[]'::jsonb NOT NULL,
    permissions_reviewed jsonb DEFAULT '[]'::jsonb NOT NULL,
    granted_permissions jsonb DEFAULT '[]'::jsonb NOT NULL,
    applied_migration_versions jsonb DEFAULT '[]'::jsonb NOT NULL,
    installed_version character varying,
    restart_required boolean DEFAULT false,
    health jsonb,
    installed_at timestamp(3) with time zone,
    updated_version character varying,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_records_key_idx" ON "extension_records" (key);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
DROP TABLE IF EXISTS "extension_records";
DROP TYPE IF EXISTS "public"."enum_extension_records_state";
  `)
}
