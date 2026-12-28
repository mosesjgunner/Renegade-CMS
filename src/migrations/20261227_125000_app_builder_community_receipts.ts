import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_community_receipts (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      app_id uuid NOT NULL,
      member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
      action text NOT NULL CHECK(action IN ('relationship','report')),
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(site_id,app_id,member_id,idempotency_key)
    );
    CREATE INDEX app_builder_community_receipts_member ON app_builder_community_receipts(member_id,created_at);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM app_builder_community_receipts) THEN
        RAISE EXCEPTION 'Retain native community mutation history before removing storage.';
      END IF;
    END $$;
    DROP TABLE app_builder_community_receipts;
  `)
}
