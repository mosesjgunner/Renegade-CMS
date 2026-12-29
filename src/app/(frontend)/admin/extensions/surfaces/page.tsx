import type { Metadata } from 'next'

import SurfacePlacements from '@/modules/extensions/SurfacePlacements'

export const metadata: Metadata = {
  title: 'Extension surfaces',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default function ExtensionSurfacesAdminPage() {
  return (
    <main className="max-w-5xl mx-auto px-4 py-10 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold font-display">Extension surfaces</h1>
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Contributions from validated extension descriptors, placed into the host&apos;s native
          slots — menu, dashboard, settings, account, public theme and Puck. Rendering uses only the
          built-in protocol renderers; placements are host data and survive a plugin being disabled
          or uninstalled, falling back per the frozen rules until it returns.
        </p>
      </header>
      <SurfacePlacements />
    </main>
  )
}
