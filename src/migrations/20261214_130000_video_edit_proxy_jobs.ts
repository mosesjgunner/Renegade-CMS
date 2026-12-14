import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// Private, disposable editing copies; intentionally not exposed as a collection or media asset.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE enum_payload_jobs_task_slug ADD VALUE IF NOT EXISTS 'creator-edit-proxy';
    ALTER TYPE enum_payload_jobs_log_task_slug ADD VALUE IF NOT EXISTS 'creator-edit-proxy';
    CREATE TABLE IF NOT EXISTS creator_edit_proxy_jobs (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL,
      owner_id uuid NOT NULL,
      pin_key text NOT NULL UNIQUE CHECK (pin_key ~ '^[a-f0-9]{64}$'),
      pin jsonb NOT NULL,
      frames integer NOT NULL CHECK (frames BETWEEN 1 AND 60),
      job_id uuid NOT NULL UNIQUE,
      recovered boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '48 hours',
      size integer,
      checksum text,
      CHECK ((size IS NULL AND checksum IS NULL) OR
        (size IS NOT NULL AND checksum IS NOT NULL
        AND size BETWEEN 1 AND 4194304 AND checksum ~ '^sha256:[a-f0-9]{64}$'))
    );
    CREATE INDEX IF NOT EXISTS creator_edit_proxy_jobs_owner_idx
      ON creator_edit_proxy_jobs (site_id, owner_id, created_at);
    CREATE INDEX IF NOT EXISTS creator_edit_proxy_jobs_expiry_idx
      ON creator_edit_proxy_jobs (expires_at);
  `)
}

export async function down(_: MigrateDownArgs): Promise<void> {
  throw new Error(
    'Clear the private edit-copy lifecycle and its jobs before removing this migration.',
  )
}
