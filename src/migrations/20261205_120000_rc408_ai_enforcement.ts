import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-08: RAI-00 enforcement storage.
 *
 * Three hand-managed side tables plus one additive column, following the
 * RC4-05/06 pattern of raw-SQL migrations beside Payload collections:
 *
 * - `ai_connections.requests_per_minute`: the per-connection request rate
 *   limit the AI gateway now enforces (previously no rate limit was
 *   declared anywhere). Existing rows default to 60/min.
 * - `ai_rate_windows`: fixed-window counters shared by the gateway, the
 *   provider probe path, and agent tool dispatch. One row per
 *   (scope key, window start); consumption is a single atomic upsert so
 *   concurrent callers cannot both pass the limit.
 * - `agent_runs` / `agent_tool_calls`: the durable run/step/audit store
 *   for the agent tool system (#60). Tool calls carry a unique
 *   (tool, idempotency_key) pair so a retried invocation replays the
 *   recorded outcome instead of executing twice, and an
 *   `outcome_unknown` flag for timeouts, where the tool may have acted
 *   before the deadline fired — never silently rewritten as a failure.
 *
 * Also registers the `analytics-rollup-aggregation` job task slug in both
 * persisted payload-jobs enums (the rollup writer in #34).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "ai_connections" ADD COLUMN IF NOT EXISTS "requests_per_minute" integer NOT NULL DEFAULT 60;
    CREATE TABLE IF NOT EXISTS "ai_rate_windows" (
      "scope_key" text NOT NULL,
      "window_start" timestamptz NOT NULL,
      "count" integer NOT NULL DEFAULT 0,
      PRIMARY KEY ("scope_key", "window_start")
    );
    CREATE TABLE IF NOT EXISTS "agent_runs" (
      "id" uuid PRIMARY KEY,
      "agent_id" text NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "actor_id" uuid,
      "status" text NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS "agent_runs_site_idx" ON "agent_runs" ("site_id");
    CREATE TABLE IF NOT EXISTS "agent_tool_calls" (
      "id" uuid PRIMARY KEY,
      "run_id" uuid NOT NULL REFERENCES "agent_runs"("id"),
      "tool" text NOT NULL,
      "input" jsonb NOT NULL DEFAULT '{}'::jsonb,
      "output" jsonb,
      "status" text NOT NULL,
      "audit_id" text NOT NULL,
      "idempotency_key" text,
      "outcome_unknown" boolean NOT NULL DEFAULT false,
      "error" text,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "agent_tool_calls_idempotency_idx"
      ON "agent_tool_calls" ("tool", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
    CREATE INDEX IF NOT EXISTS "agent_tool_calls_run_idx" ON "agent_tool_calls" ("run_id");
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'analytics-rollup-aggregation';
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'analytics-rollup-aggregation';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS "agent_tool_calls";
    DROP TABLE IF EXISTS "agent_runs";
    DROP TABLE IF EXISTS "ai_rate_windows";
    ALTER TABLE "ai_connections" DROP COLUMN IF EXISTS "requests_per_minute";
  `)
}
