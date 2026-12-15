/**
 * CSI-04: the CSI-01 source-type key for group posts (published
 * room recaps). Kept in a leaf module, mirroring the announcement
 * source key: the group-post adapter (this domain), the producer
 * and the withdrawal module all key off this constant, and none of
 * them may import each other (import-cycle ratchet).
 */
export const GROUP_POST_SOURCE_TYPE = 'group-post'
