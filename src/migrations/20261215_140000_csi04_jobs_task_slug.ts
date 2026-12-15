import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-04 follow-on: register the 'social-digest' Payload job task slug
 * in the jobs enums (CSI-04 registered the task in code; Payload stores
 * task slugs in Postgres enums, so the value must be added before jobs
 * queries filtering on the full registered slug list can run against a
 * migrated database — the exact step CSI-05A's csi05a_jobs_task_slug
 * migration took for 'migration-import-run').
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-digest';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-digest';
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'CSI-04 task slug registration is additive; Postgres enum values cannot be removed safely.',
  )
}
