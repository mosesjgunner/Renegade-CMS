import { CommerceOperations } from '@/modules/admin/CommerceOperations'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Commerce' }

export default function CommerceOperationsPage() {
  return <CommerceOperations />
}
