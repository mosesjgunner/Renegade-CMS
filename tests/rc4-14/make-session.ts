/**
 * RC4-14 bench fixture helper.
 *
 * Mints a staff passkey session against the seeded acceptance world
 * (the same mechanism tests/browser/rc3-03-field-errors.spec.ts uses)
 * and reports one published article's canonical path + id, so the
 * HTTP bench harness (bench.mjs) can measure authenticated admin/API
 * routes and a real public article route.
 *
 * Run with the acceptance env injected, e.g.:
 *   python3 ~/workspace/with-env.py <env> npx tsx tests/rc4-14/make-session.ts
 * Prints exactly one JSON line on stdout.
 */
import config from '@payload-config'
import { getPayload } from 'payload'

import { loadConfig } from '@/modules/core/config'
import { createPasskeySession } from '@/modules/operations/passkey-auth'

async function main(): Promise<void> {
  const payload = await getPayload({ config })
  const user = (
    await payload.find({
      collection: 'users',
      where: { email: { equals: 'river@example.test' } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string; email?: string; role?: string } | undefined
  if (!user) throw new Error('fixture seed must provide the river@example.test user')
  const session = await createPasskeySession(
    { id: String(user.id), email: String(user.email) },
    loadConfig().payloadSecret,
    async (sessionId, expiresAt) => {
      await payload.db.pool.query(
        'INSERT INTO admin_sessions (id,user_id,expires_at) VALUES ($1,$2,$3)',
        [sessionId, user.id, expiresAt],
      )
    },
  )
  // Prefer an article on the demo-publication site: member-Space posts
  // carry canonical paths that only resolve under their Space host, so
  // an unscoped first-published pick can 404 on the public host.
  const site = (
    await payload.find({
      collection: 'sites',
      where: { slug: { equals: 'demo-publication' } },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string } | undefined
  if (!site) throw new Error('fixture seed must provide the demo-publication site')
  const article = (
    await payload.find({
      collection: 'content',
      where: {
        and: [
          { status: { equals: 'published' } },
          { visibility: { equals: 'public' } },
          { contentType: { equals: 'article' } },
          { site: { equals: site.id } },
        ],
      },
      limit: 1,
      overrideAccess: true,
    } as never)
  ).docs[0] as unknown as { id: string; canonicalPath?: string } | undefined
  if (!article) throw new Error('fixture seed must provide a published public article')
  process.stdout.write(
    JSON.stringify({
      cookie: `renegade-passkey=${session.token}`,
      articleId: String(article.id),
      articlePath: String(article.canonicalPath ?? ''),
    }) + '\n',
  )
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
