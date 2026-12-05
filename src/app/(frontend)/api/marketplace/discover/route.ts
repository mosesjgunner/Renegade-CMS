/* eslint-disable @typescript-eslint/no-explicit-any */
import config from '@payload-config'
import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import { discoverListings } from '@/modules/marketplace/service'

/**
 * Public Market discovery (RC4-10, #52). Local-centric: when the buyer
 * supplies coordinates they order the results nearest-first and are
 * used for that sort only — nothing about the buyer is stored.
 */
export async function GET(request: Request) {
  const payload = await getPayload({ config })
  const url = new URL(request.url)
  const lat = url.searchParams.get('lat')
  const lng = url.searchParams.get('lng')
  const rows = await discoverListings(payload as any, {
    latitude: lat !== null ? Number(lat) : undefined,
    longitude: lng !== null ? Number(lng) : undefined,
    query: url.searchParams.get('q') ?? undefined,
  })
  return NextResponse.json({ listings: rows })
}
