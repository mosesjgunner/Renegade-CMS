import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * RC4-05: community overhaul storage.
 *
 * Raw-SQL tables in the comm-00 pattern (the community runtime has
 * always lived in hand-managed tables beside the Payload
 * collections): XP events + badges, polls, bookmarks, a full-text
 * vector over discussion post bodies, and canonicalization of the
 * community_reactions vocabulary from free-form emoji keys to the
 * per-site named reaction codes.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    -- 1. XP events: one row per award, idempotency-keyed so a retried
    -- write path can never double-award. Totals and leaderboards are
    -- read models over this table; there is no second source of truth.
    CREATE TABLE IF NOT EXISTS "community_xp_events" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "site_id" uuid NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
      "member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "points" integer NOT NULL,
      "reason" varchar(64) NOT NULL,
      "source_type" varchar(64),
      "source_id" varchar(255),
      "idempotency_key" varchar(255) NOT NULL,
      "created_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_community_xp_events_idempotency"
      ON "community_xp_events" ("idempotency_key");
    CREATE INDEX IF NOT EXISTS "idx_community_xp_events_member"
      ON "community_xp_events" ("site_id", "member_id", "created_at");
    CREATE INDEX IF NOT EXISTS "idx_community_xp_events_window"
      ON "community_xp_events" ("site_id", "created_at");

    -- 2. Badges: derived awards, stored when earned so the award is a
    -- fact (with a date), not a recomputation that can drift.
    CREATE TABLE IF NOT EXISTS "community_badges" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "site_id" uuid NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
      "member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "badge_key" varchar(64) NOT NULL,
      "awarded_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_community_badges_unique"
      ON "community_badges" ("site_id", "member_id", "badge_key");

    -- 3. Polls: one poll per discussion post.
    CREATE TABLE IF NOT EXISTS "community_polls" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "site_id" uuid NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
      "discussion_id" uuid NOT NULL REFERENCES "discussions"("id") ON DELETE CASCADE,
      "post_id" uuid NOT NULL REFERENCES "discussion_posts"("id") ON DELETE CASCADE,
      "question" varchar(300) NOT NULL,
      "created_by_member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "closes_at" timestamp with time zone,
      "closed_at" timestamp with time zone,
      "created_at" timestamp with time zone DEFAULT now(),
      "updated_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_community_polls_post"
      ON "community_polls" ("post_id");
    CREATE INDEX IF NOT EXISTS "idx_community_polls_discussion"
      ON "community_polls" ("discussion_id");

    CREATE TABLE IF NOT EXISTS "community_poll_options" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "poll_id" uuid NOT NULL REFERENCES "community_polls"("id") ON DELETE CASCADE,
      "label" varchar(120) NOT NULL,
      "position" integer NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS "idx_community_poll_options_poll"
      ON "community_poll_options" ("poll_id", "position");

    CREATE TABLE IF NOT EXISTS "community_poll_votes" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "poll_id" uuid NOT NULL REFERENCES "community_polls"("id") ON DELETE CASCADE,
      "option_id" uuid NOT NULL REFERENCES "community_poll_options"("id") ON DELETE CASCADE,
      "member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "created_at" timestamp with time zone DEFAULT now(),
      "updated_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_community_poll_votes_unique"
      ON "community_poll_votes" ("poll_id", "member_id");
    CREATE INDEX IF NOT EXISTS "idx_community_poll_votes_option"
      ON "community_poll_votes" ("option_id");

    -- 4. Bookmarks: a member's private saved list.
    CREATE TABLE IF NOT EXISTS "community_bookmarks" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "site_id" uuid NOT NULL REFERENCES "sites"("id") ON DELETE CASCADE,
      "member_id" uuid NOT NULL REFERENCES "members"("id") ON DELETE CASCADE,
      "target_type" varchar(32) NOT NULL,
      "target_id" varchar(255) NOT NULL,
      "created_at" timestamp with time zone DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "idx_community_bookmarks_unique"
      ON "community_bookmarks" ("site_id", "member_id", "target_type", "target_id");
    CREATE INDEX IF NOT EXISTS "idx_community_bookmarks_member"
      ON "community_bookmarks" ("site_id", "member_id", "created_at");

    -- 5. Full-text search over post bodies (disc-04 pattern: a STORED
    -- generated tsvector, 'simple' config so no dictionary surprises).
    ALTER TABLE "discussion_posts"
      ADD COLUMN IF NOT EXISTS "search_vector" tsvector
      GENERATED ALWAYS AS (to_tsvector('simple', coalesce("body", ''))) STORED;
    CREATE INDEX IF NOT EXISTS "idx_discussion_posts_search_vector"
      ON "discussion_posts" USING GIN ("search_vector");

    -- 6. Reaction vocabulary canonicalization: the community surface
    -- stored raw emoji keys while the folded comment path validated
    -- per-site named codes. Collapse duplicates that canonicalization
    -- would create, then rewrite the emoji keys to codes.
    DELETE FROM "community_reactions" r
    USING (
      SELECT "id", ROW_NUMBER() OVER (
        PARTITION BY "site_id", "member_id", "target_type", "target_id",
          CASE "emoji"
            WHEN '👍' THEN 'thumbs_up'
            WHEN '❤️' THEN 'heart'
            WHEN '♥️' THEN 'heart'
            WHEN '🔥' THEN 'fire'
            WHEN '👏' THEN 'applause'
            WHEN '💡' THEN 'insightful'
            WHEN '😂' THEN 'laugh'
            WHEN '🎉' THEN 'celebrate'
            WHEN '😮' THEN 'wow'
            ELSE "emoji"
          END
        ORDER BY "created_at" ASC
      ) AS rn
      FROM "community_reactions"
    ) d
    WHERE r."id" = d."id" AND d.rn > 1;
    UPDATE "community_reactions" SET "emoji" = CASE "emoji"
      WHEN '👍' THEN 'thumbs_up'
      WHEN '❤️' THEN 'heart'
      WHEN '♥️' THEN 'heart'
      WHEN '🔥' THEN 'fire'
      WHEN '👏' THEN 'applause'
      WHEN '💡' THEN 'insightful'
      WHEN '😂' THEN 'laugh'
      WHEN '🎉' THEN 'celebrate'
      WHEN '😮' THEN 'wow'
      ELSE "emoji"
    END
    WHERE "emoji" IN ('👍', '❤️', '♥️', '🔥', '👏', '💡', '😂', '🎉', '😮');
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "idx_discussion_posts_search_vector";
    ALTER TABLE "discussion_posts" DROP COLUMN IF EXISTS "search_vector";
    DROP TABLE IF EXISTS "community_bookmarks";
    DROP TABLE IF EXISTS "community_poll_votes";
    DROP TABLE IF EXISTS "community_poll_options";
    DROP TABLE IF EXISTS "community_polls";
    DROP TABLE IF EXISTS "community_badges";
    DROP TABLE IF EXISTS "community_xp_events";
  `)
}
