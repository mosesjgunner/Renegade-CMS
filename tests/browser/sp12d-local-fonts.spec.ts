import { expect, test } from '@playwright/test'

test('bundled typography loads from the application even with external font hosts blocked', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000)
  if (!baseURL || new URL(baseURL).hostname !== 'localhost')
    throw Error('Isolated localhost fixture required.')
  const localOrigin = new URL(baseURL).origin
  let external = 0
  const localFonts = new Set<string>()
  await page.route(/https?:\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com)\//, async (route) => {
    external++
    await route.abort()
  })
  page.on('response', (response) => {
    if (
      response.url().includes('.woff2') &&
      response.ok() &&
      new URL(response.url()).origin === localOrigin
    )
      localFonts.add(response.url())
  })
  const failures: string[] = []
  page.on('requestfailed', (req) => {
    if (req.url().includes('.woff2')) failures.push(req.url() + ':' + req.failure()?.errorText)
  })
  page.on('console', (msg) => {
    if (/font|OTS|decode/i.test(msg.text())) failures.push(msg.text())
  })
  await page.goto('/graphics-studio', { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('heading', { name: 'Graphics Studio' })).toBeVisible()
  const loaded = await page.evaluate(async () => {
    const style = getComputedStyle(document.body)
    const result: Record<string, number> = {}
    for (const variable of ['--font-sans', '--font-serif', '--font-mono']) {
      const family = style.getPropertyValue(variable).trim()
      if (!family) throw Error(`Missing local variable ${variable}`)
      try {
        result[variable] = (await document.fonts.load(`400 16px ${family.split(',')[0]}`)).length
      } catch {
        result[variable] = -1
      }
    }
    return result
  })
  expect(
    loaded['--font-sans'],
    JSON.stringify({ loaded, failures, localFonts: [...localFonts] }),
  ).toBeGreaterThan(0)
  expect(loaded['--font-serif']).toBeGreaterThan(0)
  expect(loaded['--font-mono']).toBeGreaterThan(0)
  expect(localFonts.size).toBeGreaterThanOrEqual(3)
  expect(external).toBe(0)
  const manifest = await page.request.get('/fonts/licenses/manifest.json')
  expect(manifest.status()).toBe(200)
  expect((await manifest.json()).fonts).toHaveLength(4)
})
