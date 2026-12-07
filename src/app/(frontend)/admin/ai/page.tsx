import AiStudio from '@/modules/admin/AiStudio'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'AI Studio' }

export default function AiAdminPage() {
  return <AiStudio />
}
