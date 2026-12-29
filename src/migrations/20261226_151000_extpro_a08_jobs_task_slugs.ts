import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A08 follow-on: register the 'extension-workflow-run'
 * and 'extension-workflow-dispatch' Payload job task slugs in the
 * jobs enums. Payload stores task slugs in Postgres enums, so a new
 * task needs its values added before jobs can be queued against a
 * migrations-built database (the CSI-05A pattern). Without this, the
 * workflow queue insert fails on any database built from migrations
 * rather than by the dev-mode schema push.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'extension-workflow-run';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'extension-workflow-run';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'extension-workflow-dispatch';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'extension-workflow-dispatch';
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'EXTENSION-PRO A08 task slug registration is additive; Postgres enum values cannot be removed safely.',
  )
}
