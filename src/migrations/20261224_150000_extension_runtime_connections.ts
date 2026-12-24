import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** Canonical site connection backing for the shared extension runtime. Only
 * the explicitly supported stock providers are admitted in this first slice.
 * The earlier CE-04 provider_connections table is monetization-owned, enabled
 * only with that module, and stores external secret-manager references. Do not
 * repurpose or drop it. This table backs the shared extension runtime, not a
 * new stock-provider catalog. No raw API credential or remote response stored. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE extension_runtime_connections (
      id uuid PRIMARY KEY,
      site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      provider_key text NOT NULL CHECK (provider_key IN ('stock.pexels', 'stock.pixabay')),
      status text NOT NULL DEFAULT 'unconfigured'
        CHECK (status IN ('unconfigured', 'active', 'degraded', 'disconnected')),
      credential_ref uuid UNIQUE,
      credential_envelope jsonb,
      revision uuid NOT NULL DEFAULT gen_random_uuid(),
      tested_at timestamp(3) with time zone,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(site_id, provider_key),
      CHECK ((credential_ref IS NULL) = (credential_envelope IS NULL)),
      CHECK ((status = 'disconnected') = (credential_ref IS NULL)),
      CHECK (status <> 'active' OR tested_at IS NOT NULL)
    );
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Never silently discard a customer's configured credentials on downgrade.
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM extension_runtime_connections WHERE credential_ref IS NOT NULL) THEN
        RAISE EXCEPTION 'Disconnect provider connections before downgrade.';
      END IF;
    END $$;
    DROP TABLE IF EXISTS extension_runtime_connections;
  `)
}
