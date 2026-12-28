import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE app_builder_staff_grants ADD COLUMN job_actions text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT app_builder_staff_job_actions CHECK(job_actions <@ ARRAY['read','retry','cancel']::text[]);
  CREATE TABLE app_builder_staff_job_audit(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    device_id uuid NOT NULL, idempotency_key uuid NOT NULL,
    actor_id uuid NOT NULL, site_id uuid NOT NULL, app_id uuid NOT NULL,
    spec_revision integer NOT NULL, permission_revision integer NOT NULL,
    job_id uuid NOT NULL, media_asset_id uuid NOT NULL,
    task text NOT NULL CHECK(task IN ('media-variant-generate','media-peaks')),
    action text NOT NULL CHECK(action IN ('retry','cancel')),
    request_digest text NOT NULL CHECK(request_digest ~ '^[0-9a-f]{64}$'),
    result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(device_id,idempotency_key)
  );
  CREATE INDEX app_builder_staff_job_audit_scope ON app_builder_staff_job_audit(site_id,job_id,created_at DESC);
 `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
 DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_staff_job_audit) OR EXISTS(SELECT 1 FROM app_builder_staff_grants WHERE cardinality(job_actions)>0) THEN RAISE EXCEPTION 'Staff job audit history must be preserved'; END IF; END $$;
 DROP TABLE app_builder_staff_job_audit;
 ALTER TABLE app_builder_staff_grants DROP CONSTRAINT app_builder_staff_job_actions,DROP COLUMN job_actions;
 `)
}
