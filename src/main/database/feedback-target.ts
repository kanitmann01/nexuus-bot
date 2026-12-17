/**
 * The display target shared by Activity and model-facing feedback reads.
 * Older item_id values can be free text, draft JSON or a thread ID containing
 * a subject. Mask them inside SQLite, before search, export or a prompt.
 * Proposal IDs are app-generated. Ordinary notes, cards and opaque thread
 * digests keep their existing identity. Never rewrite the local audit rows:
 * exact decision checks still need their original keys.
 */
export const DECISION_TARGET = `CASE
    WHEN action IN ('commitment.add', 'mail.send', 'mail.reply') THEN proposal_id
    WHEN action IN ('inbox.mark_read', 'mail.file') AND item_id LIKE 'mail-thread:%'
      THEN 'mail-thread:legacy-' || substr(proposal_id, 1, 8)
    ELSE item_id
  END`
