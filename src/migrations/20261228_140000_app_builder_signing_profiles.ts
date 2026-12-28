import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_signing_profiles (
      site_id uuid NOT NULL, app_id uuid NOT NULL, profile_id uuid NOT NULL,
      channel text NOT NULL CHECK(channel IN ('android-fixture','android-direct','play-upload','apple-export')),
      revision integer NOT NULL CHECK(revision>0), app_revision integer NOT NULL CHECK(app_revision>0),
      package_id text NOT NULL, certificate_fingerprint text NOT NULL CHECK(certificate_fingerprint ~ '^[a-f0-9]{64}$'),
      active boolean NOT NULL, actor_id uuid NOT NULL, idempotency_key uuid NOT NULL,
      request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(site_id,app_id,channel,revision),
      UNIQUE(site_id,app_id,actor_id,idempotency_key),
      FOREIGN KEY(site_id,app_id,app_revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE RESTRICT
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_signing_profiles) THEN RAISE EXCEPTION 'Preserve public signing fingerprint and owner history'; END IF; END $$;
    DROP TABLE app_builder_signing_profiles;
  `)
}
