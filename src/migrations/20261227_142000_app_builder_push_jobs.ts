import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_push_jobs (
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      notice_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      consent_revision integer NOT NULL CHECK (consent_revision > 0),
      topic text NOT NULL CHECK (topic IN ('replies','account')),
      state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','retry','delivered','suppressed','invalid','uncertain','exhausted')),
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
      due_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(device_id,notice_id)
    );
    CREATE INDEX app_builder_push_jobs_due ON app_builder_push_jobs(device_id,due_at) WHERE state IN ('pending','retry');
    CREATE FUNCTION app_builder_cancel_stale_push_jobs() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.revision <> OLD.revision THEN
        UPDATE app_builder_push_jobs SET state='suppressed',updated_at=now()
          WHERE device_id=NEW.device_id AND consent_revision<>NEW.revision AND state IN ('pending','retry');
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER app_builder_cancel_stale_push_jobs AFTER UPDATE OF revision ON app_builder_push_preferences FOR EACH ROW EXECUTE FUNCTION app_builder_cancel_stale_push_jobs();
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS (SELECT 1 FROM app_builder_push_jobs) THEN RAISE EXCEPTION 'Retain push delivery receipts before removing storage.'; END IF; END $$;
    DROP TRIGGER app_builder_cancel_stale_push_jobs ON app_builder_push_preferences;
    DROP FUNCTION app_builder_cancel_stale_push_jobs();
    DROP TABLE app_builder_push_jobs;
  `)
}
