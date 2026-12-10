/**
 * PERF-09 CSS measurement — compiles a stylesheet entry through the
 * app's own PostCSS pipeline (postcss + @tailwindcss/postcss, the
 * same plugins as postcss.config.mjs) and reports raw + gzip bytes.
 * This measures the generated global CSS without a Next production
 * build (which OOMs on the authoring rig). Run from the repo root:
 *   node docs/v1/perf/evidence/PERF-09/compile-css.mjs "src/app/(frontend)/styles.css"
 */
import postcss from 'postcss'
import tailwindcss from '@tailwindcss/postcss'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const entry = process.argv[2]
const css = readFileSync(entry, 'utf8')
const result = await postcss([tailwindcss()]).process(css, { from: entry })
const out = result.css
console.log(JSON.stringify({ entry, bytes: Buffer.byteLength(out), gzip: gzipSync(out).length }))
