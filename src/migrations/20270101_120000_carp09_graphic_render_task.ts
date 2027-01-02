import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CARP-09: register the 'graphic-render' Payload job task slug in the
 * jobs enums. Payload stores task slugs in Postgres enums, so a new
 * task needs its value added before jobs can be queued against a
 * migrations-built database (the CSI-05A / EXTENSION-PRO A08 pattern).
 * Without this, the guarded queue insert for a graphic render fails
 * on any database built from migrations rather than by the dev-mode
 * schema push.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'graphic-render';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'graphic-render';
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'CARP-09 task slug registration is additive; Postgres enum values cannot be removed safely.',
  )
}
