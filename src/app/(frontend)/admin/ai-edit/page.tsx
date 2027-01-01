import AiEditPanel from '@/modules/admin/AiEditPanel'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Change your site' }

export default function AiEditAdminPage() {
  return <AiEditPanel />
}
