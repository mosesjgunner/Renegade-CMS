import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE app_builder_staff_grants DROP CONSTRAINT app_builder_staff_editorial_actions,
      ADD CONSTRAINT app_builder_staff_editorial_actions CHECK (editorial_actions <@ ARRAY['read','submit','approve','proposal-read','proposal-decide']::text[]);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Refuse rollback while any historical decision contains newly introduced rights.
  await db.execute(sql`
    ALTER TABLE app_builder_staff_grants DROP CONSTRAINT app_builder_staff_editorial_actions,
      ADD CONSTRAINT app_builder_staff_editorial_actions CHECK (editorial_actions <@ ARRAY['read','submit','approve']::text[]);
  `)
}
