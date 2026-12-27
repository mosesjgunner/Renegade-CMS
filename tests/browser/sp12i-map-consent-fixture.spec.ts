import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

// Isolated real browser component harness. No real provider request is made;
// the same production consent facade is bundled from source and the Google
// iframe request is intercepted. This is NOT real map verification.
test('map consent facade loads only after explicit keyboard activation and hides on request', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000)
  if (!baseURL || process.env.LOCAL_E2E_TEST_MODE !== 'true')
    throw new Error('Local fixture required')
  const root = process.cwd()
  mkdirSync(path.join(root, 'test-results'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'test-results', 'map-fixture-'))
  const entry = path.join(dir, 'entry.tsx'),
    bundle = path.join(dir, 'bundle.js')
  const url =
    'https://www.google.com/maps/embed/v1/place?key=AIza' +
    'x'.repeat(35) +
    '&q=10%20Example%20Road'
  writeFileSync(
    entry,
    `import React from 'react'; import {createRoot} from 'react-dom/client'; import { MapConsentFacade } from ${JSON.stringify(path.join(root, 'src/modules/location/MapConsentFacade.tsx'))};createRoot(document.getElementById('app')!).render(<MapConsentFacade src=${JSON.stringify(url)} address="10 Example Road" />)`,
  )
  try {
    execFileSync(
      path.join(root, 'node_modules/.bin/esbuild'),
      [
        entry,
        '--bundle',
        '--platform=browser',
        '--format=iife',
        '--jsx=automatic',
        '--outfile=' + bundle,
      ],
      { timeout: 60_000 },
    )
    const fixturePath = baseURL + '/__sp12i-map-fixture'
    let calls = 0
    await page.route(fixturePath, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><body><main id="app"></main><script src="/__sp12i-map-fixture.js"></script></body></html>',
      }),
    )
    await page.route(baseURL + '/__sp12i-map-fixture.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: readFileSync(bundle, 'utf8'),
      }),
    )
    await page.route('https://www.google.com/maps/embed/v1/**', (route) => {
      calls++
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<p>Synthetic Google map fixture</p>',
      })
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(fixturePath)
    const load = page.getByRole('button', { name: 'Load Google Maps' })
    await expect(load).toBeVisible()
    await expect(page.locator('iframe')).toHaveCount(0)
    expect(calls).toBe(0)
    await load.focus()
    await page.keyboard.press('Enter')
    await expect(
      page.frameLocator('iframe').getByText('Synthetic Google map fixture'),
    ).toBeVisible()
    expect(calls).toBe(1)
    await page.getByRole('button', { name: 'Hide map' }).click()
    await expect(page.locator('iframe')).toHaveCount(0)
    await expect(load).toBeVisible()
    expect(calls).toBe(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
