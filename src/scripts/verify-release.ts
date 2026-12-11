import { execFileSync } from 'node:child_process'
import process from 'node:process'

import { releaseVerificationEnvironment } from './verification-contract'

export function runStage(name: string, action: () => void): void {
  console.log(`\n==> verify:release [${name}]`)
  try {
    action()
  } catch (error) {
    console.error(`FAIL: verify:release [${name}]`)
    throw error
  }
}

export function verifyRelease(): void {
  releaseVerificationEnvironment()
  const npmCli = process.env.npm_execpath
  if (!npmCli) throw new Error('Run verify:release through npm so npm_execpath is available.')
  const runNpm = (stage: string, script: string, env = process.env) =>
    runStage(stage, () => {
      execFileSync(process.execPath, [npmCli, 'run', script], { env, stdio: 'inherit' })
    })
  // Informational stages produce a report artifact and NEVER gate:
  // their content depends on the outside world (e.g. newly published
  // advisories), so failing the release on them would make the gate
  // non-deterministic. The stage logs loudly and the artifact (or its
  // absence) is the evidence.
  const runInformational = (stage: string, script: string) => {
    console.log(`\n==> verify:release [${stage}] (informational — never gates)`)
    try {
      execFileSync(process.execPath, [npmCli, 'run', script], { stdio: 'inherit' })
    } catch (error) {
      console.error(
        `WARN: verify:release [${stage}] did not complete (${error instanceof Error ? error.message : String(error)}); continuing.`,
      )
    }
  }

  runNpm('fresh migration acceptance', 'test:migrations:fresh')
  runNpm('fixture seed', 'db:seed', { ...process.env, ALLOW_FIXTURE_SEED: 'true' })
  runNpm('upgrade migration acceptance', 'test:migrations:upgrade')
  runNpm('format', 'format:check')
  runNpm('lint', 'lint')
  runNpm('typecheck', 'typecheck')
  // PERF-14: the consolidated deterministic regression gate (record
  // self-consistency + privileged-call / import-cycle / boundary /
  // RC4-ledger ratchets) runs inside the existing release gate — a
  // small deterministic subset on every PR, not a competing gate.
  runNpm('regression ratchets', 'check:regression')
  runNpm('unit', 'test', { ...process.env, NODE_ENV: 'test' })
  const integrationEnv = { ...process.env }
  delete integrationEnv.UPGRADE_MIGRATION_DATABASE_URL
  runNpm('integration', 'test:integration', integrationEnv)
  runNpm('production build', 'build')
  runNpm('production boot, health, and persistence smoke', 'test:smoke')
  runNpm('browser journeys', 'test:browser:gate')
  runInformational('dependency audit report', 'report:audit')
}

if (process.argv[1]?.endsWith('verify-release.ts')) {
  try {
    verifyRelease()
    console.log('PASS: release verification checks completed.')
  } catch (error) {
    process.exitCode = 1
    throw error
  }
}
