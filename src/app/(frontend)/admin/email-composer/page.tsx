import EmailComposer from '@/modules/admin/EmailComposer'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Email Composer' }

export default function EmailComposerPage() {
  return <EmailComposer />
}
