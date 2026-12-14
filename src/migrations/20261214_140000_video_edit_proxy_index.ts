import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// Older ready copies remain playable. New indexes belong to the same
// bounded private receipt and only exist after the original worker verifies it.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE creator_edit_proxy_jobs ADD COLUMN decode_index jsonb;
    ALTER TABLE creator_edit_proxy_jobs ADD CONSTRAINT creator_edit_proxy_decode_index_bound
      CHECK (decode_index IS NULL OR (size IS NOT NULL AND checksum IS NOT NULL
        AND jsonb_typeof(decode_index) = 'object'
        AND octet_length(decode_index::text) BETWEEN 1 AND 32768));
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE creator_edit_proxy_jobs DROP COLUMN decode_index;
  `)
}
