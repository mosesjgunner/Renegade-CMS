import { reportWindow } from '@/modules/analytics/operator-report'
import { acquisitionCsv, loadAcquisitionReport } from '@/modules/analytics/acquisition-attribution'
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'

const operator = (user: { role?: string } | null | undefined) =>
  ['owner', 'administrator', 'staff'].includes(String(user?.role))

/**
 * ACQ-01F: the acquisition report on the existing telemetry surface.
 * JSON by default; `?format=csv` returns the aggregate campaign table
 * (formula-hardened cells, no person-level rows — the report itself
 * only ever holds consent-subject aggregates).
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!operator(auth.user))
    return NextResponse.json({ error: 'Staff access required.' }, { status: 403 })
  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId')
  if (!siteId) return NextResponse.json({ error: 'siteId is required.' }, { status: 400 })
  if (!(await checkOperatorSiteAccess(payload, auth.user, siteId)))
    return NextResponse.json({ error: 'Staff site access required.' }, { status: 403 })
  let window
  try {
    window = reportWindow(url.searchParams)
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 })
  }
  const report = await loadAcquisitionReport(payload, siteId, window)
  if (url.searchParams.get('format') === 'csv')
    return new NextResponse(acquisitionCsv(report), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="acquisition-report.csv"',
      },
    })
  return NextResponse.json({ siteId, ...report })
}
