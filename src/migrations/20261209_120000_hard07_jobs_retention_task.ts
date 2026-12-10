import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * HARD-07 F7-10: payload-jobs retention sweep task slug.
 *
 * The scheduled `operations-jobs-retention` background task (HARD-07
 * payload-jobs retention sweep) persists jobs in `payload_jobs`, whose
 * task slug is a Postgres enum. Registering the task in code without
 * the enum value makes every enqueue/update of that slug fail at
 * write time (SQLSTATE 22P02 — caught by the RC4-15 jobs fault
 * suite), so the enum gains the value here — the same pattern RC4-13
 * used for 'operations-backup'.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'operations-jobs-retention';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'operations-jobs-retention';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    SELECT 1;
    -- The 'operations-jobs-retention' enum values are intentionally left in
    -- place: Postgres cannot drop enum values, and historical job rows
    -- may reference them.
  `)
}
