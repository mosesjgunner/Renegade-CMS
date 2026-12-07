import SocialCommandCenter from '@/modules/admin/SocialCommandCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Social' }

export default function SocialAdminPage() {
  return <SocialCommandCenter />
}
