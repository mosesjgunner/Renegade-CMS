import type { Metadata } from 'next'
import { parseEnabledModules } from '@/modules/module-registry'
import AppBuilderSettings from '@/modules/app-builder/AppBuilderSettings'

export const metadata: Metadata = { title: 'App Builder', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'
export default function AppBuilderPage() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8 space-y-5">
      <h1 className="text-2xl font-bold">App Builder settings</h1>
      {parseEnabledModules(process.env.RENEGADE_MODULES).has('app-builder') ? (
        <AppBuilderSettings />
      ) : (
        <section className="surface-card p-5">
          <h2 className="font-semibold">App Builder is disabled</h2>
          <p>
            Ask the installation owner to enable the optional App Builder module. Existing drafts
            are retained.
          </p>
        </section>
      )}
    </main>
  )
}
