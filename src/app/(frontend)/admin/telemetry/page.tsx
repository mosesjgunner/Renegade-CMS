import TelemetryCommandCenter from '@/modules/admin/TelemetryCommandCenter'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Telemetry' }

export default function TelemetryAdminPage() {
  return <TelemetryCommandCenter />
}
