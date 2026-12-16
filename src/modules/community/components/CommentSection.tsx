'use client'

import Link from 'next/link'
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'

import type { CommentNode } from '@/modules/community/thread-lifecycle'
import { discussionRows } from '../discussion-tree'
import { CommunityActionReview } from './CommunityActionReview'
import { ReactionPicker } from './ReactionPicker'

function csrfHeader(): Record<string, string> {
  const token = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('renegade-member-csrf='))
    ?.split('=')[1]
  return token ? { 'x-member-csrf': decodeURIComponent(token) } : {}
}

interface CommentItem {
  id: string
  body: string
  createdAt: string
  parent?: string | null
  paginationAnchor?: string
  authorMember?: string | null
  authorProfile?: {
    displayName: string
    handle: string
    avatarUrl?: string | null
  }
  moderationState?: string
  tombstoneLabel?: string | null
  isTombstone?: boolean
  reactions?: Record<string, number>
  viewerReactions?: string[]
}

interface CommentSectionProps {
  attachedToId: string
  attachedToCollection?: 'content' | 'media-assets' | 'albums'
  canonicalPath: string
  title?: string
  siteId?: string
  commentsPolicy?: 'open' | 'members' | 'closed'
  initialComments?: Array<CommentItem | CommentNode | Record<string, unknown>>
}

export function CommentSection({
  attachedToId,
  attachedToCollection = 'content',
  canonicalPath,
  title = 'Discussion',
  siteId = 'default',
  commentsPolicy = 'open',
  initialComments,
}: CommentSectionProps) {
  const formattedInitial: CommentItem[] = (initialComments ?? []).map((c: any) => ({
    id: String(c.id),
    body: String(c.bodyHtml ?? c.bodyRaw ?? c.body ?? ''),
    createdAt: String(c.createdAt ?? c.created_at ?? new Date().toISOString()),
    parent: c.parentId ?? c.parent_id ?? c.parent ?? null,
    paginationAnchor: c.paginationAnchor,
    authorMember: c.authorId ?? c.author_id ?? c.authorMember,
    reactions: c.reactions ?? {},
    authorProfile: c.authorProfile,
    isTombstone: c.isTombstone,
  }))
  const [comments, setComments] = useState<CommentItem[]>(formattedInitial)
  // PERF-09 (from PERF-08 B-F11): same memoization as ForumThreadView —
  // the O(n) discussion tree build was re-run in the render body on
  // every keystroke in the comment box.
  const [focusedReply, setFocusedReply] = useState<CommentItem | null>(null)
  const [replyUnavailable, setReplyUnavailable] = useState(false)
  const rows = useMemo(() => {
    const extra = focusedReply && !comments.some((item) => item.id === focusedReply.id)
    return discussionRows(extra ? [...comments, focusedReply] : comments)
  }, [comments, focusedReply])
  const [loading, setLoading] = useState(initialComments === undefined)
  const [commentText, setCommentText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [currentMemberId, setCurrentMemberId] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [replyingToId, setReplyingToId] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [reportTarget, setReportTarget] = useState<string | null>(null)
  const [reportReason, setReportReason] = useState('')
  const memberAction = useRef(false)
  const [actionLoading, setActionLoading] = useState(false)
  const [page, setPage] = useState(1)
  const [hasNextPage, setHasNextPage] = useState(false)

  // Fetch current logged-in member
  useEffect(() => {
    let isMounted = true
    async function checkAuth() {
      try {
        const res = await fetch('/api/member-auth/me')
        if (res.ok) {
          const data = await res.json()
          if (isMounted && data.memberId) {
            setCurrentMemberId(data.memberId)
          }
        }
      } catch {
        // anonymous viewer
      } finally {
        if (isMounted) setAuthChecked(true)
      }
    }
    checkAuth()
    return () => {
      isMounted = false
    }
  }, [])

  const fetchComments = useCallback(
    async (nextPage = 1) => {
      try {
        setLoading(true)
        const res = await fetch(
          `/api/community/comments?attachedToId=${encodeURIComponent(attachedToId)}&attachedToCollection=${attachedToCollection}&siteId=${encodeURIComponent(siteId)}&page=${nextPage}`,
        )
        if (res.ok) {
          const data = await res.json()
          setComments((previous) =>
            nextPage === 1
              ? (data.comments ?? [])
              : [...previous, ...(data.comments ?? [])].filter(
                  (item, index, all) => all.findIndex((entry) => entry.id === item.id) === index,
                ),
          )
          setPage(nextPage)
          setHasNextPage(Boolean(data.hasNextPage))
        } else {
          setError('Discussion could not be loaded. Please retry.')
        }
      } catch {
        setError('Discussion could not be loaded. Please retry.')
      } finally {
        setLoading(false)
      }
    },
    [attachedToId, siteId, attachedToCollection],
  )

  useEffect(() => {
    fetchComments()
  }, [fetchComments])

  useEffect(() => {
    let request: AbortController | undefined
    async function openReply() {
      request?.abort()
      const controller = new AbortController()
      request = controller
      setFocusedReply(null)
      setReplyUnavailable(false)
      const anchor = window.location.hash.slice(1)
      if (!/^comment-[1-9][0-9]{0,14}$/.test(anchor)) return
      const query = new URLSearchParams({ attachedToId, attachedToCollection, siteId, anchor })
      try {
        const response = await fetch(`/api/community/comments?${query}`, {
          signal: controller.signal,
        })
        const result = response.ok ? await response.json() : null
        if (controller.signal.aborted) return
        const reply = result?.comments?.find(
          (item: CommentItem) => item.paginationAnchor === anchor,
        )
        setFocusedReply(reply ?? null)
        setReplyUnavailable(!reply)
      } catch {
        if (!controller.signal.aborted) setReplyUnavailable(true)
      }
    }
    void openReply()
    window.addEventListener('hashchange', openReply)
    return () => {
      request?.abort()
      window.removeEventListener('hashchange', openReply)
    }
  }, [attachedToId, attachedToCollection, siteId])

  const focusedAnchor = focusedReply?.paginationAnchor
  useEffect(() => {
    if (loading || !focusedAnchor) return
    const target = document.getElementById(focusedAnchor)
    target?.closest('article')?.focus({ preventScroll: true })
    target?.scrollIntoView()
  }, [focusedAnchor, loading])

  const handleSubmit = async (e: React.FormEvent, parentPostId?: string) => {
    e.preventDefault()
    const text = parentPostId ? replyText.trim() : commentText.trim()
    if (!text) return

    try {
      setSubmitting(true)
      setError(null)
      setSuccess(null)

      const res = await fetch('/api/community/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({
          siteId,
          attachedToId,
          attachedToCollection,
          canonicalPath,
          title,
          body: text,
          parentPostId,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Failed to post comment')
      } else {
        if (parentPostId) {
          setReplyText('')
          setReplyingToId(null)
        } else {
          setCommentText('')
        }
        setSuccess('Comment posted successfully')
        fetchComments()
      }
    } catch {
      setError('An unexpected error occurred while posting')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveEdit = async (commentId: string) => {
    if (!editingText.trim()) return

    try {
      setActionLoading(true)
      setError(null)

      const res = await fetch('/api/community/comments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({
          siteId,
          commentId,
          body: editingText.trim(),
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Failed to update comment')
      } else {
        setEditingCommentId(null)
        setEditingText('')
        if (typeof data.comment?.body === 'string') {
          setFocusedReply((item) =>
            item?.id === commentId ? { ...item, body: data.comment.body } : item,
          )
        }
        fetchComments()
      }
    } catch {
      setError('Failed to update comment')
    } finally {
      setActionLoading(false)
    }
  }

  const handleDeleteComment = async (commentId: string) => {
    if (memberAction.current) return
    memberAction.current = true
    setDeleteTarget(null)

    try {
      setActionLoading(true)
      setError(null)

      const res = await fetch('/api/community/comments', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({
          siteId,
          commentId,
        }),
      })

      const data = await res.json()
      if (!res.ok) {
        setError(data.error || 'Failed to delete comment')
      } else {
        setFocusedReply((item) => (item?.id === commentId ? null : item))
        setSuccess('Comment deleted. A placeholder remains so replies keep their context.')
        fetchComments()
      }
    } catch {
      setError('Could not confirm deletion. Refresh the discussion before trying again.')
    } finally {
      memberAction.current = false
      setActionLoading(false)
    }
  }

  const handleReport = async (postId: string) => {
    const reason = reportReason.trim()
    if (!reason || memberAction.current) return
    memberAction.current = true
    setReportTarget(null)
    setActionLoading(true)
    setError(null)
    setSuccess(null)

    try {
      const res = await fetch('/api/community/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeader() },
        body: JSON.stringify({
          siteId,
          targetType: 'post',
          targetId: postId,
          reason,
        }),
      })
      if (res.ok) {
        setSuccess('Report submitted for moderation.')
        setReportReason('')
      } else {
        const d = await res.json()
        setError(d.error || 'Report was not submitted.')
      }
    } catch {
      setError('Could not confirm the report was submitted.')
    } finally {
      memberAction.current = false
      setActionLoading(false)
    }
  }

  return (
    <section
      aria-label="Community Discussion"
      className="border-t border-stone-200 dark:border-stone-800 pt-8 mt-12 space-y-6"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold tracking-tight text-stone-900 dark:text-stone-100">
          Community Discussion ({comments.length})
        </h2>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-md bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm border border-red-200 dark:border-red-900"
        >
          {error}
        </div>
      )}

      {success && (
        <div
          role="status"
          className="p-4 rounded-md bg-green-50 dark:bg-green-950/40 text-green-700 dark:text-green-300 text-sm border border-green-200 dark:border-green-900"
        >
          {success}
        </div>
      )}

      {deleteTarget && (
        <CommunityActionReview
          title="Delete this comment?"
          confirmLabel="Delete comment"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDeleteComment(deleteTarget)}
        >
          <p>
            Your comment will be replaced by a deletion notice. Replies stay in the discussion. You
            cannot undo this here.
          </p>
        </CommunityActionReview>
      )}
      {reportTarget && (
        <CommunityActionReview
          title="Report this comment"
          confirmLabel="Send report"
          canConfirm={Boolean(reportReason.trim())}
          onCancel={() => setReportTarget(null)}
          onConfirm={() => void handleReport(reportTarget)}
        >
          <p>
            This goes to moderators. It is not a public reply. Do not add personal information or
            paste private messages.
          </p>
          <label className="block">
            Reason for reporting
            <textarea
              className="form-input block w-full"
              maxLength={500}
              rows={3}
              value={reportReason}
              onChange={(event) => setReportReason(event.target.value)}
            />
          </label>
        </CommunityActionReview>
      )}

      {commentsPolicy === 'closed' ? (
        <p className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-600 dark:border-stone-800 dark:bg-stone-900/50 dark:text-stone-400">
          Comments are closed for this post.
        </p>
      ) : authChecked && !currentMemberId ? (
        <p className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-700 dark:border-stone-800 dark:bg-stone-900/50 dark:text-stone-300">
          <Link
            href="/member-auth"
            className="font-semibold text-red-700 hover:underline dark:text-red-400"
          >
            Sign in
          </Link>{' '}
          to join the discussion.
        </p>
      ) : authChecked ? (
        <form onSubmit={(e) => handleSubmit(e)} className="space-y-3">
          <label htmlFor="comment-input" className="sr-only">
            Add to the discussion
          </label>
          <textarea
            id="comment-input"
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            placeholder="Share your perspective or ask a question..."
            rows={3}
            className="w-full px-4 py-3 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 placeholder-stone-400 focus:outline-none focus:ring-2 focus:ring-red-500 text-sm"
            disabled={submitting}
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || !commentText.trim()}
              className="px-5 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium text-sm rounded-lg transition-colors shadow-sm"
            >
              {submitting ? 'Posting...' : 'Post Comment'}
            </button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-stone-600 dark:text-stone-400">Checking sign-in status...</p>
      )}

      {replyUnavailable && <p role="status">This reply is no longer available.</p>}

      {/* Comments listing */}
      {loading ? (
        <div className="text-center py-8 text-stone-600 dark:text-stone-400 text-sm">
          Loading discussion...
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-8 text-stone-600 dark:text-stone-400 text-sm italic">
          No comments yet. Be the first to start the conversation!
        </div>
      ) : (
        <div className="space-y-4 divide-y divide-stone-100 dark:divide-stone-800">
          {rows.map(({ post: comment, depth }) => {
            const isAuthor = Boolean(
              currentMemberId &&
                comment.authorMember &&
                (comment.authorMember === currentMemberId ||
                  (typeof comment.authorMember === 'object' &&
                    (comment.authorMember as { id?: string }).id === currentMemberId)),
            )
            const isEditing = editingCommentId === comment.id

            return (
              <article
                key={comment.id}
                id={`comment-${comment.id}`}
                tabIndex={-1}
                data-depth={depth}
                style={{ marginLeft: `${Math.min(depth, 4) * 16}px` }}
                className={`pt-4 first:pt-0 space-y-2 ${depth ? 'pl-4 border-l-2 border-stone-200 dark:border-stone-800' : ''}`}
              >
                {comment.paginationAnchor ? (
                  <span id={comment.paginationAnchor} className="block scroll-mt-24" />
                ) : null}
                {comment.isTombstone ? (
                  <div className="py-2 text-sm italic text-stone-400 dark:text-stone-500 bg-stone-50/50 dark:bg-stone-900/30 px-3 rounded">
                    {comment.body}
                  </div>
                ) : (
                  <>
                    <header className="flex items-center justify-between text-xs text-stone-500">
                      <div className="flex items-center gap-2">
                        {comment.authorProfile?.avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={comment.authorProfile.avatarUrl}
                            alt=""
                            className="w-5 h-5 rounded-full object-cover"
                          />
                        ) : null}
                        <span className="font-semibold text-stone-800 dark:text-stone-200">
                          {comment.authorProfile?.displayName || 'Community Member'}
                        </span>
                        {comment.authorProfile?.handle && (
                          <span className="text-stone-400">@{comment.authorProfile.handle}</span>
                        )}
                        <span>·</span>
                        <time dateTime={comment.createdAt}>
                          {new Date(comment.createdAt).toLocaleDateString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                        </time>
                      </div>

                      <div className="flex items-center gap-3">
                        {isAuthor && !isEditing && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCommentId(comment.id)
                                setEditingText(comment.body)
                              }}
                              disabled={actionLoading}
                              className="hover:text-stone-900 dark:hover:text-stone-100 transition-colors"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(comment.id)}
                              disabled={actionLoading}
                              className="hover:text-red-600 transition-colors"
                            >
                              Delete
                            </button>
                          </>
                        )}
                        {currentMemberId && commentsPolicy !== 'closed' ? (
                          <button
                            type="button"
                            disabled={actionLoading}
                            onClick={() => {
                              setReportReason('')
                              setReportTarget(comment.id)
                            }}
                            className="hover:text-red-500 transition-colors"
                            title="Report comment"
                          >
                            Report
                          </button>
                        ) : null}
                      </div>
                    </header>

                    {isEditing ? (
                      <div className="space-y-2 pt-1">
                        <textarea
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          rows={3}
                          className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                        />
                        <div className="flex items-center gap-2 justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCommentId(null)
                              setEditingText('')
                            }}
                            className="px-3 py-1 text-xs text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(comment.id)}
                            disabled={actionLoading || !editingText.trim()}
                            className="px-3 py-1 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700 disabled:opacity-50"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="text-sm text-stone-800 dark:text-stone-200 whitespace-pre-line leading-relaxed">
                        {comment.body}
                      </div>
                    )}

                    <footer className="flex items-center gap-3 pt-1">
                      {currentMemberId && commentsPolicy !== 'closed' ? (
                        <ReactionPicker siteId={siteId} targetType="post" targetId={comment.id} />
                      ) : null}

                      {currentMemberId && commentsPolicy !== 'closed' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setReplyingToId(replyingToId === comment.id ? null : comment.id)
                            setReplyText('')
                          }}
                          className="text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 font-medium"
                        >
                          Reply
                        </button>
                      ) : null}
                    </footer>

                    {replyingToId === comment.id ? (
                      <form
                        onSubmit={(e) => handleSubmit(e, comment.id)}
                        className="mt-3 pl-3 border-l-2 border-red-400 space-y-2"
                      >
                        <textarea
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder="Write a reply..."
                          rows={2}
                          className="w-full px-3 py-2 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingToId(null)
                              setReplyText('')
                            }}
                            className="px-3 py-1 text-xs text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={submitting || !replyText.trim()}
                            className="px-3 py-1 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700 disabled:opacity-50"
                          >
                            Post Reply
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </>
                )}
              </article>
            )
          })}
        </div>
      )}
      {hasNextPage ? (
        <button type="button" disabled={loading} onClick={() => void fetchComments(page + 1)}>
          Load more comments
        </button>
      ) : null}
      {error ? (
        <button type="button" onClick={() => void fetchComments()}>
          Retry discussion
        </button>
      ) : null}
      {currentMemberId ? (
        <p className="text-xs text-stone-500">
          You can edit your comments for 15 minutes and delete your own comments. Moderators can
          review or remove contributions.
        </p>
      ) : null}
    </section>
  )
}
