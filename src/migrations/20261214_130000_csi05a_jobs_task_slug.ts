import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-05A follow-on: register the 'migration-import-run' Payload job
 * task slug in the jobs enums (the foundation migration creates the
 * ledger tables; Payload stores task slugs in Postgres enums, so a
 * new task needs its value added before jobs can be queued).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'migration-import-run';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'migration-import-run';
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'CSI-05A task slug registration is additive; Postgres enum values cannot be removed safely.',
  )
}
