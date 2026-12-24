import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'
import { item, soon } from './menu_kit'

const QUIET = claude("heard(async () => { say('Fine.'); await endTurn() })")
const NONE = 'process.exit()'
const card = ({ page }: TestApp): Promise<string | null> => page.evaluate(() => document.activeElement!.closest('[data-card]')?.getAttribute('aria-label') ?? document.activeElement!.textContent)

it('has room for many agents behind More, which the arrows reach, and lets several work', async () => {
  const programs = { claude: QUIET, codex: NONE, copilot: NONE, grok: NONE, amp: NONE, goose: NONE, aider: NONE, kimi: NONE }
  await using t = await launch({
    trusted: true, projects: { shop: {} }, programs,
    prepare: (home) => fs.writeFileSync(path.join(home, 'config/machines.json'), JSON.stringify({ version: 2, machines: [{ id: 'm1', name: 'build-box', ssh: { destination: 'ada@build-box' }, enabled: true, forwards: [] }] }))
  })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.getByTestId('new-task').click()
  const launcher = page.getByTestId('launcher')
  const who = launcher.getByRole('group', { name: 'Who works on it' })
  const more = who.getByRole('button', { name: /^\d+ more$/ })
  await more.waitFor()
  await t.shot('launcher-many')

  const cards = await who.locator('[data-card]').count()
  await who.locator('[data-card]').first().focus()
  const first = await card(t)
  await page.keyboard.press('ArrowRight')
  expect(await card(t)).not.toBe(first)
  await page.keyboard.press('ArrowLeft')
  expect(await card(t)).toBe(first)
  for (let n = 1; n < cards; n++) await page.keyboard.press('ArrowRight')
  expect(await card(t)).toMatch(/more$/)

  // One from behind More takes a card's place and is chosen.
  await page.keyboard.press('Enter')
  const behind = page.locator('[role="menuitem"]').first()
  await behind.waitFor()
  const name = (await behind.locator('span').allInnerTexts()).map((text) => text.trim()).find(Boolean)!
  await behind.click()
  const chosen = who.locator('[data-card][aria-pressed="true"]')
  await soon(() => chosen.count()).toBe(1)
  expect(await chosen.getAttribute('aria-label')).toContain(name.split('\n')[0]!)
  await who.getByRole('button', { name: 'Let Claude Code work on it too' }).click()
  await soon(() => chosen.count()).toBe(2)
  await launcher.getByRole('button', { name: /Start 2 agents/ }).waitFor()
  await who.getByRole('button', { name: /^Without (?!Claude Code)/ }).click()
  await soon(() => chosen.count()).toBe(1)

  // On another computer: the folder there is asked for.
  await launcher.getByTestId('launch-place').click()
  await item(t, 'build-box').click()
  await launcher.getByRole('textbox', { name: 'Folder on build-box' }).fill('~/shop')
  await t.shot('launcher-machine')
  await launcher.getByTestId('launch-place').click()
  await item(t, /This folder/).click()
  await launcher.getByRole('textbox', { name: 'Folder on build-box' }).waitFor({ state: 'detached' })

  await more.click()
  await item(t, 'More agents').click()
  await page.getByTestId('settings-agents').waitFor()
  expect(t.errors).toEqual([])
})
