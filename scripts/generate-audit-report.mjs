#!/usr/bin/env node
// RC4-03: npm audit report. This is a REPORT, never a gate: the script
// exits 0 even when vulnerabilities exist, and also when npm audit itself
// cannot run (network/registry failure), recording NOT RUN instead.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function parseArgs(argv) {
  const args = { out: 'release-audit.json' }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) {
      args.out = argv[i + 1]
      i += 1
    } else {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`)
    }
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const outPath = resolve(args.out)
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let report
  try {
    const result = spawnSync('npm', ['audit', '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (result.error) throw result.error
    // npm audit exits non-zero when vulnerabilities exist but still prints
    // the JSON report on stdout; only an unparseable/missing report counts
    // as "audit itself failed".
    const parsed = JSON.parse(result.stdout)
    // A registry/network failure still prints JSON, but it is an error
    // object with no metadata — that is "audit itself failed", not a
    // clean zero-vulnerability report.
    if (!parsed.metadata?.vulnerabilities) {
      const detail = parsed.error?.message ?? parsed.message ?? `exit code ${result.status}`
      throw new Error(`npm audit did not return a report: ${detail}`)
    }
    const metadata = parsed.metadata ?? {}
    const vulns = metadata.vulnerabilities ?? {}
    report = {
      generatedFrom: 'npm audit',
      totalDependencies: metadata.dependencies?.total ?? metadata.dependencies ?? 0,
      vulnerabilities: {
        info: vulns.info ?? 0,
        low: vulns.low ?? 0,
        moderate: vulns.moderate ?? 0,
        high: vulns.high ?? 0,
        critical: vulns.critical ?? 0,
        total: vulns.total ?? 0,
      },
      packagesWithAdvisories: Object.keys(parsed.vulnerabilities ?? {}).length,
    }
  } catch (error) {
    report = {
      status: 'NOT RUN',
      reason: error instanceof Error ? error.message : String(error),
    }
  }
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n')
  console.log(`Wrote ${args.out}: ${JSON.stringify(report)}`)
}

main()
