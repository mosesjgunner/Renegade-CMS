import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * CSI-03: provider verification schema alignment.
 *
 * 1. The `social_accounts` network enum (and its twin on
 *    `social_network_variants`) predates four networks the collection
 *    definition has carried since: mastodon, pinterest, telegram and
 *    discord exist in `src/collections/Social.ts` and in the generated
 *    payload types, but a migration-built database rejects them, so
 *    those accounts (and their variants) cannot persist at all. This
 *    migration brings both database enums in line with the collection
 *    definition. (Found by the CSI-01 lane against a fresh migration
 *    chain; the accounts enum is the reported defect, the variants
 *    enum carries the identical gap and would fail the same way the
 *    first time a variant is written for one of these networks.)
 *
 * 2. `credential_health` gains `unverified`: CSI-03 makes connection
 *    health an earned state (credentials proven against the provider's
 *    identity endpoint). A connection whose credentials were supplied
 *    but could not be proven — or whose provider offers no
 *    verification route — needs a state that says exactly that instead
 *    of borrowing `healthy`.
 *
 * 3. `external_posts` gains `delivery_method`: a manual-handoff
 *    completion is an operator-reported live post, never a
 *    provider-verified delivery (CSI-00 A03). The provenance of every
 *    external post is now part of the data model; rows created by the
 *    provider executor default to `provider-api`, and
 *    `completeManualHandoff` writes `manual-handoff` explicitly.
 *
 * All changes are additive. PostgreSQL cannot remove enum values
 * without recreating the type, so `down` reverses only the
 * external_posts column/type and leaves the added enum values in
 * place (they are inert once no code writes them).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'mastodon';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'pinterest';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'telegram';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'discord';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'mastodon';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'pinterest';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'telegram';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'discord';`,
  )
  await db.execute(
    sql`ALTER TYPE "public"."enum_social_accounts_credential_health" ADD VALUE IF NOT EXISTS 'unverified';`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_external_posts_delivery_method" AS ENUM('provider-api', 'manual-handoff');
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END $$;
  `)
  await db.execute(
    sql`ALTER TABLE "external_posts" ADD COLUMN IF NOT EXISTS "delivery_method" "public"."enum_external_posts_delivery_method" DEFAULT 'provider-api' NOT NULL;`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`ALTER TABLE "external_posts" DROP COLUMN IF EXISTS "delivery_method";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_external_posts_delivery_method";`)
  // The enum values added above cannot be removed in place; they stay
  // in the type definitions, unused, if this migration is rolled back.
}
