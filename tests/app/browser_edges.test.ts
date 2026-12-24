import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { openShop, shop, shotBoth } from './browser_kit'
import { launch, MOD } from './harness'

it('makes room for the terminal that floats, asks before a page may use anything, and comes back after a crash', async () => {
  await using t = await launch(shop())
  const { page, app } = t
  const view = await openShop(t)
  const panel = page.getByRole('region', { name: 'Browser' })
  const isVisible = (): Promise<boolean> => view.place().then(({ visible }) => visible)

  // A label of the bar stands above it, so the page stays.
  await panel.getByRole('button', { name: 'Point at something' }).hover()
  await page.getByText(/^Point at something · /).waitFor()
  expect(await isVisible()).toBe(true)
  await page.mouse.move(5, 400)

  await page.keyboard.press(`${MOD}+Alt+a`)
  await page.getByTestId('floating').waitFor()
  // The page goes on above it.
  const { height } = (await page.getByTestId('browser-stage').boundingBox())!
  await expect.poll(() => view.place().then((place) => place.height)).toBeLessThan(height - 100)
  expect(await isVisible()).toBe(true)
  await page.waitForTimeout(400)
  await shotBoth(t, 'browser-floating')
  await page.getByTestId('floating').getByRole('button', { name: /Hide|Close|Minimi/ }).last().click()
  await page.getByTestId('floating').waitFor({ state: 'detached' })
  await expect.poll(() => view.place().then((place) => place.height)).toBe(Math.round(height))

  // No means no, and what nobody is asked for is not given.
  const asked = view.evaluate<string>('navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "given", (e) => e.name)')
  await panel.getByRole('alert').getByText(/camera or microphone/).waitFor()
  await page.waitForTimeout(150)
  await shotBoth(t, 'browser-permission')
  await panel.getByRole('button', { name: "Don't allow" }).click()
  expect(await asked).toBe('NotAllowedError')
  expect(await view.evaluate('navigator.permissions.query({ name: "clipboard-read" }).then(({ state }) => state)')).not.toBe('granted')
  // It is an ordinary page, with nothing of Cosmo or Node in it.
  expect(await view.evaluate('[typeof process, typeof require, typeof window.cosmo, typeof electron]')).toEqual(['undefined', 'undefined', 'undefined', 'undefined'])

  // It is loaded again by itself, but not for ever.
  const crash = (): Promise<void> => app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().startsWith('http:'))!.forcefullyCrashRenderer())
  for (let n = 1; n <= 3; n++) {
    await crash()
    await expect.poll(() => view.evaluate('document.querySelector("#buy")?.textContent').catch(() => null), { timeout: 8000 }).toBe('Buy now')
    await page.waitForTimeout(150)
  }
  await crash()
  await panel.getByText('The page stopped working').waitFor()
  await t.shot('browser-crashed')
  await panel.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => view.evaluate('document.querySelector("#buy")?.textContent').catch(() => null)).toBe('Buy now')
  expect(t.errors).toEqual([])
})

const hasOpenssl = spawnSync('openssl', ['version']).status === 0
it.skipIf(!hasOpenssl)('shows a certificate that is not valid, and opens the page only when the user says so', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-cert-'))
  const [key, cert] = [path.join(folder, 'key.pem'), path.join(folder, 'cert.pem')]
  spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=localhost'])
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_, answer) => answer.end('<title>Safe</title><h1>Behind it</h1>'))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    await using t = await launch(shop())
    const view = await openShop(t)
    const panel = t.page.getByRole('region', { name: 'Browser' })
    // What a page asks for behind its back is refused without a word, as often as it asks, and Cosmo stays.
    const asks = `fetch("https://localhost:${(server.address() as AddressInfo).port}/").then(() => "came", (e) => e.name)`
    for (let n = 0; n < 3; n++) expect(await view.evaluate(asks)).toBe('TypeError')
    expect(await panel.getByText('cannot prove who it is').count()).toBe(0)

    const address = panel.getByRole('textbox', { name: 'Address' })
    await address.click()
    await address.fill(`https://localhost:${(server.address() as AddressInfo).port}/`)
    await address.press('Enter')
    await panel.getByText('cannot prove who it is').waitFor()
    await t.page.waitForTimeout(150)
    await t.shot('browser-certificate')
    await panel.getByRole('button', { name: 'Open anyway' }).click()
    await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null)).toBe('Behind it')
    expect(t.errors).toEqual([])
  } finally {
    server.closeAllConnections()
    server.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
