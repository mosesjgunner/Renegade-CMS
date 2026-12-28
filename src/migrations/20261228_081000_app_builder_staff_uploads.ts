import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE app_builder_staff_grants ADD COLUMN media_upload boolean NOT NULL DEFAULT false;
  CREATE TABLE app_builder_staff_upload_bindings(
    upload_id uuid PRIMARY KEY REFERENCES media_upload_sessions(id) ON DELETE CASCADE,
    device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,member_id uuid NOT NULL,session_id uuid NOT NULL,
    site_id uuid NOT NULL,app_id uuid NOT NULL,origin text NOT NULL,
    spec_revision integer NOT NULL,permission_revision integer NOT NULL,
    idempotency_key uuid NOT NULL,request_digest text NOT NULL CHECK(request_digest ~ '^[0-9a-f]{64}$'),
    expected_sha text NOT NULL CHECK(expected_sha ~ '^sha256:[0-9a-f]{64}$'),
    expected_size bigint NOT NULL CHECK(expected_size>0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(device_id,idempotency_key)
  );
  CREATE INDEX app_builder_staff_upload_scope ON app_builder_staff_upload_bindings(site_id,app_id,device_id);
 `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_staff_upload_bindings) OR EXISTS(SELECT 1 FROM app_builder_staff_grants WHERE media_upload) THEN RAISE EXCEPTION 'Native upload binding and grant history must be preserved'; END IF; END $$;
  DROP TABLE app_builder_staff_upload_bindings;
  ALTER TABLE app_builder_staff_grants DROP COLUMN media_upload;
 `)
}
