/**
 * CARP-05B — work journal OPFS storage adapter.
 *
 * Stores the work journal as one append-only NDJSON file in the
 * Origin Private File System, following the podcast capture journal's
 * split (`journal-opfs.ts`): this file only moves bytes; all journal
 * policy lives in `work-journal.ts`.
 *
 * UNVERIFIED: no real browser OPFS was exercised for this adapter on
 * the build machine (no launchable Chromium — the standing CARP-05A
 * blocker). OPFS durability, quota and eviction behaviour stay
 * UNVERIFIED; the journal is a local work buffer and resume aid,
 * never the archive of record.
 */

import type { WorkJournalStorage } from './work-journal'

// Minimal structural types for the OPFS surface this adapter uses, so
// the file does not depend on a specific TypeScript DOM lib version.
type OpfsWritable = {
  seek(position: number): Promise<void>
  write(data: string): Promise<void>
  close(): Promise<void>
}
type OpfsFileHandle = {
  getFile(): Promise<{ size: number; text(): Promise<string> }>
  createWritable(options?: { keepExistingData?: boolean }): Promise<OpfsWritable>
}
type OpfsDirectoryHandle = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>
}

const JOURNAL_DIRECTORY = 'carp-work-journal'
const JOURNAL_FILE = 'journal.ndjson'

const journalFile = async (create: boolean): Promise<OpfsFileHandle> => {
  const storage = navigator.storage as unknown as {
    getDirectory(): Promise<OpfsDirectoryHandle>
  }
  const root = await storage.getDirectory()
  const directory = await root.getDirectoryHandle(JOURNAL_DIRECTORY, { create })
  return directory.getFileHandle(JOURNAL_FILE, { create })
}

export class OpfsWorkJournalStorage implements WorkJournalStorage {
  async appendLine(line: string): Promise<void> {
    const handle = await journalFile(true)
    const file = await handle.getFile()
    const writable = await handle.createWritable({ keepExistingData: true })
    await writable.seek(file.size)
    await writable.write(`${line}\n`)
    await writable.close()
  }

  async readLines(): Promise<string[]> {
    try {
      const handle = await journalFile(false)
      const file = await handle.getFile()
      const text = await file.text()
      return text.split('\n')
    } catch {
      // No journal yet is a normal state, not an error.
      return []
    }
  }
}
