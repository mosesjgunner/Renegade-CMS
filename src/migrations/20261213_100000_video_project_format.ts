import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE media_edit_projects ADD COLUMN IF NOT EXISTS format varchar NOT NULL
      DEFAULT 'recipe-v1' CHECK (format IN ('recipe-v1', 'video-project-v2'));
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM media_edit_projects WHERE format <> 'recipe-v1') THEN
        RAISE EXCEPTION 'Cannot remove the format discriminator while v2 projects exist.';
      END IF;
    END $$;
    ALTER TABLE media_edit_projects DROP COLUMN format;
  `)
}
