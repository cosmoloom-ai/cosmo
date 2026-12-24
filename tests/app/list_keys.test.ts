import path from 'node:path'
import { expect, it } from 'vitest'
import { FLOATING } from '../../src/shared/terminals'
import { claude } from './agents'
import { call } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { item, soon } from './menu_kit'

// The lists that open over the app, with the keyboard alone and with what their rows offer.

/** Reports to the user; asked for a refund, it asks first. */
const AGENT = claude(`heard(async (text) => {
  say('On it.')
  if (text.includes('refund')) await cosmo(['ask', '--wait', 'Which refunds count as final?\\n- Only succeeded\\n- All'])
  else if (!text.includes('quiet')) await cosmo(['send', 'user', 'Finished: ' + text.split('\\n')[0]])
  await endTurn()
})`)
const start = (t: TestApp, title: string, prompt: string): Promise<string> => call(t, 'sessions.start', path.join(t.home, 'shop'), { title, prompt, placement: 'main' })
const palette = async ({ page }: TestApp, words: string): Promise<void> => {
  await page.keyboard.press(`${MOD}+k`)
  await page.getByRole('combobox').fill(words)
  await page.getByRole('option').first().waitFor()
  await page.keyboard.press('Enter')
}
/** The row the keyboard is in. */
const focused = ({ page }: TestApp): Promise<string | null> => page.evaluate(() => document.activeElement?.closest('[data-row]')?.getAttribute('data-testid') ?? null)

it('goes through what runs with the arrows, and with Enter to it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  const one = await start(t, 'Cart totals', 'quiet work')
  await start(t, 'Shipping costs', 'quiet work')
  const loose = await call<string>(t, 'terminals.open', FLOATING, { folder: t.home })
  await palette(t, '>resources')
  const rows = page.getByTestId('resources').locator('[data-row]')
  await soon(() => rows.count()).toBe(3)
  const ids = await rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-testid')))
  for (const id of ids) {
    await page.keyboard.press('ArrowDown')
    expect(await focused(t)).toBe(id)
  }
  await page.keyboard.press('ArrowDown')
  expect(await focused(t)).toBe(ids.at(-1))
  for (let n = 0; n < 5; n++) await page.keyboard.press('ArrowUp')
  expect(await focused(t)).toBe(ids[0])

  // A session opens in its place, a loose terminal in its panel.
  await page.getByTestId(`use-${one}`).focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('resources').waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Message to Claude Code' }).waitFor()
  await palette(t, '>resources')
  await page.getByTestId(`use-${loose}`).focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('resources').waitFor({ state: 'detached' })
  await page.locator(`[data-shell="${loose}"], [data-testid="floating"]`).first().waitFor()
  expect(t.errors).toEqual([])
})

it('reads, archives and deletes in the Inbox with the arrows and the buttons', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await start(t, 'Cart totals', 'cart')
  await start(t, 'Shipping costs', 'shipping')
  await start(t, 'Which refunds', 'refund')
  await page.keyboard.press(`${MOD}+i`)
  const inbox = page.getByRole('dialog', { name: 'Inbox' })
  await inbox.getByRole('radio', { name: 'All' }).click()
  const rows = inbox.locator('section button')
  await expect.poll(() => rows.count(), { timeout: 20_000 }).toBe(3)
  const current = () => rows.evaluateAll((all) => all.findIndex((row) => row.getAttribute('aria-current')))
  await inbox.getByPlaceholder('Search').focus()
  await soon(current).toBe(0)
  await page.keyboard.press('ArrowDown')
  await soon(current).toBe(1)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await soon(current).toBe(2)
  await page.keyboard.press('ArrowUp')
  await soon(current).toBe(1)

  // What is archived makes room for the next one, and comes back.
  const letter = inbox.getByRole('article')
  await rows.filter({ hasText: 'Finished: cart' }).click()
  await letter.getByRole('button', { name: 'Archive', exact: true }).click()
  await soon(() => rows.count()).toBe(2)
  await inbox.getByRole('radio', { name: 'Archive' }).click()
  await rows.filter({ hasText: 'Finished: cart' }).click()
  await letter.getByRole('button', { name: 'Put back' }).click()
  await inbox.getByText('Nothing archived').waitFor()
  await inbox.getByRole('radio', { name: 'All' }).click()
  await soon(() => rows.count()).toBe(3)
  await rows.filter({ hasText: 'Finished: shipping' }).click()
  await letter.getByRole('button', { name: 'Delete', exact: true }).click()
  await soon(() => rows.filter({ hasText: 'Finished: shipping' }).count()).toBe(0)
  await inbox.getByPlaceholder('Search').fill('no such words')
  await inbox.getByText('Nothing found').waitFor()
  await page.keyboard.press('Escape')
  await soon(() => rows.count()).toBe(2)

  // What waits for an answer is neither archived nor deleted, and leads to who asked.
  await rows.filter({ hasText: 'Which refunds' }).first().click()
  expect(await letter.getByRole('button', { name: 'Delete', exact: true }).count()).toBe(0)
  await letter.getByRole('button', { name: 'Open session' }).click()
  await inbox.waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Message to Claude Code' }).waitFor()
  expect(t.errors).toEqual([])
})

it('walks through the agents and models of the picker with the arrows', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT, codex: 'process.exit()' } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.getByTestId('new-task').click()
  const launcher = page.getByTestId('launcher')
  await launcher.getByTestId('launch-model').click()
  await page.locator('[data-column]').nth(1).waitFor()
  const field = page.locator('[popover] input').last()
  const at = () => page.evaluate(() => {
    const here = document.activeElement!
    const column = here.closest('[data-column]')
    return column ? [...column.closest('[popover]')!.querySelectorAll('[data-column]')].indexOf(column) : here.tagName
  })
  await field.focus()
  await page.keyboard.press('ArrowDown')
  await soon(at).toBe(0)
  await page.keyboard.press('ArrowRight')
  await soon(at).toBe(1)
  await page.keyboard.press('ArrowLeft')
  await soon(at).toBe(0)
  await page.keyboard.press('ArrowUp')
  await soon(at).toBe('INPUT')
  await page.keyboard.press('ArrowDown')
  // A letter goes to the search.
  await page.keyboard.type('zzz')
  await soon(() => field.inputValue()).toBe('zzz')
  expect(await item(t, 'zzz').count()).toBe(0)
  expect(t.errors).toEqual([])
})
