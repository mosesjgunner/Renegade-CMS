import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`CREATE TABLE app_builder_build_authorities(
 site_id uuid NOT NULL, app_id uuid NOT NULL, actor_id uuid NOT NULL, session_id uuid NOT NULL,
 spec_revision integer NOT NULL CHECK(spec_revision>0), origin text NOT NULL, permission_revision integer NOT NULL CHECK(permission_revision>0),
 revoked_at timestamptz, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(site_id,app_id,actor_id));
 ALTER TABLE app_builder_build_runs ADD COLUMN source_digest text CHECK(source_digest ~ '^[a-f0-9]{64}$'), ADD COLUMN source_bytes integer CHECK(source_bytes>0 AND source_bytes<=33554432), ADD CONSTRAINT app_builder_build_source_proof CHECK((source_digest IS NULL)=(source_bytes IS NULL));
 ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'app-builder-run';
 ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'app-builder-run';`)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_build_authorities) OR EXISTS(SELECT 1 FROM app_builder_build_runs WHERE source_digest IS NOT NULL) OR EXISTS(SELECT 1 FROM payload_jobs WHERE task_slug::text='app-builder-run') THEN RAISE EXCEPTION 'Preserve app build authority and source history'; END IF; END $$;
 ALTER TABLE app_builder_build_runs DROP CONSTRAINT app_builder_build_source_proof,DROP COLUMN source_digest,DROP COLUMN source_bytes; DROP TABLE app_builder_build_authorities;`)
}
