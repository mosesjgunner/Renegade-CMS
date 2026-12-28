import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE app_builder_staff_grants ADD COLUMN moderation boolean NOT NULL DEFAULT false;
    CREATE TABLE app_builder_staff_moderation_receipts (
      device_id uuid NOT NULL REFERENCES app_builder_native_devices(id) ON DELETE CASCADE,
      idempotency_key uuid NOT NULL,
      digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(device_id,idempotency_key)
    );
    CREATE TABLE room_moderation_audit (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL,
      conversation_id uuid NOT NULL,
      actor_member_id uuid NOT NULL,
      actor_user_id uuid NOT NULL,
      action text NOT NULL CHECK(action IN ('pin','unpin','remove','approve-speaker','decline-speaker')),
      target_id uuid NOT NULL,
      reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 500),
      review_digest text NOT NULL CHECK(review_digest ~ '^[0-9a-f]{64}$'),
      created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX room_moderation_audit_scope ON room_moderation_audit(site_id,conversation_id,created_at DESC);
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN IF EXISTS (SELECT 1 FROM room_moderation_audit) OR EXISTS (SELECT 1 FROM app_builder_staff_grants WHERE moderation) THEN RAISE EXCEPTION 'Moderation audit history must be preserved'; END IF; END $$;
    DROP TABLE room_moderation_audit;
    DROP TABLE app_builder_staff_moderation_receipts;
    ALTER TABLE app_builder_staff_grants DROP COLUMN moderation;
  `)
}
