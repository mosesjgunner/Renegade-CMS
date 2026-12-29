import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A09 follow-on: register the 'extension-commerce-deliver'
 * Payload job task slug in the jobs enums. Payload stores task slugs
 * in Postgres enums, so a new task needs its values added before
 * jobs can be queued against a migrations-built database (the
 * CSI-05A / A08 pattern).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'extension-commerce-deliver';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'extension-commerce-deliver';
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'EXTENSION-PRO A09 task slug registration is additive; Postgres enum values cannot be removed safely.',
  )
}
