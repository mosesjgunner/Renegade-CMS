import type { Metadata } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Enroll Passkey',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function EnrollLayout({ children }: { children: ReactNode }) {
  return children
}
