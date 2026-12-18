import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-03: public engagement adapters, tranche one (charter §7
 * SOI-03; SOI-01 CONTRACTS §5).
 *
 * The only schema change this pass needs is the action-intent
 * execution job slug in both jobs enums — the storage for the
 * tranche (conversations, items, action intents, checkpoints)
 * already exists from SOI-02, and the adapters are code-side
 * registrations against the SOI-02 registries. Following the
 * CSI-05A / SOI-02 precedent, the slug ships in the same delivery
 * as the task that uses it, and enum values are additive-only:
 * `down` intentionally does not remove them (a value in use by a
 * historical job row cannot be dropped safely).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'social-action-execute';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'social-action-execute';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Additive-only by design (see header): enum values are never
  // removed by a down migration in this codebase.
  await db.execute(sql`SELECT 1`)
}
