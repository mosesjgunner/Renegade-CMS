import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Repair — scope `discussion_posts.permalink` uniqueness to the discussion.
 *
 * Chain position: chained directly after
 * `20261225_140000_csi05h_invitations`, the tail of GitHub main
 * (5e11728088ce0b1aae494e9e5663db68b85f3d2e) at creation time.
 * This is migration 231 of 231 (230 on main + this one).
 *
 * Diagnosis: `discussion-posts.permalink` carried a field-level
 * `unique: true`, which Payload turned into the global unique index
 * `discussion_posts_permalink_idx` (created by
 * `20260813_054441_canonical_information_architecture`). A permalink
 * is built as `${discussion.canonicalPath}#post-1` (migration
 * writers) or `#comment-N` / `#post-N` (community service), and
 * `discussions.canonicalPath` is only unique per site — so two
 * discussions on different sites (or two imported forums with the
 * same forum/topic titles, as in the CSI-05C Discourse and CSI-05E
 * bbPress fixtures) legitimately produce the same permalink string
 * for DIFFERENT discussions, and the second insert failed with
 * "The following field is invalid: permalink". That collision made
 * GitHub main red: whichever of CSI-05C / CSI-05E ran second on a
 * shared database failed M02/M03, M08 and M04.
 *
 * Schema change (index only — no columns added, removed or altered,
 * so the verify-upgrade-migration baseline sentinel rule for added
 * columns on baseline collections does not apply):
 * 1. Drop the global unique index on `permalink`.
 * 2. Create a composite unique index on (`discussion_id`,
 *    `permalink`), mirroring the DiscussionPosts collection's new
 *    `indexes: [{ fields: ['discussion', 'permalink'], unique: true }]`
 *    and the discussions collection's (site, canonicalPath) pattern.
 *
 * `down` restores exactly the global unique index `up` dropped.
 * Note: `down` can fail on a database that already contains the
 * cross-discussion duplicate permalinks this repair legitimises —
 * that is the correct, honest behaviour for a uniqueness restore.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "discussion_posts_permalink_idx";
    CREATE UNIQUE INDEX IF NOT EXISTS "discussion_posts_discussion_permalink_idx"
      ON "discussion_posts" USING btree ("discussion_id", "permalink");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "discussion_posts_discussion_permalink_idx";
    CREATE UNIQUE INDEX IF NOT EXISTS "discussion_posts_permalink_idx"
      ON "discussion_posts" USING btree ("permalink");
  `)
}
