import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE admin_sessions ADD COLUMN authentication_method text
      CHECK (authentication_method IS NULL OR authentication_method='webauthn-verified');
    ALTER TABLE app_builder_staff_grants DROP CONSTRAINT app_builder_staff_editorial_actions,
      ADD CONSTRAINT app_builder_staff_editorial_actions CHECK (editorial_actions <@ ARRAY['read','submit','approve','proposal-read','proposal-decide','publish']::text[]);
    CREATE TABLE app_builder_staff_publish_intents (
      id uuid PRIMARY KEY,
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL,
      session_id uuid NOT NULL,
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      spec_revision integer NOT NULL,
      permission_revision integer NOT NULL,
      origin text NOT NULL,
      article_id uuid NOT NULL,
      revision_id uuid NOT NULL,
      revision_hash text NOT NULL,
      snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[0-9a-f]{64}$'),
      review_digest text NOT NULL CHECK (review_digest ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      confirmed_session_id uuid UNIQUE,
      confirmed_at timestamptz,
      consumed_at timestamptz,
      CHECK ((confirmed_session_id IS NULL) = (confirmed_at IS NULL)),
      CHECK (consumed_at IS NULL OR confirmed_at IS NOT NULL)
    );
    CREATE INDEX app_builder_staff_publish_device ON app_builder_staff_publish_intents(device_id,expires_at);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Do not silently erase a recorded publication approval.
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS (SELECT 1 FROM app_builder_staff_publish_intents) THEN RAISE EXCEPTION 'Publication intent history must be preserved'; END IF; END $$;
    DROP TABLE app_builder_staff_publish_intents;
    ALTER TABLE app_builder_staff_grants DROP CONSTRAINT app_builder_staff_editorial_actions,
      ADD CONSTRAINT app_builder_staff_editorial_actions CHECK (editorial_actions <@ ARRAY['read','submit','approve','proposal-read','proposal-decide']::text[]);
    ALTER TABLE admin_sessions DROP COLUMN authentication_method;
  `)
}
