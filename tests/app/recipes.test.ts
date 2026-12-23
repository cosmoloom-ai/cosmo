import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call, repository, write } from './git_tools'
import { launch } from './harness'

/** Says back what it was told. */
const agent = claude(`heard(async (text) => {
  say('Told: ' + text.replace(/\\s+/g, ' ').slice(0, 200))
  await endTurn()
})`)

it('asks agents in the words the user chose, for every project or for one', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = 1\n' } }, prefs: { changes_open: true }, programs: { claude: agent },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop)
      write(shop, { 'src/cart.ts': 'export const cart = 2\n' })
      fs.writeFileSync(path.join(shop, '.git/hooks/pre-commit'), '#!/bin/sh\necho "cart.ts: the total is wrong" >&2\nexit 1\n', { mode: 0o755 })
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(8000)
  await call(t, 'sessions.start', path.join(home, 'shop'), { title: 'Look at the cart', prompt: 'Look at the cart.', placement: 'main', plain: true })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Look at the cart/ }).click()
  const panel = page.getByRole('region', { name: 'Changes' })
  await panel.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'How agents write and repair…' }).click()
  const dialog = page.getByRole('dialog', { name: 'How agents write and repair' })
  await dialog.getByRole('option', { name: 'Commit failure fixes' }).click()
  const words = dialog.getByRole('textbox', { name: 'What the agent is told' })
  await words.fill('Repair it in one line. ')
  await words.press('End')
  await dialog.getByRole('button', { name: '{basePrompt}' }).click()
  expect(await words.inputValue()).toBe('Repair it in one line. {basePrompt}')
  await t.shot('recipes')
  await t.shotOther('recipes')
  // This project's own words come first; without them those for every project hold.
  await dialog.getByRole('radio', { name: 'This project' }).click()
  await dialog.getByRole('button', { name: 'Same as every project' }).waitFor({ state: 'detached' })
  await words.fill('Shop first. {basePrompt}')
  await dialog.getByRole('radio', { name: 'Every project' }).click()
  await dialog.getByText('Projects with their own way').waitFor()
  await t.shot('recipes-own')
  const saved = (): { repos: object } => JSON.parse(fs.readFileSync(path.join(home, 'config/source-control-ai.json'), 'utf8'))
  await expect.poll(saved).toMatchObject({ global: { fixCommitFailure: { template: 'Repair it in one line. {basePrompt}' } } })
  await dialog.getByRole('radio', { name: 'This project' }).click()
  await dialog.getByRole('button', { name: 'Same as every project' }).click()
  await expect.poll(() => Object.keys(saved().repos)).toEqual([])
  await dialog.getByRole('button', { name: 'Close' }).click()

  await panel.getByRole('button', { name: 'Commit 1 file' }).click()
  await panel.getByRole('alert').getByText('the total is wrong').waitFor()
  await panel.getByRole('button', { name: /agent fix/i }).click()
  await page.getByRole('log').getByText(/Told: Repair it in one line\. .*commit/i).waitFor({ timeout: 15_000 })
  expect(t.errors).toEqual([])
})
