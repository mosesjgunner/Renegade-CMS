import type { Metadata } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = { title: 'Social Studio' }

export default function Layout({ children }: { children: ReactNode }) {
  return children
}
