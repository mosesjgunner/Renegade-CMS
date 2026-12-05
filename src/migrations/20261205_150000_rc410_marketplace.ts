import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-10: Marketplace (#52) schema — market_sellers, market_listings,
 * market_fees, market_catalog_submissions (+ the stocking-modes child
 * table). Hand-written in the house style (the schema generator
 * prompts interactively in this environment); the DDL mirrors exactly
 * what Payload's own schema builder produces for these collections,
 * captured from a push-enabled scratch boot and made idempotent —
 * the fresh-migration verifier runs every migration twice.
 *
 * The unique index on market_fees(order_id) is the final guard behind
 * the fee service's find-first accrual: one order can ever accrue one
 * market fee, however many times settlement replays.
 */

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_catalog_submissions_status" AS ENUM('accepted', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_fees_basis" AS ENUM('hosted-free', 'flat-plus-percent');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_fees_status" AS ENUM('accrued', 'reversed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_listings_status" AS ENUM('listed', 'delisted', 'taken-down');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_listings_stocking_mode" AS ENUM('own-inventory', 'affiliate', 'dropship');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_sellers_hosting_mode" AS ENUM('hosted', 'self-hosted');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_sellers_status" AS ENUM('pending', 'active', 'suspended');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "public"."enum_market_sellers_stocking_modes" AS ENUM('own-inventory', 'affiliate', 'dropship');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "market_catalog_submissions" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    site_id uuid NOT NULL,
    publication_id uuid,
    space_id uuid,
    owner_id uuid,
    seller_id uuid NOT NULL,
    checksum character varying NOT NULL,
    key_id character varying NOT NULL,
    status enum_market_catalog_submissions_status DEFAULT 'rejected'::enum_market_catalog_submissions_status NOT NULL,
    rejection_reason character varying,
    item_count numeric DEFAULT 0 NOT NULL,
    submitted_at timestamp(3) with time zone NOT NULL,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "market_fees" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    site_id uuid NOT NULL,
    publication_id uuid,
    space_id uuid,
    owner_id uuid,
    seller_id uuid NOT NULL,
    order_id uuid NOT NULL,
    order_number character varying NOT NULL,
    gross_amount_minor character varying NOT NULL,
    fee_amount_minor character varying NOT NULL,
    currency character varying NOT NULL,
    basis enum_market_fees_basis DEFAULT 'hosted-free'::enum_market_fees_basis NOT NULL,
    status enum_market_fees_status DEFAULT 'accrued'::enum_market_fees_status NOT NULL,
    explanation character varying NOT NULL,
    reversed_at timestamp(3) with time zone,
    reversal_reason character varying,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "market_listings" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    site_id uuid NOT NULL,
    publication_id uuid,
    space_id uuid,
    owner_id uuid,
    seller_id uuid NOT NULL,
    source_product_id uuid,
    external_ref character varying,
    title character varying NOT NULL,
    price_amount_minor character varying NOT NULL,
    currency character varying NOT NULL,
    stocking_mode enum_market_listings_stocking_mode DEFAULT 'own-inventory'::enum_market_listings_stocking_mode NOT NULL,
    status enum_market_listings_status DEFAULT 'listed'::enum_market_listings_status NOT NULL,
    takedown_reason character varying,
    catalog_checksum character varying,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "market_sellers" (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    site_id uuid NOT NULL,
    publication_id uuid,
    space_id uuid,
    owner_id uuid,
    display_name character varying NOT NULL,
    status enum_market_sellers_status DEFAULT 'pending'::enum_market_sellers_status NOT NULL,
    hosting_mode enum_market_sellers_hosting_mode DEFAULT 'hosted'::enum_market_sellers_hosting_mode NOT NULL,
    city character varying,
    region character varying,
    country character varying,
    latitude numeric,
    longitude numeric,
    catalog_key_id character varying,
    catalog_public_key_pem character varying,
    enrolled_at timestamp(3) with time zone,
    suspension_reason character varying,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    created_at timestamp(3) with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "market_sellers_stocking_modes" (
    "order" integer NOT NULL,
    parent_id uuid NOT NULL,
    value enum_market_sellers_stocking_modes,
    id uuid DEFAULT gen_random_uuid() NOT NULL
);
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_pkey" PRIMARY KEY (id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_pkey" PRIMARY KEY (id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_pkey" PRIMARY KEY (id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers" ADD CONSTRAINT "market_sellers_pkey" PRIMARY KEY (id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers_stocking_modes" ADD CONSTRAINT "market_sellers_stocking_modes_pkey" PRIMARY KEY (id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_owner_id_members_id_fk" FOREIGN KEY (owner_id) REFERENCES public.members(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_publication_id_publications_id_fk" FOREIGN KEY (publication_id) REFERENCES public.publications(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_seller_id_market_sellers_id_fk" FOREIGN KEY (seller_id) REFERENCES public.market_sellers(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_site_id_sites_id_fk" FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_catalog_submissions" ADD CONSTRAINT "market_catalog_submissions_space_id_spaces_id_fk" FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_order_id_orders_id_fk" FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_owner_id_members_id_fk" FOREIGN KEY (owner_id) REFERENCES public.members(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_publication_id_publications_id_fk" FOREIGN KEY (publication_id) REFERENCES public.publications(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_seller_id_market_sellers_id_fk" FOREIGN KEY (seller_id) REFERENCES public.market_sellers(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_site_id_sites_id_fk" FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_fees" ADD CONSTRAINT "market_fees_space_id_spaces_id_fk" FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_owner_id_members_id_fk" FOREIGN KEY (owner_id) REFERENCES public.members(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_publication_id_publications_id_fk" FOREIGN KEY (publication_id) REFERENCES public.publications(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_seller_id_market_sellers_id_fk" FOREIGN KEY (seller_id) REFERENCES public.market_sellers(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_site_id_sites_id_fk" FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_source_product_id_products_id_fk" FOREIGN KEY (source_product_id) REFERENCES public.products(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_space_id_spaces_id_fk" FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers" ADD CONSTRAINT "market_sellers_owner_id_members_id_fk" FOREIGN KEY (owner_id) REFERENCES public.members(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers" ADD CONSTRAINT "market_sellers_publication_id_publications_id_fk" FOREIGN KEY (publication_id) REFERENCES public.publications(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers" ADD CONSTRAINT "market_sellers_site_id_sites_id_fk" FOREIGN KEY (site_id) REFERENCES public.sites(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers" ADD CONSTRAINT "market_sellers_space_id_spaces_id_fk" FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "market_sellers_stocking_modes" ADD CONSTRAINT "market_sellers_stocking_modes_parent_fk" FOREIGN KEY (parent_id) REFERENCES public.market_sellers(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_checksum_idx" ON "market_catalog_submissions" USING btree (checksum);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_created_at_idx" ON "market_catalog_submissions" USING btree (created_at);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_owner_idx" ON "market_catalog_submissions" USING btree (owner_id);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_publication_idx" ON "market_catalog_submissions" USING btree (publication_id);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_seller_idx" ON "market_catalog_submissions" USING btree (seller_id);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_site_idx" ON "market_catalog_submissions" USING btree (site_id);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_space_idx" ON "market_catalog_submissions" USING btree (space_id);
CREATE INDEX IF NOT EXISTS "market_catalog_submissions_updated_at_idx" ON "market_catalog_submissions" USING btree (updated_at);
CREATE INDEX IF NOT EXISTS "market_fees_created_at_idx" ON "market_fees" USING btree (created_at);
CREATE INDEX IF NOT EXISTS "market_fees_order_idx" ON "market_fees" USING btree (order_id);
CREATE INDEX IF NOT EXISTS "market_fees_owner_idx" ON "market_fees" USING btree (owner_id);
CREATE INDEX IF NOT EXISTS "market_fees_publication_idx" ON "market_fees" USING btree (publication_id);
CREATE INDEX IF NOT EXISTS "market_fees_seller_idx" ON "market_fees" USING btree (seller_id);
CREATE INDEX IF NOT EXISTS "market_fees_site_idx" ON "market_fees" USING btree (site_id);
CREATE INDEX IF NOT EXISTS "market_fees_space_idx" ON "market_fees" USING btree (space_id);
CREATE INDEX IF NOT EXISTS "market_fees_updated_at_idx" ON "market_fees" USING btree (updated_at);
CREATE INDEX IF NOT EXISTS "market_listings_catalog_checksum_idx" ON "market_listings" USING btree (catalog_checksum);
CREATE INDEX IF NOT EXISTS "market_listings_created_at_idx" ON "market_listings" USING btree (created_at);
CREATE INDEX IF NOT EXISTS "market_listings_external_ref_idx" ON "market_listings" USING btree (external_ref);
CREATE INDEX IF NOT EXISTS "market_listings_owner_idx" ON "market_listings" USING btree (owner_id);
CREATE INDEX IF NOT EXISTS "market_listings_publication_idx" ON "market_listings" USING btree (publication_id);
CREATE INDEX IF NOT EXISTS "market_listings_seller_idx" ON "market_listings" USING btree (seller_id);
CREATE INDEX IF NOT EXISTS "market_listings_site_idx" ON "market_listings" USING btree (site_id);
CREATE INDEX IF NOT EXISTS "market_listings_source_product_idx" ON "market_listings" USING btree (source_product_id);
CREATE INDEX IF NOT EXISTS "market_listings_space_idx" ON "market_listings" USING btree (space_id);
CREATE INDEX IF NOT EXISTS "market_listings_updated_at_idx" ON "market_listings" USING btree (updated_at);
CREATE INDEX IF NOT EXISTS "market_sellers_catalog_key_id_idx" ON "market_sellers" USING btree (catalog_key_id);
CREATE INDEX IF NOT EXISTS "market_sellers_created_at_idx" ON "market_sellers" USING btree (created_at);
CREATE INDEX IF NOT EXISTS "market_sellers_owner_idx" ON "market_sellers" USING btree (owner_id);
CREATE INDEX IF NOT EXISTS "market_sellers_publication_idx" ON "market_sellers" USING btree (publication_id);
CREATE INDEX IF NOT EXISTS "market_sellers_site_idx" ON "market_sellers" USING btree (site_id);
CREATE INDEX IF NOT EXISTS "market_sellers_space_idx" ON "market_sellers" USING btree (space_id);
CREATE INDEX IF NOT EXISTS "market_sellers_stocking_modes_order_idx" ON "market_sellers_stocking_modes" USING btree ("order");
CREATE INDEX IF NOT EXISTS "market_sellers_stocking_modes_parent_idx" ON "market_sellers_stocking_modes" USING btree (parent_id);
CREATE INDEX IF NOT EXISTS "market_sellers_updated_at_idx" ON "market_sellers" USING btree (updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS "market_fees_order_unique_idx" ON "market_fees" USING btree ("order_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
DROP TABLE IF EXISTS "market_sellers_stocking_modes" CASCADE;
DROP TABLE IF EXISTS "market_sellers" CASCADE;
DROP TABLE IF EXISTS "market_listings" CASCADE;
DROP TABLE IF EXISTS "market_fees" CASCADE;
DROP TABLE IF EXISTS "market_catalog_submissions" CASCADE;
DROP TYPE IF EXISTS "enum_market_catalog_submissions_status";
DROP TYPE IF EXISTS "enum_market_fees_basis";
DROP TYPE IF EXISTS "enum_market_fees_status";
DROP TYPE IF EXISTS "enum_market_listings_status";
DROP TYPE IF EXISTS "enum_market_listings_stocking_mode";
DROP TYPE IF EXISTS "enum_market_sellers_hosting_mode";
DROP TYPE IF EXISTS "enum_market_sellers_status";
DROP TYPE IF EXISTS "enum_market_sellers_stocking_modes";
  `)
}
