import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * ACQ-01A: the acquisition contract's genuinely missing data.
 *
 * The ACQ-01 baseline audit (docs/research/audience-acquisition/
 * BASELINE.md) mapped every field of the charter §4 specification to
 * an existing record — source, revision, canonical URL, variants,
 * approval, queue and delivery already live on social-drafts /
 * social-network-variants / social-queue-items / external-posts, and
 * drafts already relate to `campaigns`. What did not exist anywhere:
 *
 * 1. On `campaigns` (an unwired schema shell since RC3; no service
 *    reads or writes it — RC4-07 named it plainly): a typed goal kind
 *    (the existing `goal` JSON is a fundraising amount/currency, a
 *    different meaning), a typed destination + reference, a locale,
 *    and the stable opaque acquisition key. The key is unique per
 *    site; rows without a key never collide (Postgres treats NULLs
 *    as distinct in a unique index).
 * 2. On `social_network_variants`: the placement strategy for the
 *    account (how a person can actually reach the destination from
 *    that placement) and the timestamp at which that placement was
 *    last evidenced. Unset means unassessed and is treated as
 *    `unsupported` by the contract — never silently supported.
 *
 * All changes are additive and follow the CSI-03 migration shape.
 * `down` drops the columns, indexes and the two new enum types;
 * nothing pre-existing is touched in either direction.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_campaigns_goal_kind" AS ENUM('member-signup', 'newsletter-confirmation', 'qualified-participation', 'event-registration', 'lead-submission', 'commerce-completion');
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_campaigns_destination_type" AS ENUM('canonical-source', 'landing-page', 'link-hub', 'form', 'product', 'event', 'custom-path');
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_social_network_variants_placement" AS ENUM('direct-link', 'bio-hub', 'story-link-assisted', 'related-video', 'profile-link', 'manual-instructions', 'unsupported');
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END $$;
  `)
  await db.execute(
    sql`ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "goal_kind" "public"."enum_campaigns_goal_kind";`,
  )
  await db.execute(
    sql`ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "destination_type" "public"."enum_campaigns_destination_type";`,
  )
  await db.execute(sql`ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "destination_ref" varchar;`)
  await db.execute(sql`ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "locale" varchar;`)
  await db.execute(sql`ALTER TABLE "campaigns" ADD COLUMN IF NOT EXISTS "acquisition_key" varchar;`)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "campaigns_acquisition_key_idx" ON "campaigns" ("acquisition_key");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "campaigns_site_acquisition_key_idx" ON "campaigns" ("site_id", "acquisition_key");`,
  )
  await db.execute(
    sql`ALTER TABLE "social_network_variants" ADD COLUMN IF NOT EXISTS "placement" "public"."enum_social_network_variants_placement";`,
  )
  await db.execute(
    sql`ALTER TABLE "social_network_variants" ADD COLUMN IF NOT EXISTS "placement_evidence_at" timestamp(3) with time zone;`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "social_network_variants" DROP COLUMN IF EXISTS "placement_evidence_at";`,
  )
  await db.execute(sql`ALTER TABLE "social_network_variants" DROP COLUMN IF EXISTS "placement";`)
  await db.execute(sql`DROP INDEX IF EXISTS "campaigns_site_acquisition_key_idx";`)
  await db.execute(sql`DROP INDEX IF EXISTS "campaigns_acquisition_key_idx";`)
  await db.execute(sql`ALTER TABLE "campaigns" DROP COLUMN IF EXISTS "acquisition_key";`)
  await db.execute(sql`ALTER TABLE "campaigns" DROP COLUMN IF EXISTS "locale";`)
  await db.execute(sql`ALTER TABLE "campaigns" DROP COLUMN IF EXISTS "destination_ref";`)
  await db.execute(sql`ALTER TABLE "campaigns" DROP COLUMN IF EXISTS "destination_type";`)
  await db.execute(sql`ALTER TABLE "campaigns" DROP COLUMN IF EXISTS "goal_kind";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_social_network_variants_placement";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_campaigns_destination_type";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_campaigns_goal_kind";`)
}
