import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { StudioNavigation } from '@/modules/creator-studio/StudioNavigation'

export const metadata: Metadata = { title: 'Studio' }

export default function StudioLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <StudioNavigation />
      {children}
    </>
  )
}
