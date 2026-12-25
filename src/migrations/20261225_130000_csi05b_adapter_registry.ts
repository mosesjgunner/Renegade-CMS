import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-05B — adapter registry support: manual handoff tasks.
 *
 * The Facebook Groups adapter (and later assisted adapters) raise
 * manual handoff tasks for steps with no supported automated path
 * (CSI-05 §7: posting into the source group, editing its description).
 * A task row is an operator to-do with ready copy — it is never a
 * delivery record and carries no provider receipt. Tasks are raised
 * at plan-build time (the dry run names them before approval) and
 * belong to the plan version that raised them.
 *
 * Internal migration bookkeeping only, like the 05A ledger tables:
 * never a Payload collection, never served as a public API.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS migration_manual_tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES migration_projects(id) ON DELETE CASCADE,
      plan_id uuid NOT NULL REFERENCES migration_plans(id) ON DELETE CASCADE,
      kind text NOT NULL,
      title text NOT NULL,
      detail text NOT NULL DEFAULT '',
      copy text,
      status text NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'done', 'dismissed')),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (plan_id, kind, title)
    );
    CREATE INDEX IF NOT EXISTS migration_manual_tasks_project_idx
      ON migration_manual_tasks(project_id, created_at);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS migration_manual_tasks;
  `)
}
