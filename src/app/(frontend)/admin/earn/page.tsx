import { EarnCenter } from '@/modules/admin/EarnCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Earnings' }

export default function EarnCenterPage() {
  return <EarnCenter />
}
