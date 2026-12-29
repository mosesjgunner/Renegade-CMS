import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE app_builder_build_runs
      DROP CONSTRAINT app_builder_build_runs_state_check,
      DROP CONSTRAINT app_builder_build_runs_progress_check,
      ADD COLUMN attestation jsonb,
      ADD CONSTRAINT app_builder_build_runs_state_check CHECK(state IN ('queued','running','failed','cancelled','succeeded')),
      ADD CONSTRAINT app_builder_build_runs_progress_check CHECK(progress BETWEEN 0 AND 100 AND (state='succeeded')=(progress=100)),
      ADD CONSTRAINT app_builder_build_attestation CHECK((state='succeeded')=(attestation IS NOT NULL)),
      ADD CONSTRAINT app_builder_build_run_scope_identity UNIQUE(id,site_id,app_id);
    ALTER TABLE app_builder_build_events
      DROP CONSTRAINT app_builder_build_events_kind_check,
      DROP CONSTRAINT app_builder_build_events_state_check,
      ADD CONSTRAINT app_builder_build_events_kind_check CHECK(kind IN ('queued','claimed','progress','source-prepared','failed','cancelled','succeeded')),
      ADD CONSTRAINT app_builder_build_events_state_check CHECK(state IN ('queued','running','failed','cancelled','succeeded'));
    CREATE TABLE app_builder_artifacts (
      id uuid PRIMARY KEY,
      run_id uuid NOT NULL,
      site_id uuid NOT NULL, app_id uuid NOT NULL,
      epoch integer NOT NULL CHECK(epoch>0), worker_id text NOT NULL,
      format text NOT NULL CHECK(format IN ('apk','aab')),
      digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
      byte_count integer NOT NULL CHECK(byte_count>0 AND byte_count<=67108864),
      storage_key text NOT NULL UNIQUE,
      attestation jsonb NOT NULL,
      state text NOT NULL CHECK(state IN ('staging','ready','discarded','purged')),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE(run_id,epoch),
      FOREIGN KEY(run_id,site_id,app_id) REFERENCES app_builder_build_runs(id,site_id,app_id) ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX app_builder_one_ready_artifact ON app_builder_artifacts(run_id) WHERE state='ready';
    CREATE INDEX app_builder_artifact_site_state ON app_builder_artifacts(site_id,state);
    CREATE TABLE app_builder_artifact_tickets (
      token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
      artifact_id uuid NOT NULL REFERENCES app_builder_artifacts(id) ON DELETE RESTRICT,
      actor_id uuid NOT NULL, session_id uuid NOT NULL,
      permission_revision integer NOT NULL CHECK(permission_revision>0),
      expires_at timestamptz NOT NULL,
      consumed_at timestamptz, revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX app_builder_artifact_ticket_expiry ON app_builder_artifact_tickets(expires_at);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_artifacts) OR EXISTS(SELECT 1 FROM app_builder_artifact_tickets) OR EXISTS(SELECT 1 FROM app_builder_build_runs WHERE state='succeeded') THEN RAISE EXCEPTION 'Preserve app artifact and ticket history before rollback'; END IF; END $$;
    DROP TABLE app_builder_artifact_tickets;
    DROP TABLE app_builder_artifacts;
    ALTER TABLE app_builder_build_events DROP CONSTRAINT app_builder_build_events_kind_check, DROP CONSTRAINT app_builder_build_events_state_check,
      ADD CONSTRAINT app_builder_build_events_kind_check CHECK(kind IN ('queued','claimed','progress','source-prepared','failed','cancelled')),
      ADD CONSTRAINT app_builder_build_events_state_check CHECK(state IN ('queued','running','failed','cancelled'));
    ALTER TABLE app_builder_build_runs DROP CONSTRAINT app_builder_build_attestation, DROP CONSTRAINT app_builder_build_run_scope_identity, DROP CONSTRAINT app_builder_build_runs_state_check, DROP CONSTRAINT app_builder_build_runs_progress_check, DROP COLUMN attestation,
      ADD CONSTRAINT app_builder_build_runs_state_check CHECK(state IN ('queued','running','failed','cancelled')),
      ADD CONSTRAINT app_builder_build_runs_progress_check CHECK(progress BETWEEN 0 AND 99);
  `)
}
