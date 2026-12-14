import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-05A — Migration & Portability Engine foundation ledger.
 *
 * Internal migration state only; never exposed as Payload collections
 * or a public API (the service_booking_holds precedent). The canonical
 * destinations (contacts, content, forums, discussions, authors) stay
 * ordinary Payload collections written through their own hooks; these
 * tables hold the migration system's own bookkeeping:
 *
 * - migration_projects: one operator's migration effort against one
 *   destination site, with the source identity and authorization note.
 * - migration_artifacts: one uploaded source file, bounded and
 *   checksummed, with its parsed inventory. Source text is retained
 *   only until expires_at so a plan can be re-validated; it is never
 *   served back over HTTP.
 * - migration_mapping_profiles: reusable column mappings. Mappings
 *   only — no member data, no secrets (CSI-05 §3 step 3).
 * - migration_plans: an immutable, versioned plan. Once a plan is
 *   approved its mapping/report/fingerprint never change; a changed
 *   plan is a new version (superseding the old).
 * - migration_runs: one execution of an approved plan, with a durable
 *   checkpoint so progress survives worker interruption and browser
 *   close (M05). Import approval lives on the plan; publish approval
 *   is recorded separately on the run (CSI-05 §3 step 5).
 * - migration_record_links: the idempotency ledger implementing the
 *   CSI-05 §4 key (site + source instance + record type + stable
 *   external ID). One row per imported record, pointing at the
 *   canonical record it wrote, with the source checksum it wrote
 *   from — the basis for duplicate-free reruns (M04) and for
 *   detecting local edits before any approved update.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS migration_projects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      source_system text NOT NULL,
      source_instance text NOT NULL,
      purpose text NOT NULL DEFAULT '',
      authorization_note text NOT NULL DEFAULT '',
      created_by_id uuid,
      status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'archived')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS migration_projects_site_idx
      ON migration_projects(site_id, created_at);

    CREATE TABLE IF NOT EXISTS migration_artifacts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES migration_projects(id) ON DELETE CASCADE,
      format text NOT NULL CHECK (format IN ('csv', 'json')),
      record_kind text NOT NULL,
      byte_size integer NOT NULL,
      row_count integer NOT NULL,
      source_checksum text NOT NULL,
      headers jsonb NOT NULL DEFAULT '[]'::jsonb,
      source_text text NOT NULL,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS migration_artifacts_project_idx
      ON migration_artifacts(project_id, created_at);

    CREATE TABLE IF NOT EXISTS migration_mapping_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      name text NOT NULL,
      source_system text NOT NULL,
      record_kind text NOT NULL,
      mapping jsonb NOT NULL,
      created_by_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (site_id, name)
    );

    CREATE TABLE IF NOT EXISTS migration_plans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES migration_projects(id) ON DELETE CASCADE,
      version integer NOT NULL,
      artifact_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
      mapping jsonb NOT NULL,
      conflict_policy text NOT NULL DEFAULT 'skip'
        CHECK (conflict_policy IN ('skip', 'update', 'copy', 'manual-review')),
      fingerprint text NOT NULL,
      dry_run_report jsonb NOT NULL,
      status text NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'approved', 'superseded')),
      approved_by_id uuid,
      approved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (project_id, version)
    );
    CREATE INDEX IF NOT EXISTS migration_plans_project_idx
      ON migration_plans(project_id, version);

    CREATE TABLE IF NOT EXISTS migration_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      plan_id uuid NOT NULL REFERENCES migration_plans(id) ON DELETE CASCADE,
      project_id uuid NOT NULL REFERENCES migration_projects(id) ON DELETE CASCADE,
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'paused', 'cancelled', 'completed', 'failed')),
      checkpoint jsonb NOT NULL DEFAULT '{"completedSourceIds":[],"failedRows":[]}'::jsonb,
      counts jsonb NOT NULL DEFAULT '{}'::jsonb,
      started_at timestamptz,
      finished_at timestamptz,
      heartbeat_at timestamptz,
      publish_approved_by_id uuid,
      publish_approved_at timestamptz,
      published_at timestamptz,
      created_by_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS migration_runs_plan_idx
      ON migration_runs(plan_id, created_at);
    CREATE INDEX IF NOT EXISTS migration_runs_status_idx
      ON migration_runs(status, updated_at);

    CREATE TABLE IF NOT EXISTS migration_record_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      source_system text NOT NULL,
      source_instance text NOT NULL,
      record_type text NOT NULL,
      external_id text NOT NULL,
      target_collection text NOT NULL,
      target_id text NOT NULL,
      source_checksum text NOT NULL,
      written_checksum text,
      written_updated_at timestamptz,
      run_id uuid REFERENCES migration_runs(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (site_id, source_instance, record_type, external_id)
    );
    CREATE INDEX IF NOT EXISTS migration_record_links_run_idx
      ON migration_record_links(run_id);
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'CSI-05A migration ledger is additive; reconcile in-flight migration runs before removal.',
  )
}
