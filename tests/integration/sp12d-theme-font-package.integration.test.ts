import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getPayload } from 'payload'
import { expect, it } from 'vitest'
import config from '@payload-config'
import { changeTheme, readThemeState, themePool } from '@/modules/presentation/lifecycle'
import { discoverThemes } from '@/modules/presentation/packages'
import manifest from '../../public/fonts/licenses/manifest.json'
import { assertFixtureSafeDatabase } from '../fixtures/rc2-world'

it('refuses activation of a now-unlicensed font package without changing the active site', async () => {
  assertFixtureSafeDatabase(process.env.DATABASE_URL)
  const payload = await getPayload({ config })
  const pool = themePool(payload)
  const site = randomUUID()
  const root = await mkdtemp(path.join(tmpdir(), 'sp12d-font-lifecycle-'))
  const font = manifest.fonts[0]!
  const theme = path.join(root, 'packages', 'font-fixture')
  const deployment = path.join(root, 'deployment')
  const notice = path.join(deployment, font.notice)
  try {
    await pool.query(
      "INSERT INTO sites (id,name,slug,lifecycle) VALUES ($1::uuid,$1::text,$1::text,'active')",
      [site],
    )
    await mkdir(path.join(theme, 'assets'), { recursive: true })
    await mkdir(path.dirname(notice), { recursive: true })
    await writeFile(path.join(theme, 'assets/inter.woff2'), await readFile(font.asset))
    await writeFile(notice, await readFile(font.notice))
    await writeFile(
      path.join(theme, 'theme.json'),
      JSON.stringify({
        id: 'font-fixture',
        version: '1.0.0',
        label: 'Font fixture',
        renegade: '^1.0.0',
        renderer: 'neutral-starter',
        tokens: { 'typography.body': 'var(--font-sans), system-ui, sans-serif' },
        assets: [{ path: 'assets/inter.woff2', sha256: font.sha256 }],
        migrations: [],
      }),
    )
    const installed = async () => [
      ...(await discoverThemes()),
      ...(await discoverThemes(path.join(root, 'packages'), deployment)),
    ]
    const draft = await changeTheme(
      pool,
      { site, actor: 'owner', revision: 0, action: 'draft', id: 'font-fixture', version: '1.0.0' },
      await installed(),
    )
    expect(draft.active?.id).not.toBe('font-fixture')
    expect(draft.draft?.tokens['typography.body']).toBe('var(--font-sans), system-ui, sans-serif')
    await rm(notice)
    await expect(
      changeTheme(
        pool,
        { site, actor: 'owner', revision: draft.revision, action: 'activate' },
        await installed(),
      ),
    ).rejects.toThrow('Theme unavailable')
    expect(await readThemeState(pool, site)).toEqual(draft)
    await writeFile(notice, await readFile(font.notice))
    const active = await changeTheme(
      pool,
      { site, actor: 'owner', revision: draft.revision, action: 'activate' },
      await installed(),
    )
    expect(active.active?.id).toBe('font-fixture')
    expect(active.active?.tokens['typography.body']).toBe('var(--font-sans), system-ui, sans-serif')
    const rollback = await changeTheme(
      pool,
      { site, actor: 'owner', revision: active.revision, action: 'rollback' },
      await installed(),
    )
    expect(rollback.active).toEqual(draft.active)
  } finally {
    await pool.query('DELETE FROM sites WHERE id=$1', [site])
    await rm(root, { force: true, recursive: true })
  }
}, 180_000)
