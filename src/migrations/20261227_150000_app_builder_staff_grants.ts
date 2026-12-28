import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_staff_grants (
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      actor_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision integer NOT NULL CHECK (revision>0),
      spec_revision integer NOT NULL,
      origin text NOT NULL,
      dashboard boolean NOT NULL DEFAULT false,
      owner_id uuid NOT NULL,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (site_id,app_id,actor_id,revision),
      UNIQUE (site_id,app_id,owner_id,idempotency_key),
      FOREIGN KEY (site_id,app_id,spec_revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE RESTRICT
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Revocation of all mobile rights on downgrade. Canonical content and users remain.
  await db.execute(sql`DROP TABLE app_builder_staff_grants;`)
}
