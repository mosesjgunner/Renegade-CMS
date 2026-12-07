import EditorialWorkflowCenter from '@/modules/admin/EditorialWorkflowCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Editorial Workflow' }

export default function AdminWorkflowPage() {
  return <EditorialWorkflowCenter />
}
