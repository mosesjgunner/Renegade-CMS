import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS loyalty_point_reversals (
      site_id uuid NOT NULL,
      member_id uuid NOT NULL,
      reversal_key text NOT NULL CHECK (length(reversal_key) BETWEEN 1 AND 160),
      source_key text NOT NULL,
      requested_units integer NOT NULL CHECK (requested_units > 0),
      applied_units integer NOT NULL CHECK (applied_units >= 0 AND applied_units <= requested_units),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (site_id, member_id, reversal_key),
      FOREIGN KEY (site_id, member_id, source_key) REFERENCES loyalty_point_awards ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS loyalty_point_reversals_award_idx
      ON loyalty_point_reversals (site_id, member_id, source_key);
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error('Point reversal history is additive; reconcile and export it before removal.')
}
