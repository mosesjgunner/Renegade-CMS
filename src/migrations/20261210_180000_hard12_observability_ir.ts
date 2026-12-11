import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * V1-HARD-12 (HC-111 + registration integrity): the queue-depth
 * history table behind operations-queue-samples, and the two new
 * operations task slugs on the jobs enums (sampler + audit
 * retention), following the HARD-07 hand-authored pattern.
 * migrate:create's interactive enum matching cannot run on this rig;
 * every statement below mirrors the generated DDL conventions of the
 * surrounding migrations and is idempotent.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "operations_queue_samples" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "sampled_at" timestamp(3) with time zone NOT NULL,
      "queue" varchar NOT NULL,
      "pending" numeric NOT NULL,
      "cap" numeric NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "operations_queue_samples_sampled_at_idx" ON "operations_queue_samples" USING btree ("sampled_at");
    CREATE INDEX IF NOT EXISTS "operations_queue_samples_queue_idx" ON "operations_queue_samples" USING btree ("queue");
    CREATE INDEX IF NOT EXISTS "operations_queue_samples_queue_sampled_at_idx" ON "operations_queue_samples" USING btree ("queue", "sampled_at");
    CREATE INDEX IF NOT EXISTS "operations_queue_samples_updated_at_idx" ON "operations_queue_samples" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "operations_queue_samples_created_at_idx" ON "operations_queue_samples" USING btree ("created_at");
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "operations_queue_samples_id" uuid;
    DO $$ BEGIN ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_operations_queue_samples_fk" FOREIGN KEY ("operations_queue_samples_id") REFERENCES "operations_queue_samples"("id") ON DELETE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_operations_queue_samples_id_idx" ON "payload_locked_documents_rels" ("operations_queue_samples_id");
  `)
  await db.execute(
    sql.raw(`
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'operations-queue-depth-sample';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'operations-audit-retention';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'operations-queue-depth-sample';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'operations-audit-retention';
  `),
  )
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    '20261210_180000_hard12_observability_ir is additive; rollback requires a reviewed data migration.',
  )
}
