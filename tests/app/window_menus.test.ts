import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call, git } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { item, soon } from './menu_kit'
import { repository } from './repository'

// What the window offers beside the usual: each thing once, as a person reaches it.

/** Asks for a command, or answers and tells the user. */
const AGENT = claude(`heard(async (text) => {
  if (text.includes('coupon')) say(await permission('npm test -- cart') ? 'All 12 tests passed.' : 'I did not run them.')
  else {
    say('Done with it.')
    await cosmo(['send', 'user', 'Report of ' + text.slice(0, 12)])
  }
  await endTurn()
})`)
const start = (t: TestApp, title: string, prompt: string): Promise<string> => call(t, 'sessions.start', path.join(t.home, 'shop'), { title, prompt, placement: 'main' })
const focused = ({ page }: TestApp): Promise<string> => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? (document.activeElement as HTMLElement | null)?.innerText ?? '')
const heading = ({ page }: TestApp, name: string) => page.getByRole('main').getByRole('heading', { name })

it('goes through notifications, tasks and the Inbox with the keys', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prefs: { notices: { delay_ms: 200 } } })
  const { page } = t
  await page.getByTestId('place-code').click()
  await page.keyboard.press(`${MOD}+Alt+o`)
  await page.getByText('Nothing new').waitFor()
  const bell = page.getByTestId('bell')
  const panel = page.getByRole('dialog', { name: 'Notifications' })
  await bell.click()
  await panel.getByText('No notifications yet.').waitFor()
  await t.shot('bell-empty')
  await panel.getByRole('button', { name: 'Notification settings' }).click()
  await page.getByTestId('settings-search').waitFor()
  expect(await page.getByTestId('settings-notifications').getAttribute('aria-current')).toBeTruthy()
  await page.keyboard.press('Escape')

  await start(t, 'Rename the cart', 'Rename the module')
  await soon(() => bell.getAttribute('aria-label')).toBe('Notifications, 1 new')
  await start(t, 'Write the docs', 'Write them all')
  await soon(() => bell.getAttribute('aria-label')).toBe('Notifications, 2 new')
  await start(t, 'Discount codes', 'Add coupon codes')
  // A card with the keyboard takes the answer by its key.
  const card = page.locator('[popover="manual"] [role="status"], [popover="manual"] [role="alert"]').filter({ hasText: 'Discount codes' })
  await card.getByText('npm test -- cart').waitFor({ timeout: 20_000 })
  await page.waitForTimeout(600)
  await card.focus()
  await page.keyboard.press('y')
  await card.getByText('npm test -- cart').waitFor({ state: 'detached' })
  await soon(() => bell.getAttribute('aria-label')).toMatch(/[34] new/)

  await bell.click()
  // The last one that will come: none is on its way when they are cleared.
  await panel.getByText('All 12 tests passed.').waitFor()
  await page.keyboard.press('ArrowDown')
  await soon(() => focused(t)).toContain('Discount codes')
  await page.keyboard.press('ArrowDown')
  const second = await focused(t)
  await page.keyboard.press('ArrowUp')
  await soon(() => focused(t)).not.toBe(second)
  await panel.getByRole('listitem').last().click({ button: 'right' })
  await item(t, 'Mark read').click()
  await soon(() => panel.locator('[data-unread]').count()).toBeLessThan(await panel.getByRole('listitem').count())
  await panel.getByRole('listitem').last().focus()
  await page.keyboard.press('Enter')
  await heading(t, 'Rename the cart').waitFor()
  await bell.click()
  await panel.getByRole('button', { name: 'Clear' }).click()
  await panel.getByText('No notifications yet.').waitFor()
  await page.keyboard.press('Escape')

  // From task to task: in the list with the arrows, from anywhere with the keys for it.
  const rows = page.getByRole('navigation', { name: 'Tasks' }).locator('[data-row]')
  await rows.first().focus()
  await page.keyboard.press('ArrowDown')
  await soon(() => focused(t)).toBe(await rows.nth(1).innerText())
  await page.keyboard.press('ArrowUp')
  await soon(() => focused(t)).toBe(await rows.first().innerText())
  const title = () => page.getByRole('main').getByRole('heading').first().innerText()
  const before = await title()
  await page.keyboard.press(`${MOD}+Shift+ArrowDown`)
  await soon(title).not.toBe(before)
  await page.keyboard.press(`${MOD}+Shift+ArrowUp`)
  await soon(title).toBe(before)
  expect(t.errors).toEqual([])
}, 60_000)

it('walks through finished tasks and back, though each leaves its group when it is looked at', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  await page.getByTestId('place-code').click()
  const names = ['Rename the cart', 'Write the docs', 'Sort the prices', 'Tidy the tests']
  for (const name of names) await start(t, name, name)
  const review = page.getByRole('navigation', { name: 'Tasks' }).getByRole('region', { name: 'To review' })
  await soon(() => review.locator('[data-row]').count()).toBe(4)
  const walked: string[] = []
  const go = async (key: string): Promise<void> => {
    const before = walked.at(-1)
    await page.keyboard.press(`${MOD}+Shift+${key}`)
    const title = page.getByRole('main').getByRole('heading').first()
    await soon(() => title.innerText()).not.toBe(before)
    walked.push(await title.innerText())
    // It was seen: the list is another one now.
    await soon(() => review.getByText(walked.at(-1)!, { exact: true }).count()).toBe(0)
  }
  for (let n = 0; n < 4; n++) await go('ArrowDown')
  expect([...walked].sort()).toEqual([...names].sort())
  for (let n = 0; n < 3; n++) await go('ArrowUp')
  expect(walked.slice(4)).toEqual(walked.slice(0, 3).reverse())
  expect(t.errors).toEqual([])
})

it('has room for many agents where a task starts, and their cards are walked with the arrows', async () => {
  const names = ['claude', 'codex', 'opencode', 'cursor-agent', 'pi', 'agy', 'kimi', 'grok', 'copilot', 'amp']
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: Object.fromEntries(names.map((name) => [name, ''])) })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+n`)
  const who = page.getByRole('group', { name: 'Who works on it' })
  const more = who.getByRole('button', { name: /\d more/ })
  await more.waitFor()
  await t.shot('launcher-many')
  const cards = who.locator('[data-card]')
  await cards.first().focus()
  await page.keyboard.press('ArrowRight')
  const label = (n: number) => cards.nth(n).getAttribute('aria-label')
  expect(await label(1)).toMatch(/^Codex/)
  await soon(() => focused(t)).toBe(await label(1))
  await page.keyboard.press('ArrowDown')
  await soon(() => focused(t)).toBe(await label(4))
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await soon(() => focused(t)).toBe(await label(0))
  await more.click()
  const last = page.getByRole('menuitem').nth(-2)
  const name = (await last.innerText()).split('\n')[0]!
  await t.shot('launcher-more')
  await last.click()
  // One that was chosen stands among the cards.
  await who.getByRole('button', { name: new RegExp(`^${name},`), pressed: true }).waitFor()
  await more.click()
  await item(t, 'More agents').click()
  await page.getByTestId('settings-search').waitFor()
  expect(t.errors).toEqual([])
})

it('brings the base of new worktrees up to date, keeps lists of folders, and tidies up at once', async () => {
  const shop = (home: string): string => path.join(home, 'shop')
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/a.ts': 'a\n', 'docs/a.md': 'a\n', '.gitignore': '.cosmo/\n' } }, programs: { claude: AGENT },
    prepare: (home) => {
      repository(shop(home))
      git(home, 'clone', '-q', '--bare', shop(home), path.join(home, 'remote.git'))
      git(shop(home), 'remote', 'add', 'origin', path.join(home, 'remote.git'))
      git(shop(home), 'push', '-q', '-u', 'origin', 'main')
      git(home, 'clone', '-q', path.join(home, 'remote.git'), path.join(home, 'other'))
      fs.writeFileSync(path.join(home, 'other/src/b.ts'), 'b\n')
      git(path.join(home, 'other'), 'add', '.')
      git(path.join(home, 'other'), 'commit', '-qm', 'From elsewhere')
      git(path.join(home, 'other'), 'push', '-q')
      git(shop(home), 'fetch', '-q')
      // Commits on the base that its remote lacks, while the folder is on another branch.
      fs.writeFileSync(path.join(shop(home), 'src/mine.ts'), 'mine\n')
      git(shop(home), 'add', '.')
      git(shop(home), 'commit', '-qm', 'Only here')
      git(shop(home), 'switch', '-q', '-c', 'work')
      // Work that is merged later on.
      git(shop(home), 'worktree', 'add', '-q', '-b', 'old-idea', path.join(home, 'old/idea'))
      fs.writeFileSync(path.join(home, 'old/idea/src/c.ts'), 'c\n')
      git(path.join(home, 'old/idea'), 'add', '.')
      git(path.join(home, 'old/idea'), 'commit', '-qm', 'An idea')
      git(path.join(home, 'old/idea'), 'push', '-q', 'origin', 'old-idea')
    }
  })
  const { page, home } = t
  await page.keyboard.press(`${MOD}+Shift+n`)
  const window = page.getByRole('dialog', { name: 'Worktrees' })
  const row = (name: string) => window.getByTestId('tree').filter({ hasText: name })
  await window.getByRole('button', { name: 'Sync' }).waitFor()
  await t.shot('worktrees-behind')
  const local = (): string => git(shop(home), 'rev-parse', 'main').trim()
  const before = local()
  await window.getByRole('button', { name: 'Sync' }).click()
  await page.getByText('now matches its remote').waitFor()
  expect(local()).toBe(git(shop(home), 'rev-parse', 'origin/main').trim())
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).last().click()
  await soon(local).toBe(before)

  const folders = async (): Promise<void> => {
    await row('old-idea').hover()
    await row('old-idea').getByRole('button', { name: 'More' }).click()
    await item(t, 'Folders to check out').click()
  }
  await folders()
  const text = page.getByRole('textbox', { name: 'Folders' })
  await text.fill('src')
  await page.getByRole('textbox', { name: 'Name to keep this list by' }).fill('Only code')
  await page.getByRole('button', { name: 'Keep list' }).click()
  const kept = page.getByRole('group', { name: 'Lists you kept' })
  await kept.getByRole('button', { name: 'Only code', exact: true }).waitFor()
  await text.fill('')
  await kept.getByRole('button', { name: 'Only code', exact: true }).click()
  expect(await text.inputValue()).toBe('src')
  await t.shot('worktrees-kept-list')
  await page.getByRole('button', { name: 'Check out these' }).click()
  await soon(() => fs.existsSync(path.join(home, 'old/idea/docs'))).toBe(false)
  await folders()
  await page.getByRole('button', { name: 'Check out everything' }).click()
  await soon(() => fs.existsSync(path.join(home, 'old/idea/docs'))).toBe(true)
  await folders()
  await kept.getByRole('button', { name: 'Forget Only code' }).click()
  await kept.waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')

  git(shop(home), 'merge', '-q', '--no-ff', '--no-edit', 'old-idea')
  // As if nobody had touched it for long.
  for (const name of ['index', 'HEAD', 'logs/HEAD']) fs.utimesSync(path.join(shop(home), '.git/worktrees/idea', name), 1.76e9, 1.76e9)
  if (!(await window.count())) await page.keyboard.press(`${MOD}+Shift+n`)
  await window.getByRole('button', { name: 'Clean up…' }).click()
  const cleanup = page.getByRole('dialog', { name: 'Workspace cleanup' })
  await cleanup.getByRole('switch', { name: 'Merged' }).click()
  const ask = page.getByRole('dialog', { name: 'Turn on this cleanup rule?' })
  await ask.getByText('old-idea').waitFor()
  await t.shot('cleanup-turn-on')
  await ask.getByRole('button', { name: 'Turn on' }).click()
  await ask.waitFor({ state: 'detached' })
  await cleanup.getByRole('radio', { name: 'Not here' }).click()
  await cleanup.getByText('None of them would be deleted now').waitFor()
  await cleanup.getByRole('radio', { name: 'Used here' }).click()
  await cleanup.getByRole('button', { name: 'Run now' }).click()
  await page.getByRole('dialog', { name: 'Run the cleanup rules now?' }).getByRole('button', { name: 'Delete 1' }).click()
  await page.getByText(/Cleanup removed 1 worktree/).waitFor()
  await cleanup.getByText(/1 removed/).waitFor()
  await t.shot('cleanup-done')
  expect(fs.existsSync(path.join(home, 'old/idea'))).toBe(false)
  expect(t.errors).toEqual([])
}, 60_000)
