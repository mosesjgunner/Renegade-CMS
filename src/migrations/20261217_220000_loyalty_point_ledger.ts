import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** Internal points state, not a Payload collection or enabled checkout feature. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS loyalty_point_wallets (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      PRIMARY KEY (site_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS loyalty_point_awards (
      site_id uuid NOT NULL,
      member_id uuid NOT NULL,
      source_key text NOT NULL CHECK (length(source_key) BETWEEN 1 AND 160),
      units integer NOT NULL CHECK (units > 0),
      available_at timestamptz NOT NULL,
      expires_at timestamptz CHECK (expires_at IS NULL OR expires_at > available_at),
      PRIMARY KEY (site_id, member_id, source_key),
      FOREIGN KEY (site_id, member_id) REFERENCES loyalty_point_wallets ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS loyalty_point_holds (
      site_id uuid NOT NULL,
      member_id uuid NOT NULL,
      hold_key text NOT NULL CHECK (length(hold_key) BETWEEN 1 AND 160),
      units integer NOT NULL CHECK (units > 0),
      expires_at timestamptz NOT NULL,
      state text NOT NULL CHECK (state IN ('reserved', 'settled', 'released')),
      PRIMARY KEY (site_id, member_id, hold_key),
      FOREIGN KEY (site_id, member_id) REFERENCES loyalty_point_wallets ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS loyalty_point_allocations (
      site_id uuid NOT NULL,
      member_id uuid NOT NULL,
      hold_key text NOT NULL,
      source_key text NOT NULL,
      units integer NOT NULL CHECK (units > 0),
      PRIMARY KEY (site_id, member_id, hold_key, source_key),
      FOREIGN KEY (site_id, member_id, hold_key) REFERENCES loyalty_point_holds ON DELETE CASCADE,
      FOREIGN KEY (site_id, member_id, source_key) REFERENCES loyalty_point_awards ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS loyalty_point_source_allocations
      ON loyalty_point_allocations (site_id, member_id, source_key);
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'Loyalty storage is additive; reconcile and export point balances before removal.',
  )
}
