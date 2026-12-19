import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * SOI-04: public engagement tranche two + private conversations
 * (charter §7 SOI-04; OWNER-APPROVALS Q4 split as adopted
 * 2026-12-18 — Google reviews IN, WhatsApp OUT to SOI-11).
 *
 * The only schema change this pass needs is the
 * `google-business` value in the network select enums: Google
 * Business Profile is an extended channel whose reviews project
 * through the SOI-02 runtime like any other network, so its
 * connection is a `social-accounts` row and the value must exist
 * in every enum the shared `networks` option list feeds
 * (accounts, network variants, work items, saved queries, API
 * spend). Everything else in the tranche — adapters, poll
 * sources, normalizers, the private-reply/reaction executor
 * operations — is code-side against SOI-02 storage and the
 * SOI-02 operation enum, which already carries `reply-private`
 * and `react`. Enum values are additive-only: `down`
 * intentionally does not remove the value (the CSI-05A / SOI-03
 * precedent).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_social_accounts_network" ADD VALUE IF NOT EXISTS 'google-business';
    ALTER TYPE "public"."enum_social_network_variants_network" ADD VALUE IF NOT EXISTS 'google-business';
    ALTER TYPE "public"."enum_social_work_items_network" ADD VALUE IF NOT EXISTS 'google-business';
    ALTER TYPE "public"."enum_social_saved_queries_network" ADD VALUE IF NOT EXISTS 'google-business';
    ALTER TYPE "public"."enum_social_api_spend_network" ADD VALUE IF NOT EXISTS 'google-business';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Additive-only by design (see header): enum values are never
  // removed by a down migration in this codebase.
  await db.execute(sql`SELECT 1`)
}
