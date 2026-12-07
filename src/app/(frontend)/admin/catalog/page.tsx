import CatalogCommandCenter from '@/modules/admin/CatalogCommandCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Catalog' }
export default function CatalogAdminPage() {
  return <CatalogCommandCenter />
}
