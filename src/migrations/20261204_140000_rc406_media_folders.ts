import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-06 WS-2: DAM folder hierarchy over albums (#13).
 *
 * Albums were the flat grouping entity for media (assets link via
 * their `collections` relationship). One additive nullable self-FK
 * turns them into a folder tree: `parent_id` points at the containing
 * album, NULL keeps the existing flat behaviour for every current row.
 *
 * Table/column naming verified against the generated schema: the
 * albums table is `"albums"` and Payload single relationships store
 * as `<field>_id` (cf. `category_id`, `cover_id` on the same table),
 * so the new column is `parent_id`.
 *
 * Same-site parenting and cycle refusal are enforced in the folder
 * service (src/modules/media/folders.ts); the column itself stays a
 * plain nullable FK so existing flat uses are untouched.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "albums" ADD COLUMN IF NOT EXISTS "parent_id" uuid REFERENCES "albums"("id");
    CREATE INDEX IF NOT EXISTS "albums_parent_idx" ON "albums" ("parent_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "albums_parent_idx";
    ALTER TABLE "albums" DROP COLUMN IF EXISTS "parent_id";
  `)
}
