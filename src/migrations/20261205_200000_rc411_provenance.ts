import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE rc411_manifests (
      id uuid PRIMARY KEY,
      content_id uuid NOT NULL REFERENCES content(id) ON DELETE CASCADE,
      revision_id uuid NOT NULL REFERENCES revision_records(id) ON DELETE CASCADE,
      kid text NOT NULL,
      issuer text NOT NULL,
      envelope jsonb NOT NULL,
      public_payload jsonb NOT NULL,
      public_key jsonb NOT NULL,
      UNIQUE (content_id, revision_id, kid, issuer)
    );
    CREATE INDEX rc411_manifest_issuer_key ON rc411_manifests (issuer, kid);
    -- No cascading post deletion: the cleanup job still needs the pin receipt.
    CREATE TABLE rc411_public_exports (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL, content_id uuid NOT NULL,
      actor_id uuid NOT NULL, media_id uuid NOT NULL, revision_id uuid NOT NULL,
      node_id text NOT NULL, cid text NOT NULL, fingerprint text NOT NULL,
      desired boolean NOT NULL DEFAULT true,
      receipt text NOT NULL CHECK (receipt IN ('pending', 'unknown', 'pinned', 'unpin_pending', 'unpinned', 'invalid')),
      consent_at timestamptz NOT NULL DEFAULT now(),
      checked_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (site_id, content_id, node_id, fingerprint)
    );
    CREATE INDEX rc411_public_export_gc ON rc411_public_exports (checked_at, desired);
    CREATE INDEX rc411_public_export_cid ON rc411_public_exports (node_id, cid, desired);
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP TABLE rc411_public_exports; DROP TABLE rc411_manifests;`)
}
