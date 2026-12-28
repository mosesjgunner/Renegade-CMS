import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS app_builder_preview_pairs (
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      revision integer NOT NULL,
      actor_id uuid NOT NULL,
      origin text NOT NULL,
      token_hash text NOT NULL PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
      spec_digest text NOT NULL CHECK (spec_digest ~ '^[a-f0-9]{64}$'),
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz,
      FOREIGN KEY (site_id,app_id,revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS app_builder_preview_pair_scope ON app_builder_preview_pairs (site_id,actor_id,expires_at);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Ephemeral authorization proofs are deliberately revoked when rolling back.
  await db.execute(sql`DROP TABLE app_builder_preview_pairs`)
}
