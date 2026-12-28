import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS app_builder_apps (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
      app_id uuid NOT NULL,
      audience text NOT NULL CHECK (audience IN ('reader','staff')),
      latest_revision integer NOT NULL CHECK (latest_revision>0),
      android_id text UNIQUE,
      ios_id text UNIQUE,
      version_code integer NOT NULL CHECK (version_code>0),
      PRIMARY KEY (site_id,app_id),
      UNIQUE (site_id,audience),
      CHECK (android_id IS NOT NULL OR ios_id IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS app_builder_revisions (
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision>0),
      spec jsonb NOT NULL,
      spec_digest text NOT NULL CHECK (spec_digest ~ '^[a-f0-9]{64}$'),
      request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
      idempotency_key uuid NOT NULL,
      actor_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (site_id,app_id,revision),
      UNIQUE (site_id,app_id,actor_id,idempotency_key),
      FOREIGN KEY (site_id,app_id) REFERENCES app_builder_apps(site_id,app_id) ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS app_builder_domain_proofs (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
      origin text NOT NULL CHECK (origin LIKE 'https://%' AND length(origin)<=255),
      challenge_hash text NOT NULL CHECK (challenge_hash ~ '^[a-f0-9]{64}$'),
      challenge_expires timestamptz NOT NULL,
      verified_until timestamptz,
      PRIMARY KEY(site_id,origin)
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM app_builder_apps) OR EXISTS (SELECT 1 FROM app_builder_domain_proofs) THEN
        RAISE EXCEPTION 'Export app projects and domain proofs before removing app-builder storage.';
      END IF;
    END $$;
    DROP TABLE app_builder_domain_proofs;
    DROP TABLE app_builder_revisions;
    DROP TABLE app_builder_apps;
  `)
}
