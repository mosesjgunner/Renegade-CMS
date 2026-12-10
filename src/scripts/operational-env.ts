import { access, readFile } from 'node:fs/promises'
import { parseEnvFileText } from './operational-env-file'

const required = ['POSTGRES_PASSWORD', 'PAYLOAD_SECRET', 'APP_URL', 'PROXY_MODE'] as const
const placeholder = /^(replace-with|change-me|example|https:\/\/cms\.example\.com)/i

export async function assertOperationalEnv(envFile: string) {
  try {
    await access(envFile)
  } catch {
    throw new Error(
      `Missing ${envFile}. For an isolated restore run \"npm run restore:prepare-env -- --env-file ${envFile}\"; production must be installed with install.sh or .env.production.example.`,
    )
  }
  const entries = parseEnvFileText(await readFile(envFile, 'utf8'))
  const missing = required.filter((key) => {
    const value = entries[key]?.trim()
    return !value || placeholder.test(value)
  })
  if (missing.length)
    throw new Error(
      `${envFile} is not ready for Compose: set non-placeholder ${missing.join(', ')}. Secrets are never copied from production into an isolated restore target.`,
    )
  return entries
}
