import { readFile, rename, stat, writeFile } from 'node:fs/promises'

/**
 * Shared `.env` parsing for the operational scripts. Values are never
 * logged by this module; callers receive entries only.
 */
export function parseEnvFileText(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((line) => line && !line.trimStart().startsWith('#'))
      .map((line) => {
        const index = line.indexOf('=')
        return index === -1 ? [line, ''] : [line.slice(0, index), line.slice(index + 1)]
      }),
  )
}

export type InstalledImage = {
  imageTag: string
  appVersion: string
  buildSha: string
}

const installedImageKeys = ['RENEGADE_IMAGE_TAG', 'APP_VERSION', 'BUILD_SHA'] as const

/**
 * HARD-10 / F-01: render env-file text with the installed image identity
 * recorded. Upgrade and rollback inject the target tag/version/SHA only
 * as child-process environment; without persisting them, the next
 * ambient Compose command resolves the OLD values from the env file and
 * can start the pre-upgrade image against the post-upgrade schema. The
 * three keys are replaced at their first occurrence (later duplicates
 * are dropped so no stale value can win), appended when absent, and
 * every other line — comments included — is preserved verbatim.
 */
export function renderInstalledImage(text: string, image: InstalledImage): string {
  const values: Record<(typeof installedImageKeys)[number], string> = {
    RENEGADE_IMAGE_TAG: image.imageTag,
    APP_VERSION: image.appVersion,
    BUILD_SHA: image.buildSha,
  }
  const seen = new Set<string>()
  const lines: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=')
    const key = index === -1 ? null : line.slice(0, index).trim()
    if (key && (installedImageKeys as readonly string[]).includes(key)) {
      if (seen.has(key)) continue
      seen.add(key)
      lines.push(`${key}=${values[key as (typeof installedImageKeys)[number]]}`)
    } else {
      lines.push(line)
    }
  }
  // A trailing newline splits into a final empty entry; new keys belong
  // before it so the file still ends with exactly one newline.
  let insertAt = lines.length && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
  for (const key of installedImageKeys) {
    if (!seen.has(key)) {
      lines.splice(insertAt, 0, `${key}=${values[key]}`)
      insertAt += 1
    }
  }
  return lines.join('\n')
}

/**
 * Atomically persist the installed image identity into the env file,
 * preserving the file's existing permission mode.
 */
export async function persistInstalledImage(envFile: string, image: InstalledImage) {
  const [text, info] = await Promise.all([readFile(envFile, 'utf8'), stat(envFile)])
  const rendered = renderInstalledImage(text, image)
  if (rendered === text) return
  const temporary = `${envFile}.tmp-${process.pid}`
  await writeFile(temporary, rendered, { mode: info.mode & 0o777 })
  await rename(temporary, envFile)
}
