import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_submission_packets(
      id uuid PRIMARY KEY, site_id uuid NOT NULL, app_id uuid NOT NULL, spec_revision integer NOT NULL,
      platform text NOT NULL CHECK(platform IN ('android','ios')),
      digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'), packet jsonb NOT NULL,
      actor_id uuid NOT NULL, idempotency_key uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE(site_id,app_id,actor_id,idempotency_key),
      FOREIGN KEY(site_id,app_id,spec_revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE RESTRICT
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_submission_packets) THEN RAISE EXCEPTION 'Preserve submission preparation history'; END IF; END $$; DROP TABLE app_builder_submission_packets;`,
  )
}
