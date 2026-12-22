import configPromise from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'

import { resolveOperatorGrantContext } from '@/modules/operations/operator-grants'
import {
  applyBulkImport,
  bulkBatchKey,
  bulkRowsFromCsv,
  bulkVariantKey,
  detectScheduleCollisions,
  isValidTimeZone,
  type BulkImportRow,
} from '@/modules/social/publishing'
import { getSocialAdapter } from '@/modules/social/worker'

const idOf = (val: unknown): string => {
  if (typeof val === 'object' && val !== null && 'id' in val) {
    return String((val as { id: unknown }).id)
  }
  return String(val ?? '')
}

const MAX_BULK_ROWS = 500

interface RowReport {
  rowNumber: number
  status: 'ready' | 'error' | 'already-imported'
  errors: string[]
  warnings: string[]
  accountId?: string
  accountLabel?: string
  network?: string
  scheduledFor?: string
  timeZone?: string
}

/**
 * POST /api/admin/social/bulk-import (SOI-06, A20)
 *
 * action 'preview': parse + validate every row and report exactly
 * what would queue, where and when — per-row errors in plain
 * language, collision warnings, duplicates named. Nothing is
 * written. Bad rows never take good rows down with them.
 *
 * action 'confirm': re-validates server-side (a preview is never
 * trusted) and applies the ready rows through the same
 * draft → approve → schedule shape as the composer. The confirm
 * IS the review act, by an owner/administrator, over exactly the
 * rows the preview showed. Re-importing the same file converges:
 * rows already imported are reported, never duplicated.
 *
 * Members-only material can never be scheduled publicly: a row
 * naming source content is refused unless that content is
 * published and public.
 */
export async function POST(request: Request) {
  try {
    const payload = await getPayload({ config: configPromise })
    const auth = await payload.auth({ headers: request.headers })
    const grant = await resolveOperatorGrantContext(payload, auth?.user)
    if (!grant.authorized) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 })
    }

    const body = (await request.json()) as {
      action: 'preview' | 'confirm'
      siteId?: string
      csv?: string
    }
    const action = body.action || 'preview'
    const cookieHeader = request.headers.get('cookie') || ''
    const match = cookieHeader.match(/renegade-active-site=([^;]+)/)
    const siteId =
      body.siteId || (match ? match[1].trim() : undefined) || grant.authorizedSiteIds[0]
    if (!siteId) {
      return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
    }
    if (!grant.isGlobalOwner && !grant.authorizedSiteIds.includes(siteId)) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have operator rights on this site.' },
        { status: 403 },
      )
    }
    if (typeof body.csv !== 'string' || !body.csv.trim()) {
      return NextResponse.json({ error: 'A CSV file body is required.' }, { status: 400 })
    }

    if (action === 'confirm') {
      const role = String(auth?.user?.role || '')
      if (!['owner', 'administrator'].includes(role) && !grant.isGlobalOwner) {
        return NextResponse.json(
          {
            error:
              'Forbidden. Only owners or administrators can confirm a bulk import (it approves and schedules).',
          },
          { status: 403 },
        )
      }
    }

    const { rows, errors: fileErrors } = bulkRowsFromCsv(body.csv)
    if (fileErrors.length) {
      return NextResponse.json({ error: fileErrors.join(' ') }, { status: 400 })
    }
    if (rows.length > MAX_BULK_ROWS) {
      return NextResponse.json(
        { error: `Bulk import is capped at ${MAX_BULK_ROWS} rows per file.` },
        { status: 400 },
      )
    }

    const batchKey = bulkBatchKey(body.csv)
    const accountsResult = await payload.find({
      collection: 'social-accounts' as never,
      where: { site: { equals: siteId } },
      limit: 500,
      depth: 0,
      overrideAccess: true,
    })
    const accounts = accountsResult.docs as any[]
    const resolveAccount = (ref: string): { account?: any; error?: string } => {
      const needle = ref.trim().toLowerCase()
      if (!needle) return { error: 'Account is empty.' }
      const byId = accounts.find((a) => String(a.id) === ref.trim())
      if (byId) return { account: byId }
      const byExternal = accounts.filter(
        (a) => String(a.externalAccountId || '').toLowerCase() === needle,
      )
      if (byExternal.length === 1) return { account: byExternal[0] }
      const byName = accounts.filter((a) => String(a.displayName || '').toLowerCase() === needle)
      if (byName.length === 1) return { account: byName[0] }
      if (byExternal.length > 1 || byName.length > 1) {
        return { error: `Account "${ref}" matches more than one account on this site.` }
      }
      return { error: `Account "${ref}" was not found on this site.` }
    }

    const reports: RowReport[] = []
    const ready: Array<{ row: BulkImportRow; account: any }> = []
    const seenKeys = new Map<string, number>()
    const now = Date.now()

    for (const row of rows) {
      const errors: string[] = []
      const { account, error: accountError } = resolveAccount(row.accountRef)
      if (accountError) errors.push(accountError)
      if (!row.text.trim()) errors.push('Text is empty.')
      if (!isValidTimeZone(row.timeZone)) {
        errors.push(`Timezone "${row.timeZone}" is not a recognized IANA timezone.`)
      }
      const scheduledMs = Date.parse(row.scheduledFor)
      if (Number.isNaN(scheduledMs)) {
        errors.push(`scheduled_for "${row.scheduledFor}" is not a valid date/time.`)
      } else if (scheduledMs <= now) {
        errors.push('scheduled_for is in the past.')
      }

      if (account && row.text.trim()) {
        const adapter = getSocialAdapter(String(account.network) as never)
        if (adapter?.validatePost && account.network !== 'youtube') {
          const report = adapter.validatePost({
            id: `bulk-${row.rowNumber}`,
            accountId: String(account.id),
            network: String(account.network),
            text: row.text,
            attachments: [],
            linkUrl: row.linkUrl,
            status: 'draft',
            idempotencyKey: 'temp',
          } as never)
          if (!report.isValid) {
            for (const err of report.errors) {
              errors.push(`${String(account.network).toUpperCase()}: ${err.message}`)
            }
          }
        }
      }

      if (row.sourceContentId) {
        const sourceDoc: any = await payload
          .findByID({
            collection: 'content',
            id: row.sourceContentId,
            depth: 0,
            overrideAccess: true,
          })
          .catch(() => null)
        if (!sourceDoc) {
          errors.push(`Source content ${row.sourceContentId} was not found.`)
        } else if (idOf(sourceDoc.site) !== siteId) {
          errors.push('Source content belongs to a different site.')
        } else if (sourceDoc.status !== 'published') {
          errors.push('Source content is not published yet.')
        } else if (sourceDoc.visibility && sourceDoc.visibility !== 'public') {
          errors.push(
            'Source content is not public. Members-only material can never be scheduled publicly.',
          )
        }
      }

      let alreadyImported = false
      if (account && !errors.length) {
        const key = bulkVariantKey(batchKey, row)
        const priorRow = seenKeys.get(key)
        if (priorRow) {
          errors.push(`Duplicate of row ${priorRow} in this file.`)
        } else {
          seenKeys.set(key, row.rowNumber)
          const existing = await payload.find({
            collection: 'social-network-variants' as never,
            where: { idempotencyKey: { equals: key } },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
          alreadyImported = existing.docs.length > 0
        }
      }

      const status: RowReport['status'] = errors.length
        ? 'error'
        : alreadyImported
          ? 'already-imported'
          : 'ready'
      if (status === 'ready' && account) ready.push({ row, account })
      reports.push({
        rowNumber: row.rowNumber,
        status,
        errors,
        warnings: [],
        accountId: account ? String(account.id) : undefined,
        accountLabel: account
          ? String(account.displayName || account.externalAccountId || account.id)
          : undefined,
        network: account ? String(account.network) : undefined,
        scheduledFor: row.scheduledFor,
        timeZone: row.timeZone,
      })
    }

    // Collision warnings across ready rows + the account's existing
    // pending items (A21) — warnings ride the preview, never block.
    if (ready.length) {
      const accountIds = [...new Set(ready.map(({ account }) => String(account.id)))]
      const pending = await payload.find({
        collection: 'social-queue-items' as never,
        where: {
          and: [
            { account: { in: accountIds } },
            { status: { in: ['scheduled', 'queued', 'paused'] } },
          ],
        },
        limit: 500,
        depth: 0,
        overrideAccess: true,
      })
      const items = [
        ...(pending.docs as any[]).map((doc) => ({
          id: String(doc.id),
          accountId: idOf(doc.account),
          scheduledFor: String(doc.scheduledFor),
        })),
        ...ready.map(({ row, account }) => ({
          id: `row-${row.rowNumber}`,
          accountId: String(account.id),
          scheduledFor: new Date(row.scheduledFor).toISOString(),
        })),
      ]
      const collisions = detectScheduleCollisions(items)
      for (const report of reports) {
        const warnings = collisions.get(`row-${report.rowNumber}`)
        if (warnings?.length) report.warnings = warnings
      }
    }

    const summary = {
      total: reports.length,
      ready: reports.filter((r) => r.status === 'ready').length,
      errors: reports.filter((r) => r.status === 'error').length,
      alreadyImported: reports.filter((r) => r.status === 'already-imported').length,
    }

    if (action === 'preview') {
      return NextResponse.json({ batchKey, rows: reports, summary })
    }

    const outcomes = await applyBulkImport(payload, {
      siteId,
      actorId: auth?.user?.id ? String(auth.user.id) : undefined,
      batchKey,
      rows: ready,
    })
    return NextResponse.json({ batchKey, rows: reports, summary, outcomes })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Bulk import failed.' },
      { status: 500 },
    )
  }
}
