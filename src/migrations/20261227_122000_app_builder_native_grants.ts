import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS app_builder_native_requests (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      revision integer NOT NULL,
      origin text NOT NULL,
      audience text NOT NULL CHECK (audience IN ('reader','staff')),
      return_uri text NOT NULL,
      state text NOT NULL CHECK (state ~ '^[A-Za-z0-9_-]{43,128}$'),
      challenge text NOT NULL CHECK (challenge ~ '^[A-Za-z0-9_-]{43}$'),
      code_hash text UNIQUE CHECK (code_hash ~ '^[a-f0-9]{64}$'),
      actor_id uuid,
      session_id uuid,
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz,
      FOREIGN KEY (site_id,app_id,revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE CASCADE,
      CHECK ((code_hash IS NULL AND actor_id IS NULL AND session_id IS NULL) OR
             (code_hash IS NOT NULL AND actor_id IS NOT NULL AND session_id IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS app_builder_native_requests_expiry ON app_builder_native_requests (expires_at);
    CREATE TABLE IF NOT EXISTS app_builder_native_devices (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      revision integer NOT NULL,
      origin text NOT NULL,
      audience text NOT NULL CHECK (audience IN ('reader','staff')),
      actor_id uuid NOT NULL,
      session_id uuid NOT NULL,
      access_hash text NOT NULL UNIQUE CHECK (access_hash ~ '^[a-f0-9]{64}$'),
      refresh_hash text NOT NULL UNIQUE CHECK (refresh_hash ~ '^[a-f0-9]{64}$'),
      access_expires_at timestamptz NOT NULL,
      refresh_expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (site_id,app_id,revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS app_builder_native_devices_scope ON app_builder_native_devices (site_id,app_id,actor_id);
    CREATE INDEX IF NOT EXISTS app_builder_native_devices_expiry ON app_builder_native_devices (refresh_expires_at);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Credentials are ephemeral. Downgrade deliberately revokes every native session.
  await db.execute(
    sql`DROP TABLE app_builder_native_devices; DROP TABLE app_builder_native_requests;`,
  )
}
