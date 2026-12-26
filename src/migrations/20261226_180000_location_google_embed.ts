import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// Add to the shared site-scoped connection boundary; never create a second registry.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE extension_runtime_connections DROP CONSTRAINT extension_runtime_connections_provider_key_check;
    ALTER TABLE extension_runtime_connections ADD CONSTRAINT extension_runtime_connections_provider_key_check
      CHECK (provider_key IN ('stock.pexels','stock.pixabay','location.google-embed'));
    ALTER TABLE extension_runtime_connections ADD COLUMN verification_source text
      CHECK (verification_source IN ('real-provider','fixture'));
  `)
}
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM extension_runtime_connections WHERE provider_key = 'location.google-embed') THEN
        RAISE EXCEPTION 'Export/remove map connection records explicitly before downgrade.';
      END IF;
    END $$;
    ALTER TABLE extension_runtime_connections DROP COLUMN verification_source;
    ALTER TABLE extension_runtime_connections DROP CONSTRAINT extension_runtime_connections_provider_key_check;
    ALTER TABLE extension_runtime_connections ADD CONSTRAINT extension_runtime_connections_provider_key_check
      CHECK (provider_key IN ('stock.pexels','stock.pixabay'));
  `)
}
