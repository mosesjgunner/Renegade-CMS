/**
 * CSI-02: the CSI-01 source-type key for community announcements.
 * Kept in a leaf module: the announcement adapter (social domain),
 * the publisher/producer, and the withdrawal module all key off this
 * constant, and none of them may import each other (import-cycle
 * ratchet).
 */
export const ANNOUNCEMENT_SOURCE_TYPE = 'community-announcement'
