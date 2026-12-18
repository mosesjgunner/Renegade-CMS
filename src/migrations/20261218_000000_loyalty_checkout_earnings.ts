import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS loyalty_checkout_policies (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
      revision uuid NOT NULL,
      enabled boolean NOT NULL DEFAULT false,
      points_per_order integer NOT NULL CHECK (points_per_order BETWEEN 1 AND 1000000),
      minimum_paid_minor bigint NOT NULL CHECK (minimum_paid_minor > 0),
      PRIMARY KEY (site_id, currency)
    );
    CREATE TABLE IF NOT EXISTS loyalty_checkout_earnings (
      order_id uuid PRIMARY KEY,
      site_id uuid NOT NULL,
      member_id uuid NOT NULL,
      policy_revision uuid NOT NULL,
      currency text NOT NULL,
      captured_minor bigint NOT NULL CHECK (captured_minor > 0),
      minimum_paid_minor bigint NOT NULL CHECK (minimum_paid_minor > 0),
      points integer NOT NULL CHECK (points > 0),
      verified_at timestamptz NOT NULL,
      FOREIGN KEY (site_id, member_id) REFERENCES loyalty_point_wallets ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS loyalty_checkout_earnings_wallet
      ON loyalty_checkout_earnings (site_id, member_id);
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error('Checkout earning records are additive; reconcile and export before removal.')
}
