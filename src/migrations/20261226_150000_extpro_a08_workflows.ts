import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * EXTENSION-PRO A08: the two workflow collections —
 * extension_workflow_subscriptions (the operator's persisted decision
 * to run a code-registered binding, with approved grants and approval
 * state) and extension_workflow_runs (the durable run journal behind
 * the extension-workflow-run task). Hand-written in the house style;
 * the DDL mirrors what Payload's schema builder produces for the
 * collections and is idempotent — the fresh-migration verifier runs
 * every migration twice. The payload_locked_documents_rels columns
 * are part of that mirror, as in the A07 migration.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_workflow_subscriptions_approval" AS ENUM('not-required', 'pending', 'approved', 'denied');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_workflow_runs_trigger_kind" AS ENUM('event', 'schedule', 'manual');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_workflow_runs_status" AS ENUM('queued', 'awaiting-approval', 'running', 'completed', 'failed', 'dead-letter', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_workflow_runs_dispatch_state" AS ENUM('none', 'committed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_extension_workflow_runs_approval_status" AS ENUM('not-required', 'pending', 'approved', 'denied');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "extension_workflow_subscriptions" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    binding_id character varying NOT NULL,
    plugin character varying NOT NULL,
    site_id character varying,
    enabled boolean DEFAULT true,
    approved_grants jsonb DEFAULT '[]'::jsonb NOT NULL,
    approval enum_extension_workflow_subscriptions_approval DEFAULT 'not-required'::enum_extension_workflow_subscriptions_approval NOT NULL,
    config jsonb DEFAULT '{}'::jsonb,
    last_scheduled_at timestamp(3) with time zone,
    revision numeric DEFAULT 1 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "extension_workflow_subscriptions_binding_id_idx" ON "extension_workflow_subscriptions" (binding_id);
CREATE INDEX IF NOT EXISTS "extension_workflow_subscriptions_plugin_idx" ON "extension_workflow_subscriptions" (plugin);
CREATE INDEX IF NOT EXISTS "extension_workflow_subscriptions_site_id_idx" ON "extension_workflow_subscriptions" (site_id);
CREATE TABLE IF NOT EXISTS "extension_workflow_runs" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    subscription_id character varying NOT NULL,
    binding_id character varying NOT NULL,
    plugin character varying NOT NULL,
    site_id character varying,
    trigger_kind enum_extension_workflow_runs_trigger_kind NOT NULL,
    trigger_event character varying,
    input jsonb DEFAULT '{}'::jsonb NOT NULL,
    idempotency_key character varying NOT NULL,
    status enum_extension_workflow_runs_status DEFAULT 'queued'::enum_extension_workflow_runs_status NOT NULL,
    attempts numeric DEFAULT 0 NOT NULL,
    dispatch_state enum_extension_workflow_runs_dispatch_state DEFAULT 'none'::enum_extension_workflow_runs_dispatch_state NOT NULL,
    output jsonb,
    tool_calls jsonb DEFAULT '[]'::jsonb NOT NULL,
    generation numeric,
    approved_digest character varying,
    grants_snapshot jsonb DEFAULT '[]'::jsonb NOT NULL,
    approval_status enum_extension_workflow_runs_approval_status DEFAULT 'not-required'::enum_extension_workflow_runs_approval_status NOT NULL,
    approval_by character varying,
    error character varying,
    error_code character varying,
    activity_event_id character varying,
    notification_id character varying,
    job_id character varying,
    next_attempt_at timestamp(3) with time zone,
    cancel_requested boolean DEFAULT false,
    replay_count numeric DEFAULT 0 NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_subscription_id_idx" ON "extension_workflow_runs" (subscription_id);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_binding_id_idx" ON "extension_workflow_runs" (binding_id);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_plugin_idx" ON "extension_workflow_runs" (plugin);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_site_id_idx" ON "extension_workflow_runs" (site_id);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_status_idx" ON "extension_workflow_runs" (status);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_error_code_idx" ON "extension_workflow_runs" (error_code);
CREATE INDEX IF NOT EXISTS "extension_workflow_runs_next_attempt_at_idx" ON "extension_workflow_runs" (next_attempt_at);
CREATE UNIQUE INDEX IF NOT EXISTS "extension_workflow_runs_idempotency_key_uidx" ON "extension_workflow_runs" (idempotency_key);
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_workflow_subscriptions_id" uuid;
ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "extension_workflow_runs_id" uuid;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_workflow_runs_id";
ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "extension_workflow_subscriptions_id";
DROP TABLE IF EXISTS "extension_workflow_runs";
DROP TABLE IF EXISTS "extension_workflow_subscriptions";
DROP TYPE IF EXISTS "public"."enum_extension_workflow_runs_approval_status";
DROP TYPE IF EXISTS "public"."enum_extension_workflow_runs_dispatch_state";
DROP TYPE IF EXISTS "public"."enum_extension_workflow_runs_status";
DROP TYPE IF EXISTS "public"."enum_extension_workflow_runs_trigger_kind";
DROP TYPE IF EXISTS "public"."enum_extension_workflow_subscriptions_approval";
  `)
}
