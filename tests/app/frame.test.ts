import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch } from './harness'

it('loses only the view that fails, and shows it again when asked', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } } })
  const { page } = t
  const place = (name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
  await place('Home')
  // Nothing in the app fails on purpose: the page takes a function away that lists are sorted with.
  const spoil = (on: boolean) => page.evaluate((on) => {
    const kept = window as unknown as { map?: typeof Array.prototype.map }
    kept.map ??= Array.prototype.map
    Array.prototype.map = on ? function (this: unknown[], ...args: Parameters<typeof kept.map>) {
      if (new Error().stack?.includes('design')) throw new Error('spoiled')
      return kept.map!.apply(this, args)
    } as typeof Array.prototype.map : kept.map
  }, on)
  await spoil(true)
  await place('Diagrams & Screens')
  await page.getByText('This view stopped working').waitFor()
  await t.shot('failed-view')
  // The sidebar and the other places go on.
  await place('Terminals')
  await page.getByText('This view stopped working').waitFor({ state: 'detached' })
  await place('Diagrams & Screens')
  await page.getByText('This view stopped working').waitFor()
  await spoil(false)
  await page.getByRole('button', { name: 'Show it again' }).click()
  await page.getByText('This view stopped working').waitFor({ state: 'detached' })
  const logs = fs.readdirSync(t.home, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.log')).map((name) => fs.readFileSync(path.join(t.home, name), 'utf8')).join('\n')
  expect(logs).toContain('the view design failed: Error: spoiled')
}, 60_000)

it('tells once after an update what is new', async () => {
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string }
  const notes = (home: string): string => path.join(home, 'config/release-notes.json')
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n' } },
    prepare: (home) => fs.writeFileSync(notes(home), JSON.stringify({ version, notes: '## Diagrams\n\nAsk for one in the chat.', show_on_startup: true }))
  })
  const { page } = t
  await page.getByText(`Cosmo was updated to ${version}`).waitFor()
  // Nothing under the pointer counts as clicked in its first moments.
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: "What's new" }).click()
  await page.getByRole('dialog').getByText('Ask for one in the chat.').waitFor()
  await t.shot('whats-new')
  await expect.poll(() => (JSON.parse(fs.readFileSync(notes(t.home), 'utf8')) as { show_on_startup: boolean }).show_on_startup).toBe(false)
  expect(t.errors).toEqual([])
}, 40_000)
