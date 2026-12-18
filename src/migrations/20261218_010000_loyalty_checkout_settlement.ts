import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE loyalty_point_holds
      ADD COLUMN IF NOT EXISTS checkout_order_id uuid;
    CREATE UNIQUE INDEX IF NOT EXISTS loyalty_point_holds_checkout_order
      ON loyalty_point_holds(checkout_order_id) WHERE checkout_order_id IS NOT NULL;
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error('Reconcile and export loyalty checkout settlements before removal.')
}
