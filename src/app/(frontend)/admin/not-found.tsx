import Link from 'next/link'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Not available',
  robots: { index: false, follow: false },
}

export default function AdminNotFound() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-3xl font-bold">This page isn&apos;t available</h1>
      <p className="mt-4 text-stone-600 dark:text-stone-300">
        It may not be part of this installation, or the signed-in account may not have access to it.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/admin" className="btn btn-secondary text-xs">
          Dashboard
        </Link>
        <Link href="/guided-setup" className="btn btn-secondary text-xs">
          Guided setup
        </Link>
      </div>
    </main>
  )
}
