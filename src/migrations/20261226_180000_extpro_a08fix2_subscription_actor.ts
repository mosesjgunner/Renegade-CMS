import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A08-fix-2 (B07 F-09): the recorded subscription
 * actor on extension_workflow_subscriptions. Workflow-dispatched
 * tools and commands execute under the actor who subscribed (the
 * member/operator the subscription belongs to), so the subscription
 * row must carry that identity durably. Hand-written in the house
 * style and idempotent: the fresh-migration verifier runs every
 * migration twice. Existing rows keep NULL — "no recorded actor" —
 * and the dispatcher falls back to the synthetic workflow actor for
 * them, recording the fallback in the audit.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_workflow_subscriptions" ADD COLUMN IF NOT EXISTS "actor_id" character varying;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "extension_workflow_subscriptions" DROP COLUMN IF EXISTS "actor_id";
  `)
}
