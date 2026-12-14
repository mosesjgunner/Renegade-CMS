import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { loadConfig } from '../../core/config'
import { editConflict, type Dependency } from '../media-edit-projects'
import { materializeEditSources } from '../media-edit-sources'
import type { SubmissionActor } from '../submission-targets'
import { soundtrackMaxBytes, soundtrackPcm } from './soundtrack-wav'

export const unsupportedSoundtrack = () =>
  editConflict('Use a short mono 48 kHz, 16-bit PCM WAV with whole 30 fps frame timing.')

export function requireSoundtrackPin(pin: Dependency) {
  if (pin.mimeType !== 'audio/wav' || pin.size > soundtrackMaxBytes) throw unsupportedSoundtrack()
}

export async function readSoundtrackPcm(filename: string, signal: AbortSignal) {
  const result = soundtrackPcm(await readFile(filename, { signal }))
  if (!result) throw unsupportedSoundtrack()
  return result
}

export async function verifySoundtrackSource(
  payload: Payload,
  actor: SubmissionActor,
  pin: Dependency,
) {
  requireSoundtrackPin(pin)
  const signal = AbortSignal.timeout(10_000)
  const folder = await mkdtemp(path.join(tmpdir(), 'renegade-soundtrack-'))
  try {
    const input = (
      await materializeEditSources(payload, loadConfig(), actor, [pin], folder, signal)
    ).get(pin.id)
    if (!input) throw unsupportedSoundtrack()
    return await readSoundtrackPcm(path.join(folder, input.filename), signal)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
