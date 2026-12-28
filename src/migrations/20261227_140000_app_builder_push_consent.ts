import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_push_preferences (
      device_id uuid PRIMARY KEY REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      revision integer NOT NULL CHECK (revision > 0),
      replies boolean NOT NULL DEFAULT false,
      account boolean NOT NULL DEFAULT false,
      provider text CHECK (provider IN ('apns','fcm')),
      environment text CHECK (environment IN ('sandbox','production','fixture')),
      target_ciphertext text,
      target_hash text CHECK (target_hash ~ '^[a-f0-9]{64}$'),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK ((target_ciphertext IS NULL AND target_hash IS NULL AND provider IS NULL AND environment IS NULL)
        OR (target_ciphertext IS NOT NULL AND target_hash IS NOT NULL AND provider IS NOT NULL AND environment IS NOT NULL AND (replies OR account)))
    );
    CREATE UNIQUE INDEX app_builder_push_unique_target ON app_builder_push_preferences(provider,environment,target_hash) WHERE target_hash IS NOT NULL;
    CREATE TABLE app_builder_push_receipts (
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      result_revision integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(device_id,idempotency_key)
    );
    CREATE FUNCTION app_builder_clear_revoked_push() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL THEN
        UPDATE app_builder_push_preferences SET replies=false,account=false,provider=NULL,environment=NULL,target_ciphertext=NULL,target_hash=NULL,revision=revision+1,updated_at=now() WHERE device_id=NEW.id;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER app_builder_clear_revoked_push AFTER UPDATE OF revoked_at ON app_builder_native_devices FOR EACH ROW EXECUTE FUNCTION app_builder_clear_revoked_push();
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS (SELECT 1 FROM app_builder_push_preferences) OR EXISTS (SELECT 1 FROM app_builder_push_receipts) THEN
      RAISE EXCEPTION 'Retain native consent and receipts before removing storage.';
    END IF; END $$;
    DROP TRIGGER app_builder_clear_revoked_push ON app_builder_native_devices;
    DROP FUNCTION app_builder_clear_revoked_push();
    DROP TABLE app_builder_push_receipts;
    DROP TABLE app_builder_push_preferences;
  `)
}
