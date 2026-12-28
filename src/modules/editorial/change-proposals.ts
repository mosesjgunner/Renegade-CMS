/* eslint-disable @typescript-eslint/no-explicit-any */
import { createLocalReq, type Payload, type PayloadRequest } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { transactionPayload } from '../core/transaction-payload'

import { assertRichTextDocument, type RichTextDocument } from './contracts'
import {
  loadBundleByArticleId,
  lockEditorialDraft,
  saveEditorialDraftInTransaction,
} from './persistence'
import { diffParagraphs, paragraphTexts, type ParagraphDiffEntry } from './text-segments'
import type { EditorialActor } from './workflow'

/**
 * RC3-17 — the bounded git-like slice for area #20.
 *
 * The ledger is explicit that the full git-like core (content
 * branches, three-way merge workflow) does not exist, and this pass
 * does not pretend otherwise. What is built and proven here is the
 * bounded editorial slice:
 *
 * - A change proposal is a full proposed document pinned to the
 *   revision it was authored against, with a persisted
 *   paragraph-level diff a reviewer can read.
 * - Conflict detection is real: if the article's current revision no
 *   longer equals the proposal's base at decision time, the proposal
 *   lands 'conflicted' and is never applied.
 * - Application is fast-forward only, through the normal draft-save
 *   path: an accepted proposal becomes a new DRAFT revision. It
 *   never publishes, never bypasses review, and a second decision on
 *   the same proposal is refused.
 *
 * Not built (named, not implied): content branches, three-way merge,
 * per-line diffs, a merge UI.
 */

type Doc = Record<string, any>
type Pool = { query: (text: string, values?: unknown[]) => Promise<{ rows: Doc[] }> }

function poolOf(payload: Payload): Pool {
  return (payload as unknown as { db: { pool: Pool } }).db.pool
}

const idOf = (value: unknown): string =>
  typeof value === 'object' && value !== null
    ? String((value as Doc).id ?? '')
    : String(value ?? '')

export class ChangeProposalError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

export type ChangeSetStatus = 'proposed' | 'accepted' | 'rejected' | 'conflicted'

export type ChangeSet = {
  id: string
  siteId: string
  articleId: string
  baseRevisionId: string
  baseDocumentHash: string
  proposedDocument: RichTextDocument
  diff: ParagraphDiffEntry[]
  status: ChangeSetStatus
  createdBy: string
  decidedBy?: string
  decidedAt?: string
  appliedRevisionId?: string
  createdAt: string
  updatedAt: string
}

const CHANGE_SET_COLUMNS = `id, site_id, article_id, base_revision_id,
  base_document_hash, proposed_document, diff, status, created_by,
  decided_by, decided_at, applied_revision_id, created_at, updated_at`

function toChangeSet(row: Doc): ChangeSet {
  return {
    id: String(row.id),
    siteId: String(row.site_id),
    articleId: String(row.article_id),
    baseRevisionId: String(row.base_revision_id),
    baseDocumentHash: String(row.base_document_hash),
    proposedDocument: row.proposed_document as RichTextDocument,
    diff: (row.diff || []) as ParagraphDiffEntry[],
    status: row.status as ChangeSetStatus,
    createdBy: String(row.created_by),
    decidedBy: row.decided_by ? String(row.decided_by) : undefined,
    decidedAt: row.decided_at ? new Date(row.decided_at as string).toISOString() : undefined,
    appliedRevisionId: row.applied_revision_id ? String(row.applied_revision_id) : undefined,
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: new Date(row.updated_at as string).toISOString(),
  }
}

const ROLE_ORDER = { author: 1, editor: 2, publisher: 3 } as const

function requireRole(actor: EditorialActor, minimum: keyof typeof ROLE_ORDER): void {
  if (!ROLE_ORDER[actor.role] || ROLE_ORDER[actor.role] < ROLE_ORDER[minimum])
    throw new ChangeProposalError('CHANGE_SET_FORBIDDEN', `${minimum} permission is required.`, 403)
}

export async function createChangeProposal(
  payload: Payload,
  input: {
    articleId: string
    actor: EditorialActor
    proposedDocument: RichTextDocument
  },
): Promise<ChangeSet> {
  requireRole(input.actor, 'author')
  assertRichTextDocument(input.proposedDocument)
  const bundle = await loadBundleByArticleId(payload, input.articleId)
  const baseDocument = bundle.article.document as RichTextDocument
  const diff = diffParagraphs(paragraphTexts(baseDocument), paragraphTexts(input.proposedDocument))
  const inserted = await poolOf(payload).query(
    `INSERT INTO editorial_change_sets
       (site_id, article_id, base_revision_id, base_document_hash,
        proposed_document, diff, status, created_by)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,'proposed',$7)
     RETURNING ${CHANGE_SET_COLUMNS}`,
    [
      idOf(bundle.content.site),
      input.articleId,
      idOf(bundle.article.currentRevision),
      String(bundle.article.documentHash),
      JSON.stringify(input.proposedDocument),
      JSON.stringify(diff),
      input.actor.id,
    ],
  )
  return toChangeSet(inserted.rows[0])
}

export async function getChangeProposal(
  payload: Payload,
  proposalId: string,
): Promise<ChangeSet | null> {
  const result = await poolOf(payload).query(
    `SELECT ${CHANGE_SET_COLUMNS} FROM editorial_change_sets WHERE id = $1`,
    [proposalId],
  )
  return result.rows[0] ? toChangeSet(result.rows[0]) : null
}

export async function listChangeProposals(
  payload: Payload,
  articleId: string,
): Promise<ChangeSet[]> {
  const result = await poolOf(payload).query(
    `SELECT ${CHANGE_SET_COLUMNS} FROM editorial_change_sets
     WHERE article_id = $1 ORDER BY created_at ASC`,
    [articleId],
  )
  return result.rows.map(toChangeSet)
}

/**
 * Decide a proposal. Rejection records the decision and writes
 * nothing. Acceptance is fast-forward only: a moved base marks the
 * proposal 'conflicted' instead of applying; a clean base applies
 * the proposed document as a new draft revision through the normal
 * save path (publication state is untouched).
 */
type DecisionInput = {
  proposalId: string
  decision: 'accepted' | 'rejected'
  actor: EditorialActor
  actorUserId?: string | null
  now?: string
}

const validateDecision = (input: DecisionInput) => {
  requireRole(input.actor, 'editor')
  if (input.decision !== 'accepted' && input.decision !== 'rejected')
    throw new ChangeProposalError(
      'CHANGE_SET_INVALID_DECISION',
      'Choose accept or reject explicitly.',
      400,
    )
}

/** Atomic proposal decision for both the canonical web route and scoped
 * native callers. No pool writes are performed outside the caller's
 * transaction. The lock order matches ordinary canonical draft saves. */
export async function decideChangeProposalInTransaction(
  payload: Payload,
  req: PayloadRequest,
  input: DecisionInput,
): Promise<ChangeSet> {
  validateDecision(input)
  if (!req.transactionID) throw new Error('Proposal decision requires transactional storage.')
  const db = payload.db.sessions?.[String(req.transactionID)]?.db as {
    execute: (query: unknown) => Promise<{ rows: Doc[] }>
  }
  const initial = (
    await db.execute(
      sql`SELECT article_id FROM editorial_change_sets WHERE id=${input.proposalId}::uuid`,
    )
  ).rows[0]
  if (!initial)
    throw new ChangeProposalError('CHANGE_SET_NOT_FOUND', 'Change proposal was not found.', 404)
  const locked = await lockEditorialDraft(payload, req, String(initial.article_id))
  const currentRow = (
    await db.execute(sql`
    SELECT ${sql.raw(CHANGE_SET_COLUMNS)} FROM editorial_change_sets
    WHERE id=${input.proposalId}::uuid AND article_id=${String(initial.article_id)}::uuid FOR UPDATE
  `)
  ).rows[0]
  if (!currentRow)
    throw new ChangeProposalError('CHANGE_SET_NOT_FOUND', 'Change proposal was not found.', 404)
  const current = toChangeSet(currentRow)
  if (current.status !== 'proposed')
    throw new ChangeProposalError(
      'CHANGE_SET_ALREADY_DECIDED',
      `Change proposal is already ${current.status}.`,
    )
  const scoped = transactionPayload(payload, req)
  const bundle = await loadBundleByArticleId(scoped, locked.articleId)
  if (idOf(bundle.content.site) !== current.siteId)
    throw new ChangeProposalError('CHANGE_SET_NOT_FOUND', 'Change proposal was not found.', 404)
  let status: ChangeSetStatus = 'rejected'
  let appliedRevisionId: string | null = null
  if (input.decision === 'accepted') {
    if (
      idOf(bundle.article.currentRevision) !== current.baseRevisionId ||
      String(bundle.article.documentHash) !== current.baseDocumentHash
    )
      status = 'conflicted'
    else {
      // Recheck immutable proposal's own canonical hash as well as its base.
      assertRichTextDocument(current.proposedDocument)
      const saved = await saveEditorialDraftInTransaction(payload, req, {
        articleId: locked.articleId,
        actor: input.actor,
        actorUserId: input.actorUserId ?? null,
        document: current.proposedDocument,
        baseRevisionId: current.baseRevisionId,
        mutationId: `change-set:${current.id}`,
        now: input.now,
      })
      appliedRevisionId = idOf(saved.article.currentRevision)
      status = 'accepted'
    }
  }
  const result = await db.execute(sql`
    UPDATE editorial_change_sets SET status=${status},decided_by=${input.actor.id},
      decided_at=now(),applied_revision_id=${appliedRevisionId},updated_at=now()
    WHERE id=${input.proposalId}::uuid AND status='proposed' RETURNING ${sql.raw(CHANGE_SET_COLUMNS)}
  `)
  if (result.rows.length !== 1)
    throw new ChangeProposalError(
      'CHANGE_SET_ALREADY_DECIDED',
      'Change proposal was already decided.',
    )
  return toChangeSet(result.rows[0])
}

export async function decideChangeProposal(
  payload: Payload,
  input: DecisionInput,
): Promise<ChangeSet> {
  validateDecision(input)
  const transactionID = await payload.db.beginTransaction()
  if (!transactionID) throw new Error('Proposal decision requires transactional storage.')
  const req = await createLocalReq({ context: { editorialWorkflowAction: true } }, payload)
  req.transactionID = transactionID
  try {
    const result = await decideChangeProposalInTransaction(payload, req, input)
    await payload.db.commitTransaction(transactionID)
    return result
  } catch (error) {
    await payload.db.rollbackTransaction(transactionID)
    throw error
  }
}
