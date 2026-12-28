import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_build_intents (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision>0),
      actor_id uuid NOT NULL,
      idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
      digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      intent jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (site_id,app_id,actor_id,idempotency_key),
      UNIQUE (id,site_id,app_id,actor_id),
      FOREIGN KEY (site_id,app_id,revision) REFERENCES app_builder_revisions(site_id,app_id,revision) ON DELETE RESTRICT
    );
    CREATE TABLE app_builder_build_runs (
      id uuid PRIMARY KEY,
      intent_id uuid NOT NULL UNIQUE,
      site_id uuid NOT NULL,
      app_id uuid NOT NULL,
      actor_id uuid NOT NULL,
      execute_key text NOT NULL CHECK (length(execute_key) BETWEEN 1 AND 128),
      execute_digest text NOT NULL CHECK (execute_digest ~ '^[a-f0-9]{64}$'),
      state text NOT NULL CHECK (state IN ('queued','running','failed','cancelled')),
      epoch integer NOT NULL DEFAULT 0 CHECK (epoch>=0),
      progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 99),
      worker_id text,
      lease_until timestamptz,
      failure_code text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (site_id,app_id,actor_id,execute_key),
      FOREIGN KEY (intent_id,site_id,app_id,actor_id) REFERENCES app_builder_build_intents(id,site_id,app_id,actor_id) ON DELETE RESTRICT,
      CHECK ((state='running') = (worker_id IS NOT NULL AND lease_until IS NOT NULL)),
      CHECK ((state='failed') = (failure_code IS NOT NULL))
    );
    CREATE UNIQUE INDEX app_builder_build_one_active_site
      ON app_builder_build_runs(site_id) WHERE state IN ('queued','running');
    CREATE INDEX app_builder_build_claim ON app_builder_build_runs(state,updated_at,id);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM app_builder_build_intents) OR EXISTS (SELECT 1 FROM app_builder_build_runs) THEN
        RAISE EXCEPTION 'Drain and export app build history before removing build job storage.';
      END IF;
    END $$;
    DROP TABLE app_builder_build_runs;
    DROP TABLE app_builder_build_intents;
  `)
}
