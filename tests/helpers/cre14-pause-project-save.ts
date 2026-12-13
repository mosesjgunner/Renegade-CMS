import { readFile, writeFile } from 'node:fs/promises'
import { getPayload } from 'payload'
import config from '../../src/payload.config'
import { saveEditProject } from '../../src/modules/creator-studio/media-edit-projects'

const [inputFile, marker, pauseAt] = process.argv.slice(2)
if (
  !inputFile ||
  !marker ||
  !['before', 'after'].includes(pauseAt) ||
  !new URL(process.env.DATABASE_URL!).pathname.endsWith('_release_acceptance')
)
  throw new Error('A dedicated acceptance database, save input and marker are required.')

const { actor, projectId, input } = JSON.parse(await readFile(inputFile, 'utf8'))
const payload = await getPayload({ config })
const commit = payload.db.commitTransaction.bind(payload.db)
payload.db.commitTransaction = async (transactionId) => {
  if (pauseAt === 'after') await commit(transactionId)
  await writeFile(marker, 'save-paused\n', { flag: 'wx', mode: 0o600 })
  return new Promise<never>(() => {
    setInterval(() => {}, 1000)
  })
}
try {
  await saveEditProject(payload, actor, projectId, input)
  throw new Error('Expected to be killed during the save.')
} finally {
  await payload.destroy()
}
