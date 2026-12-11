/**
 * Rolling-tail text accumulator for subprocess output (PERF-11 F-B2).
 *
 * The pattern this replaces — `acc += String(chunk).slice(-N)` — truncated
 * each chunk to its last N characters but then appended it, so the
 * accumulator still grew by up to N characters per chunk with no total
 * bound. A chatty or hostile subprocess (ffmpeg on a malformed file can
 * emit megabytes of warnings) could grow worker memory without limit.
 *
 * TailBuffer keeps only the last `cap` characters in total: appends are
 * amortized (the backing string is re-sliced only once it passes twice
 * the cap), and `text()` always returns at most `cap` characters — the
 * tail callers actually read when they build an error message.
 */
export class TailBuffer {
  private value = ''

  constructor(private readonly cap: number) {
    if (!Number.isFinite(cap) || cap <= 0) throw new Error('TailBuffer cap must be positive.')
  }

  append(chunk: unknown): void {
    if (chunk === undefined || chunk === null) return
    this.value += String(chunk)
    if (this.value.length > this.cap * 2) this.value = this.value.slice(-this.cap)
  }

  /** The retained tail: at most `cap` characters, most recent last. */
  text(): string {
    return this.value.length > this.cap ? this.value.slice(-this.cap) : this.value
  }

  /** The last `count` characters of the retained tail (error excerpts). */
  tail(count: number): string {
    return this.text().slice(-count)
  }

  get length(): number {
    return Math.min(this.value.length, this.cap)
  }

  toString(): string {
    return this.text()
  }
}
