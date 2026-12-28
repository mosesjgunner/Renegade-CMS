import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_push_scan (
      device_id uuid PRIMARY KEY REFERENCES app_builder_push_preferences(device_id) ON DELETE CASCADE,
      consent_revision integer NOT NULL CHECK (consent_revision>0),
      after_created_at timestamptz,
      after_notice_id uuid,
      CHECK ((after_created_at IS NULL) = (after_notice_id IS NULL))
    );
    CREATE INDEX app_builder_push_notice_scan ON notifications(recipient_member_id,created_at,id) WHERE status='unread';
    CREATE FUNCTION app_builder_reset_push_scan() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.revision <> OLD.revision THEN DELETE FROM app_builder_push_scan WHERE device_id=NEW.device_id; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER app_builder_reset_push_scan AFTER UPDATE OF revision ON app_builder_push_preferences
    FOR EACH ROW EXECUTE FUNCTION app_builder_reset_push_scan();
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TRIGGER app_builder_reset_push_scan ON app_builder_push_preferences;
    DROP FUNCTION app_builder_reset_push_scan();
    DROP INDEX app_builder_push_notice_scan;
    DROP TABLE app_builder_push_scan;
  `)
}
