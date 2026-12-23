import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { launch, MOD } from './harness'
import { writeUsage } from './records'

/** A server with one release, newer than any. */
async function serveRelease(): Promise<void> {
  const server = http.createServer((request, answer) => {
    const isManifest = request.url === '/latest/download/latest.json'
    answer.writeHead(isManifest ? 200 : 404).end(isManifest ? JSON.stringify({ schema: 3, version: '99.1.0', notes: 'New.', published: '2026-01-02T03:04:05Z', downloads: [] }) : '')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  process.env.COSMO_RELEASES_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  onTestFinished(() => {
    delete process.env.COSMO_RELEASES_URL
    server.close()
  })
}

it('shows at the foot of the sidebar that a new version waits and that the computer stays awake, unless that is turned off', async () => {
  await serveRelease()
  await using t = await launch({ projects: { shop: {} }, trusted: true, prefs: { keep_awake: 'on' } })
  const { page } = t
  const [update, awake, usage] = [page.getByTestId('update-sign'), page.getByTestId('awake-sign'), page.getByTestId('usage-line')]
  writeUsage(t.home, 3)
  await page.reload()
  await usage.waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.locator('[data-setting="update.title"]').getByRole('button', { name: 'Check now' }).click()
  await page.getByText('Cosmo 99.1.0 is out: install it').waitFor()
  await page.keyboard.press('Escape')
  await update.getByText('Cosmo 99.1.0 is out').waitFor()
  await page.getByRole('status').filter({ hasText: 'is available' }).waitFor({ state: 'detached', timeout: 10_000 })
  await t.shot('signs')
  await t.shotOther('signs')

  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-appearance').click()
  await page.locator('[data-setting="settings.status_bar"]').click()
  for (const sign of [update, awake, usage]) await sign.waitFor({ state: 'detached' })
  await page.locator('[data-setting="settings.status_bar"]').click()
  await update.waitFor()
  await page.keyboard.press('Escape')

  await awake.click()
  await awake.waitFor({ state: 'detached' })
  await page.getByText('This computer may sleep again').waitFor()
  expect(JSON.parse(fs.readFileSync(path.join(t.home, 'config/app.json'), 'utf8')).keep_awake).toBe('off')
  expect(t.errors).toEqual([])
})
