/**
 * RC4-13 (area #79) — measured restore-rehearsal receipt.
 *
 * Before this, nothing measured recovery: a restore either worked or
 * it did not, with no RPO/RTO evidence. A measured rehearsal writes a
 * timestamped marker row at T0 (the write boundary, included in the
 * backup), writes a second marker after the backup (which must NOT
 * survive the restore — it is the first lost write), restores, and
 * records the last recovered committed write plus the elapsed time
 * until the restored application answers verified-ready.
 *
 * - measuredRpoMs: time between the last recovered committed write and
 *   the first unrecovered write — the demonstrated data-loss window
 *   for this rehearsal (not a promised RPO).
 * - measuredRtoMs: restore start → verified-ready — the demonstrated
 *   recovery time for this rehearsal (not a promised RTO).
 */

export type RehearsalMarker = { id: string; writtenAt: string }

export type RestoreRehearsalReceipt = {
  format: 'renegade-restore-rehearsal-receipt'
  version: 1
  /** T0: the marker written immediately before the backup snapshot. */
  writeBoundary: RehearsalMarker
  /** The marker written after the backup; expected absent after restore. */
  postBackupWrite: RehearsalMarker
  /** Latest committed marker actually present in the restored database. */
  lastRecoveredCommittedWrite: RehearsalMarker
  measuredRpoMs: number
  restoreStartedAt: string
  verifiedReadyAt: string
  measuredRtoMs: number
  readinessUrl: string
}

export function buildRestoreRehearsalReceipt(input: {
  writeBoundary: RehearsalMarker
  postBackupWrite: RehearsalMarker
  recoveredMarkers: readonly RehearsalMarker[]
  restoreStartedAt: string
  verifiedReadyAt: string
  readinessUrl: string
}): RestoreRehearsalReceipt {
  const recovered = [...input.recoveredMarkers].sort((a, b) =>
    a.writtenAt.localeCompare(b.writtenAt),
  )
  const boundary = recovered.find((marker) => marker.id === input.writeBoundary.id)
  if (!boundary)
    throw new Error(
      'Restore rehearsal lost the write-boundary marker: the backup does not cover the write at T0, so no RPO can be claimed.',
    )
  if (recovered.some((marker) => marker.id === input.postBackupWrite.id))
    throw new Error(
      'Restore rehearsal recovered the post-backup marker: the restored data is newer than the backup, so the measurement is invalid.',
    )
  const lastRecovered = recovered[recovered.length - 1]
  const measuredRpoMs =
    Date.parse(input.postBackupWrite.writtenAt) - Date.parse(lastRecovered.writtenAt)
  const measuredRtoMs = Date.parse(input.verifiedReadyAt) - Date.parse(input.restoreStartedAt)
  if (!(measuredRpoMs >= 0) || !(measuredRtoMs >= 0))
    throw new Error('Restore rehearsal timestamps are out of order; the measurement is invalid.')
  return {
    format: 'renegade-restore-rehearsal-receipt',
    version: 1,
    writeBoundary: input.writeBoundary,
    postBackupWrite: input.postBackupWrite,
    lastRecoveredCommittedWrite: lastRecovered,
    measuredRpoMs,
    restoreStartedAt: input.restoreStartedAt,
    verifiedReadyAt: input.verifiedReadyAt,
    measuredRtoMs,
    readinessUrl: input.readinessUrl,
  }
}
