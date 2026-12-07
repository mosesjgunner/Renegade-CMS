import AudienceCommandCenter from '@/modules/admin/AudienceCommandCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Audience' }

export default function AudienceAdminPage() {
  return <AudienceCommandCenter />
}
