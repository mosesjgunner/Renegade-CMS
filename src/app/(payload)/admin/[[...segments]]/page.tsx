import config from '@payload-config'
import { generatePageMetadata, RootPage } from '@payloadcms/next/views'
import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import { STAFF_SESSION_COOKIE_NAME, signInRequiredUrl } from '@/modules/identity/sign-in-return'

import { importMap } from '../importMap'

type Args = {
  params: Promise<{ segments: string[] }>
  searchParams: Promise<Record<string, string | string[]>>
}

export const generateMetadata = ({ params, searchParams }: Args): Promise<Metadata> =>
  generatePageMetadata({ config, params, searchParams })

export default async function Page({ params, searchParams }: Args) {
  const resolved = await params
  const route = resolved.segments?.join('/')
  // Payload allows custom admin views to mount without admin access. These
  // quality workspaces are staff-only and must not mount for signed-out users.
  if (route === 'launch-control' || route === 'rendered-quality') {
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: await headers() })
    if (!user || !['owner', 'administrator', 'staff'].includes(String(user.role))) {
      const hadSessionCookie = Boolean((await cookies()).get(STAFF_SESSION_COOKIE_NAME)?.value)
      redirect(hadSessionCookie ? signInRequiredUrl('/admin/' + route) : '/login')
    }
  }
  return RootPage({ config, params: Promise.resolve(resolved), searchParams, importMap })
}
