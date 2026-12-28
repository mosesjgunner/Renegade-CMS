import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_build_events(
      run_id uuid NOT NULL REFERENCES app_builder_build_runs(id) ON DELETE CASCADE,
      sequence integer NOT NULL CHECK(sequence>0),
      kind text NOT NULL CHECK(kind IN ('queued','claimed','progress','source-prepared','failed','cancelled')),
      state text NOT NULL CHECK(state IN ('queued','running','failed','cancelled')),
      epoch integer NOT NULL, progress integer NOT NULL, failure_code text,
      source_digest text, source_bytes integer,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(run_id,sequence));
    INSERT INTO app_builder_build_events(run_id,sequence,kind,state,epoch,progress,failure_code,source_digest,source_bytes,created_at)
    SELECT id,1,CASE WHEN state='running' THEN 'claimed' ELSE state::text END,state::text,epoch,progress,failure_code,source_digest,source_bytes,updated_at
    FROM app_builder_build_runs;
    CREATE FUNCTION app_builder_emit_build_event() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE event_kind text;
    BEGIN
      IF TG_OP='INSERT' THEN event_kind := 'queued';
      ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
        event_kind := CASE WHEN NEW.state='running' THEN 'claimed' ELSE NEW.state::text END;
      ELSIF NEW.state='running' AND NEW.epoch<>OLD.epoch THEN event_kind := 'claimed';
      ELSIF NEW.source_digest IS DISTINCT FROM OLD.source_digest AND NEW.source_digest IS NOT NULL THEN event_kind := 'source-prepared';
      ELSIF NEW.progress>OLD.progress THEN event_kind := 'progress';
      ELSE RETURN NEW;
      END IF;
      INSERT INTO app_builder_build_events(run_id,sequence,kind,state,epoch,progress,failure_code,source_digest,source_bytes)
      SELECT NEW.id,COALESCE(MAX(sequence),0)+1,event_kind,NEW.state::text,NEW.epoch,NEW.progress,NEW.failure_code,NEW.source_digest,NEW.source_bytes
      FROM app_builder_build_events WHERE run_id=NEW.id;
      RETURN NEW;
    END $$;
    CREATE TRIGGER app_builder_build_event AFTER INSERT OR UPDATE ON app_builder_build_runs
    FOR EACH ROW EXECUTE FUNCTION app_builder_emit_build_event();
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS(SELECT 1 FROM app_builder_build_events) THEN RAISE EXCEPTION 'Preserve app build event history'; END IF; END $$;
    DROP TRIGGER app_builder_build_event ON app_builder_build_runs;
    DROP FUNCTION app_builder_emit_build_event();
    DROP TABLE app_builder_build_events;
  `)
}
