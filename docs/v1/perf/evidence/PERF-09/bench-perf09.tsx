/**
 * PERF-09 bench — run with:
 *   npx tsx docs/v1/perf/evidence/PERF-09/bench-perf09.tsx
 *
 * Measures the per-render cost that PERF-09's discussionRows
 * memoization eliminates. Before this lane, ForumThreadView and
 * CommentSection called discussionRows() inline in the render body,
 * so the O(n) tree build re-ran on EVERY render — including every
 * keystroke in the reply/edit boxes (each keystroke is a state
 * change in the same component). After: useMemo on the posts/comments
 * array identity runs the build once per data change; a keystroke
 * render reuses the memoized rows (cost: one reference comparison).
 *
 * discussionRows itself is unchanged; its output is unit-pinned by
 * tests/unit/rc1-10b-discussion-operations.test.ts.
 */
import { discussionRows } from '../../../../../src/modules/community/discussion-tree'

type Post = { id: string; parent?: string | null }

function fixture(n: number): Post[] {
  // Realistic thread shape: ~1 root per 6 posts, replies chained to
  // recent posts, a few orphans pointing at missing parents.
  const posts: Post[] = []
  for (let i = 0; i < n; i++) {
    if (i % 6 === 0 || i === 0) posts.push({ id: `p${i}`, parent: null })
    else if (i % 17 === 0) posts.push({ id: `p${i}`, parent: 'missing-parent' })
    else posts.push({ id: `p${i}`, parent: `p${i - 1 - (i % 3)}` })
  }
  return posts
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function bench(label: string, fn: () => void, runs = 15): number {
  fn() // warmup
  const times: number[] = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    fn()
    times.push(performance.now() - start)
  }
  const med = median(times)
  console.log(`${label}: median ${med.toFixed(3)} ms over ${runs} runs`)
  return med
}

const results: Record<string, number> = {}
for (const n of [200, 1000, 5000]) {
  const posts = fixture(n)
  // Sanity: the build returns every post exactly once.
  const rows = discussionRows(posts)
  if (rows.length !== n) throw new Error(`fixture ${n}: rows ${rows.length} != posts ${n}`)
  results[`discussionRows_n${n}_ms`] = bench(
    `discussionRows N=${n} (cost per render, before)`,
    () => discussionRows(posts),
  )
  // Simulated keystroke render after memoization: the memoized value
  // is reused; the only per-render cost is the map over rows that any
  // render pays to produce elements (unavoidable, unchanged).
  results[`rows_reuse_n${n}_ms`] = bench(
    `memoized rows reuse N=${n} (per keystroke render, after)`,
    () => {
      let depth = 0
      for (const row of rows) depth += row.depth
      if (depth < 0) throw new Error('unreachable')
    },
  )
}
console.log(JSON.stringify(results, null, 2))
