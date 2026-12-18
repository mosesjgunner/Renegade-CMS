import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS loyalty_checkout_offers (
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
      revision uuid NOT NULL,
      enabled boolean NOT NULL DEFAULT false,
      points integer NOT NULL CHECK (points BETWEEN 1 AND 1000000),
      discount_minor bigint NOT NULL CHECK (discount_minor BETWEEN 1 AND 999999999999999999),
      PRIMARY KEY (site_id, currency)
    );
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error('Reconcile checkout offers and export their settings before removal.')
}
