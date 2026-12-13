import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE media_edit_projects ADD COLUMN IF NOT EXISTS conversion_key varchar;
    CREATE UNIQUE INDEX IF NOT EXISTS media_edit_projects_conversion_key_idx
      ON media_edit_projects USING btree (conversion_key);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS media_edit_projects_conversion_key_idx;
    ALTER TABLE media_edit_projects DROP COLUMN IF EXISTS conversion_key;
  `)
}
