import config from '@payload-config'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { getPayload } from 'payload'

import GuidedOperationsPanel from '@/modules/admin/GuidedOperationsPanel'
import TaskReadinessPanel from '@/modules/admin/TaskReadinessPanel'
import { isOperator } from '@/modules/operations/diagnostics'

export const metadata: Metadata = {
  title: 'Operations',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function OperationsAdminPage() {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })

  // The operations APIs behind these panels are owner-only. The admin layout
  // admits owner|administrator|staff, so a non-owner used to land on panels
  // that could only fail with raw 403 text. Say what is true instead; the
  // API role set is NOT widened to match the page.
  if (!isOperator(user)) {
    return (
      <main className="max-w-3xl mx-auto px-4 py-10 space-y-6">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold font-display">Operations</h1>
        </header>
        <section className="surface-card p-5 space-y-2" aria-label="Owner access required">
          <h2 className="font-semibold text-base">Owner access required</h2>
          <p className="text-sm text-stone-600 dark:text-stone-400">
            Operations data — task readiness, guided fixes and diagnostics — is restricted to the
            site owner. You are signed in with a role that can open the admin, but not this page’s
            data. Ask the site owner if you need something from here.
          </p>
        </section>
      </main>
    )
  }

  return (
    <main className="max-w-3xl mx-auto px-4 py-10 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold font-display">Operations</h1>
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Live task readiness from the shared readiness service — the same states the setup flow
          computes.
        </p>
      </header>
      <TaskReadinessPanel />
      <GuidedOperationsPanel />
    </main>
  )
}
