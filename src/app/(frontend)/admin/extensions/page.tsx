import type { Metadata } from 'next'
import Link from 'next/link'

import ExtensionCenter from '@/modules/extensions/ExtensionCenter'

export const metadata: Metadata = {
  title: 'Extension Center',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default function ExtensionCenterAdminPage() {
  return (
    <main className="max-w-5xl mx-auto px-4 py-10 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold font-display">Extension Center</h1>
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Native modules, extensions and packages, connectors and themes — one catalog over the real
          registries. Lifecycle state is the effective state derived from the lifecycle records, not
          stored intent; permission grants are the recorded-review intersection, and deployment
          changes are operator-only on the server, whoever asks.
        </p>
        <p className="text-sm">
          <Link className="underline" href="/admin/extensions/surfaces">
            Extension surfaces — place contributions into native slots →
          </Link>
        </p>
      </header>
      <ExtensionCenter />
    </main>
  )
}
