import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE community_terms_acceptances (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      policy_id uuid NOT NULL REFERENCES community_policies(id),
      accepted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(site_id,member_id,policy_id)
    );
    ALTER TABLE app_builder_community_receipts DROP CONSTRAINT app_builder_community_receipts_action_check;
    ALTER TABLE app_builder_community_receipts ADD CONSTRAINT app_builder_community_receipts_action_check
      CHECK(action IN ('relationship','report','terms','thread','reply'));
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM community_terms_acceptances) OR EXISTS
        (SELECT 1 FROM app_builder_community_receipts WHERE action IN ('terms','thread','reply')) THEN
        RAISE EXCEPTION 'Retain community consent and mutation receipts before removing storage.';
      END IF;
    END $$;
    ALTER TABLE app_builder_community_receipts DROP CONSTRAINT app_builder_community_receipts_action_check;
    ALTER TABLE app_builder_community_receipts ADD CONSTRAINT app_builder_community_receipts_action_check CHECK(action IN ('relationship','report'));
    DROP TABLE community_terms_acceptances;
  `)
}
