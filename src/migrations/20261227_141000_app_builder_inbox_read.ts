import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE app_builder_inbox_read_receipts (
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      marked integer NOT NULL CHECK (marked IN (0,1)),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(device_id,idempotency_key)
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS (SELECT 1 FROM app_builder_inbox_read_receipts) THEN
      RAISE EXCEPTION 'Retain native inbox receipts before removing storage.';
    END IF; END $$;
    DROP TABLE app_builder_inbox_read_receipts;
  `)
}
