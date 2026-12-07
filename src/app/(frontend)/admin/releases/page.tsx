import ReleaseCenter from '@/modules/admin/ReleaseCenter'
import TaskReadinessPanel from '@/modules/admin/TaskReadinessPanel'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Releases' }

export default function ReleasesAdminPage() {
  return (
    <>
      <div className="max-w-5xl mx-auto px-4 pt-8">
        <TaskReadinessPanel />
      </div>
      <ReleaseCenter />
    </>
  )
}
