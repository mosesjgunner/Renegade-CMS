import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * ACQ-01C: first-party destination and link-routing tools
 * (charter §6).
 *
 * What genuinely did not exist (ACQ-01A BASELINE rows 9/11/12):
 * 1. `acquisition_links` — the tracked-link store. The baseline
 *    found defenses pre-proven in adjacent code (public-redirects,
 *    the affiliate redirect) but no key model with revocation state:
 *    a site-scoped opaque key, the stored same-site target path, an
 *    optional campaign, a channel label, an active/revoked/retired
 *    lifecycle, an optional expiry, and an aggregate visit counter
 *    that stores no visitor identifier.
 * 2. `link_hubs` + `link_hub_tiles` — the link-in-bio hub on the
 *    customer’s own domain. Tiles are first-class rows (not a layout
 *    array) so each carries its own schedule window, pinned/order
 *    state and campaign mapping as queryable fields.
 *
 * Both stores are NEW collections — no column is added to any
 * collection that existed at the frozen baseline, so the
 * verify-upgrade-migration sentinels are untouched. All changes are
 * additive and follow the SOI-13A migration shape. `down` drops
 * exactly what `up` creates.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_acquisition_links_status" AS ENUM('active', 'revoked', 'retired');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "acquisition_links" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "key" varchar NOT NULL,
      "campaign_id" uuid,
      "target_path" varchar NOT NULL,
      "channel" varchar,
      "status" "public"."enum_acquisition_links_status" DEFAULT 'active' NOT NULL,
      "expires_at" timestamp(3) with time zone,
      "visit_count" numeric DEFAULT 0,
      "last_visit_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "acquisition_links" ADD CONSTRAINT "acquisition_links_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "acquisition_links" ADD CONSTRAINT "acquisition_links_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "acquisition_links" ADD CONSTRAINT "acquisition_links_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "acquisition_links" ADD CONSTRAINT "acquisition_links_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "acquisition_links" ADD CONSTRAINT "acquisition_links_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_site_idx" ON "acquisition_links" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_publication_idx" ON "acquisition_links" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_space_idx" ON "acquisition_links" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_owner_idx" ON "acquisition_links" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_key_idx" ON "acquisition_links" ("key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_campaign_idx" ON "acquisition_links" ("campaign_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "acquisition_links_site_key_idx" ON "acquisition_links" ("site_id", "key");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_updated_at_idx" ON "acquisition_links" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "acquisition_links_created_at_idx" ON "acquisition_links" ("created_at");`,
  )

  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_link_hubs_status" AS ENUM('draft', 'published');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_link_hubs_visibility" AS ENUM('public', 'private');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "link_hubs" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "title" varchar NOT NULL,
      "path" varchar DEFAULT '/links' NOT NULL,
      "status" "public"."enum_link_hubs_status" DEFAULT 'draft' NOT NULL,
      "visibility" "public"."enum_link_hubs_visibility" DEFAULT 'public' NOT NULL,
      "header_text" varchar,
      "primary_label" varchar,
      "primary_target_path" varchar,
      "locale" varchar,
      "seo_no_index" boolean DEFAULT false,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hubs" ADD CONSTRAINT "link_hubs_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hubs" ADD CONSTRAINT "link_hubs_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hubs" ADD CONSTRAINT "link_hubs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hubs" ADD CONSTRAINT "link_hubs_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "link_hubs_site_idx" ON "link_hubs" ("site_id");`)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hubs_publication_idx" ON "link_hubs" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hubs_space_idx" ON "link_hubs" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hubs_owner_idx" ON "link_hubs" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS "link_hubs_site_path_idx" ON "link_hubs" ("site_id", "path");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hubs_updated_at_idx" ON "link_hubs" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hubs_created_at_idx" ON "link_hubs" ("created_at");`,
  )

  await db.execute(sql`
    DO $$ BEGIN
      CREATE TYPE "public"."enum_link_hub_tiles_kind" AS ENUM('page', 'source', 'external', 'cta');
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "link_hub_tiles" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "site_id" uuid NOT NULL,
      "publication_id" uuid,
      "space_id" uuid,
      "owner_id" uuid,
      "hub_id" uuid NOT NULL,
      "label" varchar NOT NULL,
      "kind" "public"."enum_link_hub_tiles_kind" DEFAULT 'page' NOT NULL,
      "target_path" varchar,
      "external_url" varchar,
      "campaign_id" uuid,
      "pinned" boolean DEFAULT false,
      "sort_order" numeric DEFAULT 0,
      "starts_at" timestamp(3) with time zone,
      "expires_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_owner_id_members_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_hub_id_link_hubs_id_fk" FOREIGN KEY ("hub_id") REFERENCES "public"."link_hubs"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "link_hub_tiles" ADD CONSTRAINT "link_hub_tiles_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_site_idx" ON "link_hub_tiles" ("site_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_publication_idx" ON "link_hub_tiles" ("publication_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_space_idx" ON "link_hub_tiles" ("space_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_owner_idx" ON "link_hub_tiles" ("owner_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_hub_idx" ON "link_hub_tiles" ("hub_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_campaign_idx" ON "link_hub_tiles" ("campaign_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_updated_at_idx" ON "link_hub_tiles" ("updated_at");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "link_hub_tiles_created_at_idx" ON "link_hub_tiles" ("created_at");`,
  )

  // Payload’s locked-documents relation table gains one column per
  // registered collection (the SOI-13A pattern); without these, any
  // document-lock check across the schema fails on the new slugs.
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "acquisition_links_id" uuid;`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "link_hubs_id" uuid;`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "link_hub_tiles_id" uuid;`,
  )
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_acquisition_links_fk" FOREIGN KEY ("acquisition_links_id") REFERENCES "public"."acquisition_links"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_link_hubs_fk" FOREIGN KEY ("link_hubs_id") REFERENCES "public"."link_hubs"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(sql`
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_link_hub_tiles_fk" FOREIGN KEY ("link_hub_tiles_id") REFERENCES "public"."link_hub_tiles"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `)
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_acquisition_links_id_idx" ON "payload_locked_documents_rels" ("acquisition_links_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_link_hubs_id_idx" ON "payload_locked_documents_rels" ("link_hubs_id");`,
  )
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_link_hub_tiles_id_idx" ON "payload_locked_documents_rels" ("link_hub_tiles_id");`,
  )
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "link_hub_tiles_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "link_hubs_id";`,
  )
  await db.execute(
    sql`ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "acquisition_links_id";`,
  )
  await db.execute(sql`DROP TABLE IF EXISTS "link_hub_tiles";`)
  await db.execute(sql`DROP TABLE IF EXISTS "link_hubs";`)
  await db.execute(sql`DROP TABLE IF EXISTS "acquisition_links";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_link_hub_tiles_kind";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_link_hubs_visibility";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_link_hubs_status";`)
  await db.execute(sql`DROP TYPE IF EXISTS "public"."enum_acquisition_links_status";`)
}
