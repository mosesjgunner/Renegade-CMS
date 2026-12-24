import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/** Derived, expendable search metadata only. No credentials, source bytes or
 * canonical DAM records. Keep cache and quota claims durable across restarts. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS stock_media_search_cache (
      cache_key text PRIMARY KEY CHECK (cache_key ~ '^[0-9a-f]{64}$'),
      lease_token uuid,
      lease_until timestamptz NOT NULL,
      valid_until timestamptz NOT NULL,
      results jsonb,
      CHECK (results IS NULL OR jsonb_typeof(results) = 'array')
    );
    CREATE INDEX IF NOT EXISTS stock_media_search_cache_expiry ON stock_media_search_cache (valid_until);
    CREATE TABLE IF NOT EXISTS stock_media_search_budget (
      account_key text PRIMARY KEY CHECK (account_key ~ '^[0-9a-f]{64}$'),
      window_until timestamptz NOT NULL,
      used integer NOT NULL CHECK (used BETWEEN 0 AND 25),
      blocked_until timestamptz NOT NULL
    );
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS stock_media_search_cache;
    DROP TABLE IF EXISTS stock_media_search_budget;
  `)
}
