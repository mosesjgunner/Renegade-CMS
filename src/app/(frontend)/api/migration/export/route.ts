import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { exportPortableSite } from '@/modules/portability/site-export'
import { checkOperatorSiteAccess } from '@/modules/operations/operator-grants'

export const runtime = 'nodejs'

const staff = (user: { role?: string } | null | undefined) =>
  user?.role === 'owner' || user?.role === 'administrator' || user?.role === 'staff'

export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'Export requires staff access.' }, { status: 403 })
  }

  const url = new URL(request.url)
  const siteId = url.searchParams.get('siteId')
  if (!siteId) {
    return NextResponse.json({ error: 'siteId query parameter is required.' }, { status: 400 })
  }

  if (!(await checkOperatorSiteAccess(payload, auth.user, siteId)))
    return NextResponse.json({ error: 'Export site access denied.' }, { status: 403 })
  return exportSite(payload, siteId)
}

export async function POST(request: Request) {
  const payload = await getPayload({ config })
  const auth = await payload.auth({ headers: request.headers })
  if (!staff(auth.user)) {
    return NextResponse.json({ error: 'Export requires staff access.' }, { status: 403 })
  }

  const body = (await request.json().catch(() => ({}))) as { siteId?: string }
  const siteId = body.siteId
  if (!siteId) {
    return NextResponse.json({ error: 'siteId is required in request body.' }, { status: 400 })
  }

  if (!(await checkOperatorSiteAccess(payload, auth.user, siteId)))
    return NextResponse.json({ error: 'Export site access denied.' }, { status: 403 })
  return exportSite(payload, siteId)
}

async function exportSite(payload: Awaited<ReturnType<typeof getPayload>>, siteId: string) {
  try {
    const manifest = await exportPortableSite(payload, siteId)
    // This route returns a summary only. The full export carries media
    // bytes and member records (including email addresses), and its
    // supported form is the AES-256-GCM encrypted archive produced by
    // the portability CLI — plaintext manifest JSON is never emitted
    // over HTTP.
    const recordCountsByCollection: Record<string, number> = {}
    for (const record of manifest.records)
      recordCountsByCollection[record.collection] =
        (recordCountsByCollection[record.collection] ?? 0) + 1
    return NextResponse.json({
      siteId,
      format: manifest.format,
      version: manifest.version,
      createdAt: manifest.createdAt,
      recordCount: manifest.records.length,
      recordCountsByCollection,
      mediaCount: manifest.media.length,
      checksums: manifest.checksums,
      exclusions: manifest.exclusions,
      transferNotes: manifest.transferNotes,
      encryptedExport:
        'Run the portability CLI to produce the encrypted portable archive: npm run portability -- export --site-id <site-id> --file <archive.json> --key <64-hex-character-key>',
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Export failed.' },
      { status: 500 },
    )
  }
}
