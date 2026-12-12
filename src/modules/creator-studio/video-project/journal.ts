// Storage-independent P1 replay primitive. This does not define the persisted
// project format or commit anything to a database.

export type TimelineCheckpoint<State> = Readonly<{ revision: number; state: State }>

type ReplayOptions<State, Operation> = {
  checkpoint: TimelineCheckpoint<State>
  journal: string
  decode: (value: unknown) => Operation
  // Replay must be pure: a rejected history must leave the checkpoint intact.
  apply: (state: State, operation: Operation) => State
}

export class TimelineJournalError extends Error {
  constructor(
    readonly line: number,
    cause: unknown,
  ) {
    super(`Invalid timeline journal at line ${line}`, { cause })
    this.name = 'TimelineJournalError'
  }
}

function validRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readFrame(
  line: string,
  previousRevision: number,
): { revision: number; operation: unknown } {
  const value: unknown = JSON.parse(line)
  if (
    !value ||
    typeof value !== 'object' ||
    !('baseRevision' in value) ||
    value.baseRevision !== previousRevision ||
    !('revision' in value) ||
    !validRevision(value.revision) ||
    value.revision !== previousRevision + 1 ||
    !('operation' in value)
  ) {
    throw new Error('Expected the next revision after the last accepted edit')
  }

  return { revision: value.revision, operation: value.operation }
}

/**
 * Replay a checkpoint-relative suffix, using newline termination as the frame
 * boundary for this primitive. Only the unterminated tail is discarded, even
 * if it happens to parse. Corruption in any terminated frame fails recovery.
 * A future storage adapter must establish its own atomicity and durability.
 */
export function recoverTimelineJournal<State, Operation>({
  checkpoint,
  journal,
  decode,
  apply,
}: ReplayOptions<State, Operation>): TimelineCheckpoint<State> & {
  discardedTail: boolean
} {
  let { revision, state } = checkpoint
  if (!validRevision(revision)) throw new RangeError('Invalid timeline checkpoint revision')

  let start = 0
  let end = journal.indexOf('\n')
  let line = 1
  while (end !== -1) {
    try {
      const frame = readFrame(journal.slice(start, end), revision)
      state = apply(state, decode(frame.operation))
      revision = frame.revision
    } catch (cause) {
      throw new TimelineJournalError(line, cause)
    }

    start = end + 1
    end = journal.indexOf('\n', start)
    line += 1
  }

  return { revision, state, discardedTail: start !== journal.length }
}
