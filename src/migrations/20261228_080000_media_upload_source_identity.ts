import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE media_assets ADD COLUMN source_upload_session_id varchar
      CHECK(source_upload_session_id IS NULL OR source_upload_session_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
    CREATE UNIQUE INDEX media_assets_source_upload_session_id_idx ON media_assets(source_upload_session_id);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS(SELECT 1 FROM media_assets WHERE source_upload_session_id IS NOT NULL) THEN RAISE EXCEPTION 'Resumable upload asset identity must be preserved'; END IF; END $$;
    DROP INDEX media_assets_source_upload_session_id_idx;
    ALTER TABLE media_assets DROP COLUMN source_upload_session_id;
  `)
}
