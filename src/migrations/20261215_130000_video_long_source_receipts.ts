import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** A disposable worker cache, not a media asset or a Payload collection. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE creator_long_edit_source_receipts (
      site_id uuid NOT NULL,
      owner_id uuid NOT NULL,
      asset_id uuid NOT NULL,
      version_key text NOT NULL CHECK (version_key ~ '^[a-f0-9]{64}$'),
      body text NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 262144),
      seal text NOT NULL CHECK (seal ~ '^[a-f0-9]{64}$'),
      expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
      PRIMARY KEY (site_id, owner_id, asset_id, version_key)
    );
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP TABLE creator_long_edit_source_receipts;`)
}
