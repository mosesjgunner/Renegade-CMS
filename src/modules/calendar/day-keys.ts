/**
 * PERF-08: shared timezone day-key helpers for calendar projections.
 *
 * `Intl.DateTimeFormat` construction is one of the most expensive
 * object creations in JS, and the admin calendar month grid used to
 * construct a fresh formatter for every (cell × entry) pair — 42 × N
 * constructions per render. Formatters are immutable and safe to
 * reuse for reads, so this module caches one formatter per time zone
 * (and per format shape) for the life of the page.
 *
 * `buildDayBuckets` replaces the grid's per-cell full-list filter:
 * entries are bucketed once per (entries, timeZone) change into a
 * Map keyed by local day, and each cell reads only its own bucket.
 */

const dayFormatters = new Map<string, Intl.DateTimeFormat>()
const localInputFormatters = new Map<string, Intl.DateTimeFormat>()

function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    dayFormatters.set(timeZone, formatter)
  }
  return formatter
}

function localInputFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = localInputFormatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    localInputFormatters.set(timeZone, formatter)
  }
  return formatter
}

/** Local calendar day (`YYYY-MM-DD`) of a UTC instant in `timeZone`. */
export function dayKeyInZone(iso: string, timeZone: string): string {
  try {
    return dayFormatter(timeZone).format(new Date(iso))
  } catch {
    return iso.slice(0, 10)
  }
}

/** `YYYY-MM-DDTHH:mm` wall-clock rendering of a UTC instant in `timeZone`. */
export function scheduleLocalInput(iso: string, timeZone: string): string {
  const parts = localInputFormatter(timeZone).formatToParts(new Date(iso))
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`
}

/**
 * Bucket entries by their local day key in `timeZone`. Entries
 * without a start instant are skipped (the grid cannot place them).
 * Bucket arrays preserve the input order.
 */
export function buildDayBuckets<T extends { startsAt?: string | null }>(
  entries: readonly T[],
  timeZone: string,
): Map<string, T[]> {
  const buckets = new Map<string, T[]>()
  for (const entry of entries) {
    if (!entry.startsAt) continue
    const key = dayKeyInZone(entry.startsAt, timeZone)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(entry)
    else buckets.set(key, [entry])
  }
  return buckets
}
