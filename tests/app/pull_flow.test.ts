import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { asked, GH, hub, readHub } from './gh'
import { call, git, repository, write } from './git_tools'
import { launch } from './harness'

const agent = claude(`heard(async () => {
  fs.writeFileSync('src/gift.ts', 'export const gift = (value: number) => ({ price: -value })\\n')
  used('Write', { file_path: path.join(process.cwd(), 'src/gift.ts'), content: 'x' }, 'ok')
  say('Gift cards work now.')
  await endTurn()
})`)

it('leads a task in its own worktree from the files to a merged pull request and away', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = 1\n' } }, prefs: { changes_open: true }, programs: { claude: agent, gh: GH },
    prepare: (home) => {
      repository(path.join(home, 'shop'), { remote: true })
      hub(home, { pulls: [] })
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(10_000)
  const shop = path.join(home, 'shop')
  await call(t, 'sessions.start', shop, { title: 'Gift cards', prompt: 'Add gift cards.', placement: 'worktree', plain: true })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Gift cards/ }).click()
  const panel = page.getByRole('region', { name: 'Changes' })
  await panel.getByRole('button', { name: 'Commit 1 file' }).click({ timeout: 20_000 })
  await panel.getByRole('button', { name: 'Open pull request' }).click()

  const form = page.getByRole('dialog', { name: 'Open pull request' })
  const title = form.getByRole('textbox', { name: 'Title' })
  await expect.poll(() => title.inputValue()).toBe('Gift cards')
  await form.getByText(/pushed first/i).waitFor()
  await t.shot('pull-form')
  await call(t, 'settings.set', { locale: 'tr' })
  await page.getByRole('dialog', { name: 'Pull request aç' }).waitFor()
  await t.shot('pull-form-tr')
  await call(t, 'settings.set', { locale: 'en' })
  // In a narrow window the panel makes way for the talk; what was written is there when it comes back.
  await title.fill('Gift cards at last')
  const resize = (width: number) => t.app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 900), width)
  await resize(1000)
  await form.waitFor({ state: 'detached' })
  await resize(1440)
  await panel.getByRole('button', { name: 'Open pull request' }).click()
  await expect.poll(() => title.inputValue()).toBe('Gift cards at last')
  await title.fill('Gift cards')
  await form.getByRole('button', { name: 'Open pull request' }).click()
  const merge = panel.getByRole('button', { name: /^Merge #/ })
  await merge.waitFor()
  const [pull] = readHub(home).pulls as { number: number; title: string; headRefName: string; baseRefName: string; state: string }[]
  expect(pull).toMatchObject({ title: 'Gift cards', baseRefName: 'main', state: 'OPEN' })
  // It was pushed before the pull request was opened.
  expect(git(path.join(home, 'shop.git'), 'log', '-1', '--format=%s', pull!.headRefName)).toBe('Gift cards')
  await t.shot('pull-open')

  // Its checks fail while the user is elsewhere.
  const tree = git(shop, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).at(-1)!.slice(9)
  const checked = async (conclusion: string): Promise<void> => {
    hub(home, { pulls: readHub(home).pulls.map((one) => ({ ...one, statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion, detailsUrl: '' }] })) })
    await call(t, 'git.sync', { root: shop, cwd: tree }, 'push')
  }
  await page.getByRole('button', { name: 'Home' }).click()
  await checked('FAILURE')
  await page.getByText(`Checks failed on PR #${pull!.number} (1 failing)`).waitFor()
  await t.shot('pull-checks-failed')
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Gift cards/ }).click()
  await panel.getByText('1 failed', { exact: true }).waitFor()
  await checked('SUCCESS')

  await merge.click()
  await page.getByRole('menuitem', { name: /Squash/ }).click()
  await expect.poll(() => (readHub(home).pulls as { state: string }[])[0]!.state).toBe('MERGED')
  expect(asked(home).filter((line) => line.startsWith('pr merge'))).toHaveLength(1)
  await panel.getByRole('button', { name: 'Remove worktree' }).click()
  const sure = page.getByRole('dialog')
  await sure.waitFor()
  await t.shot('pull-clean')
  // Something was written into it while the question was open: nothing goes, and the question says what would.
  fs.writeFileSync(path.join(tree, 'late.md'), 'Only here\n')
  await sure.getByRole('button', { name: 'Remove worktree' }).click()
  await sure.getByText('late.md').waitFor()
  await sure.getByRole('button', { name: 'Remove anyway' }).waitFor()
  expect(fs.readFileSync(path.join(tree, 'late.md'), 'utf8')).toBe('Only here\n')
  await t.shot('pull-clean-late')
  fs.rmSync(path.join(tree, 'late.md'))
  await sure.getByRole('button', { name: /^Remove/ }).click()
  await expect.poll(() => fs.existsSync(tree), { timeout: 10_000 }).toBe(false)
  expect(git(shop, 'worktree', 'list').split('\n')).toHaveLength(1)
  expect(t.errors).toEqual([])
})

it('stands a pull request on another one, and gives a single comment to an agent', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = 1\n' } }, programs: { claude: claude(`heard(async () => {
      say('Nothing to change there.')
      await endTurn()
    })`), gh: GH },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir, { remote: true })
      git(dir, 'switch', '-qc', 'cart-total')
      write(dir, { 'src/cart.ts': 'export const cart = 2\n' })
      git(dir, 'commit', '-qam', 'Count the cart')
      git(dir, 'push', '-qu', 'origin', 'cart-total')
      hub(home)
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(10_000)
  await page.getByTestId('place-git').click()
  await page.getByRole('radio', { name: 'Pull requests' }).click()
  await page.getByRole('option', { name: 'Count what is in the cart' }).click()
  await page.getByRole('button', { name: 'Let an agent fix it' }).first().click()
  await t.shot('pull-thread-agent')
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Count what is in the cart/ }).click()
  const talk = page.getByRole('log')
  await talk.getByRole('button', { name: 'Show more' }).click()
  await talk.getByText(/Selected comment groups: 1[^]*What if the price is missing\?/).waitFor()

  // A branch on top of it: its pull request goes into that one, and says so to GitHub.
  const dir = path.join(home, 'shop')
  git(dir, 'switch', '-qc', 'cart-discount')
  write(dir, { 'src/cart.ts': 'export const cart = 3\n' })
  git(dir, 'commit', '-qam', 'Take ten percent off')
  await page.getByTestId('place-git').click()
  await page.getByRole('radio', { name: 'Changes' }).click()
  await page.getByRole('button', { name: 'Open pull request' }).click()
  const form = page.getByRole('dialog', { name: 'Open pull request' })
  await form.getByRole('button', { name: 'Choose a base branch' }).click()
  await page.getByRole('menuitemradio', { name: 'cart-total', exact: true }).click()
  await form.getByRole('checkbox', { name: /#12 Count what is in the cart/ }).waitFor()
  // Its words are those of the commits since that branch.
  await expect.poll(() => form.getByRole('textbox', { name: 'Title' }).inputValue()).toBe('Take ten percent off')
  await t.shot('pull-stacked')
  await form.getByRole('button', { name: 'Open pull request' }).click()
  await form.waitFor({ state: 'detached' })
  const made = (): Record<string, unknown> => (readHub(home).pulls as Record<string, unknown>[]).at(-1)!
  await expect.poll(() => made().stack).toEqual([12, made().number])
  expect(made()).toMatchObject({ headRefName: 'cart-discount', baseRefName: 'cart-total' })
  expect(t.errors).toEqual([])
})

it('stops a push that does not come to its end', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = 1\n' } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir, { remote: true })
      write(dir, { 'src/cart.ts': 'export const cart = 2\n' })
      git(dir, 'commit', '-qam', 'Two carts')
      fs.writeFileSync(path.join(dir, '.git/hooks/pre-push'), '#!/bin/sh\nsleep 60\n', { mode: 0o755 })
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(8000)
  await page.getByTestId('place-git').click()
  const push = page.getByRole('button', { name: 'Push 1 commit' })
  await push.click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => push.isEnabled()).toBe(true)
  expect(await page.getByRole('alert').count()).toBe(0)
  expect(git(path.join(home, 'shop.git'), 'log', '-1', '--format=%s', 'main')).toBe('Start the shop')
  fs.rmSync(path.join(home, 'shop/.git/hooks/pre-push'))
  await push.click()
  await expect.poll(() => git(path.join(home, 'shop.git'), 'log', '-1', '--format=%s', 'main')).toBe('Two carts')
  expect(t.errors).toEqual([])
})
