import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE app_builder_staff_grants ADD COLUMN editorial_actions text[] NOT NULL DEFAULT '{}',
      ADD CONSTRAINT app_builder_staff_editorial_actions CHECK (editorial_actions <@ ARRAY['read','submit','approve']::text[]);
    CREATE TABLE app_builder_staff_editorial_receipts (
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(device_id,idempotency_key)
    );
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE app_builder_staff_editorial_receipts;
    ALTER TABLE app_builder_staff_grants DROP COLUMN editorial_actions;
  `)
}
