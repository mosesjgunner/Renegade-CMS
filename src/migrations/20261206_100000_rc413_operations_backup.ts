import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-13: operational backup job task slug.
 *
 * The owner-initiated `operations-backup` background task (RC4-13 workstream
 * for ledger area #79) persists jobs in `payload_jobs`, whose task slug is a
 * Postgres enum. Registering the task in code without the enum value would
 * make every enqueue fail at write time, so the enum gains the value here —
 * the same pattern RC4-12 used for 'renegade-delivery'.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'operations-backup';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'operations-backup';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    SELECT 1;
    -- The 'operations-backup' enum values are intentionally left in
    -- place: Postgres cannot drop enum values, and historical job rows
    -- may reference them.
  `)
}
