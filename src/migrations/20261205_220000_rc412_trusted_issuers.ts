import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "renegade_id_trusted_issuers" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "issuer" varchar NOT NULL,
      "audience" varchar NOT NULL,
      "allowed_scopes" jsonb NOT NULL,
      "status" varchar NOT NULL DEFAULT 'active',
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      "created_at" timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "renegade_id_trusted_issuers_issuer_idx" ON "renegade_id_trusted_issuers" ("issuer");
    CREATE INDEX IF NOT EXISTS "renegade_id_trusted_issuers_updated_at_idx" ON "renegade_id_trusted_issuers" ("updated_at");
    CREATE INDEX IF NOT EXISTS "renegade_id_trusted_issuers_created_at_idx" ON "renegade_id_trusted_issuers" ("created_at");

    ALTER TABLE "payload_locked_documents_rels"
      ADD COLUMN IF NOT EXISTS "renegade_id_trusted_issuers_id" uuid;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels"
        ADD CONSTRAINT "payload_locked_documents_rels_renegade_id_trusted_issuers_fk"
        FOREIGN KEY ("renegade_id_trusted_issuers_id") REFERENCES "public"."renegade_id_trusted_issuers"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null;
    END $$;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_renegade_id_trusted_issuers_id_idx" ON "payload_locked_documents_rels" USING btree ("renegade_id_trusted_issuers_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels"
      DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_renegade_id_trusted_issuers_fk";
    DROP INDEX IF EXISTS "payload_locked_documents_rels_renegade_id_trusted_issuers_id_idx";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "renegade_id_trusted_issuers_id";
    DROP TABLE IF EXISTS "renegade_id_trusted_issuers";
  `)
}
