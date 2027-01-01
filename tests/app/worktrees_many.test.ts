import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { isWide, launch, MOD, type TestApp } from './harness'
import { pressOver } from './menu_kit'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
function project(home: string, trees: readonly string[]): void {
  const root = path.join(home, 'shop')
  git(root, 'init', '-qb', 'main')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'First')
  for (const tree of trees) git(root, 'worktree', 'add', '-q', '-b', tree, path.join(home, 'trees', tree))
}
const open = async ({ page }: TestApp) => {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Shift+n`)
  const window = page.getByRole('dialog', { name: 'Worktrees' })
  const row = (name: string) => window.getByTestId('tree').filter({ has: page.getByText(name, { exact: true }) })
  return { window, row }
}
const FILES = { 'a.txt': 'one\ntwo\nthree\n', '.gitignore': '.cosmo/\n' }

it('sets the status of several worktrees, silences and deletes them with one question', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { ...FILES, '.cosmo/worktree.json': JSON.stringify({ archive: [process.platform === 'win32' ? 'echo gone>>"%COSMO_ROOT_PATH%\\..\\archived.txt"' : 'echo gone >> "$COSMO_ROOT_PATH/../archived.txt"'] }) } },
    prepare(home) {
      project(home, ['cart', 'lanes', 'login', 'search'])
      fs.writeFileSync(path.join(home, 'trees/cart/new.txt'), 'only here')
    }
  })
  const { page, home } = t
  const { window, row } = await open(t)
  await row('search').waitFor({ timeout: 20_000 })
  await window.getByRole('button', { name: 'Last used' }).click()
  await page.getByRole('menuitemradio', { name: 'Name' }).click()

  await pressOver(row('cart'), row('cart').getByRole('checkbox', { name: 'Choose cart' }))
  await row('login').locator('[data-go]').click({ modifiers: ['Shift'], position: { x: 300, y: 10 } })
  await window.getByText('3 selected').waitFor()
  await t.shot('worktrees-chosen')
  await t.shotOther('worktrees-chosen')
  // Escape gives up the choice, not the window.
  await page.keyboard.press('Escape')
  await window.getByText('3 selected').waitFor({ state: 'detached' })
  for (const name of ['cart', 'lanes', 'login']) await row(name).locator('[data-go]').click({ modifiers: [MOD], position: { x: 300, y: 10 } })
  await window.getByRole('button', { name: 'Status' }).click()
  await page.getByRole('menuitemradio', { name: 'In review' }).click()
  await expect.poll(() => window.getByText('In review').count()).toBe(3)
  await window.getByRole('button', { name: 'Mute' }).click()
  await window.getByRole('button', { name: 'Unmute' }).waitFor()

  // X takes one out again, Delete asks for the rest.
  await row('lanes').locator('[data-go]').focus()
  await page.keyboard.press('x')
  await window.getByText('2 selected').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Delete')
  const question = page.getByRole('dialog', { name: 'Delete 2 worktrees?' })
  await question.getByText('new.txt').waitFor()
  expect(await question.innerText()).toMatch(/cart, login[^]*cart[^]*1 uncommitted[^]*archive script/)
  await t.shot('worktrees-delete-many')
  await t.shotOther('worktrees-delete-many')
  // What comes after the question was not agreed to: nothing goes.
  fs.writeFileSync(path.join(home, 'trees/login/late.txt'), 'just now')
  await question.getByRole('button', { name: 'Delete anyway' }).click()
  await question.getByText(/Nothing was deleted: there are new changes in login/).waitFor()
  expect(fs.existsSync(path.join(home, 'trees/cart/new.txt'))).toBe(true)
  fs.rmSync(path.join(home, 'trees/login/late.txt'))
  await question.getByRole('button', { name: 'Delete anyway' }).click()
  await page.getByText('2 worktrees deleted').waitFor({ timeout: 10_000 })
  await expect.poll(() => window.getByTestId('tree').count()).toBe(3)
  expect(fs.existsSync(path.join(home, 'trees/cart'))).toBe(false)
  expect(fs.readFileSync(path.join(home, 'archived.txt'), 'utf8').split(/\r?\n/)).toEqual(['gone', 'gone', ''])
  expect(t.errors).toEqual([])
})

it('puts worktrees into each other, folds them, and lets none be a part of its own part', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: (home) => project(home, ['cart', 'prices', 'rounding', 'search']) })
  const { page } = t
  const { window, row } = await open(t)
  await row('search').waitFor({ timeout: 20_000 })
  const put = async (name: string, host: string): Promise<void> => {
    await row(name).click({ button: 'right', position: { x: 300, y: 10 } })
    await page.getByRole('menuitem', { name: 'Make it part of' }).hover()
    await page.getByRole('menuitemradio', { name: host }).click()
  }
  const order = (): Promise<string[]> => window.getByTestId('tree').evaluateAll((rows) => rows.map((one) => `${one.style.getPropertyValue('--depth')} ${one.querySelector('b')!.textContent}`))
  await put('prices', 'cart')
  await expect.poll(async () => (await order()).includes('1 prices')).toBe(true)
  await put('rounding', 'prices')
  await expect.poll(async () => (await order()).join()).toMatch(/0 cart,1 prices,2 rounding/)
  await t.shot('worktrees-nested')
  await t.shotOther('worktrees-nested')
  await row('cart').click({ button: 'right', position: { x: 300, y: 10 } })
  await page.getByRole('menuitem', { name: 'Make it part of' }).hover()
  await page.getByRole('menuitemradio', { name: 'search' }).waitFor()
  // Those inside of it are not offered.
  expect(await page.getByRole('menuitemradio').allInnerTexts()).toEqual(['search'])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await row('cart').locator('[data-go]').focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => window.getByTestId('tree').count()).toBe(3)
  await row('cart').getByText('2 inside', { exact: true }).waitFor()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => window.getByTestId('tree').count()).toBe(5)

  await row('prices').click({ button: 'right', position: { x: 300, y: 10 } })
  await page.getByRole('menuitem', { name: 'On its own' }).click()
  await expect.poll(async () => (await order()).join()).toMatch(/0 prices,1 rounding/)
  await page.keyboard.press('Escape')
  await page.getByRole('radio', { name: 'Board' }).click()
  await page.getByTestId('tree-card').filter({ hasText: 'Part of prices' }).waitFor()
  await t.shot('board-nested')

  // In a small window there is room neither under nor over a button in the middle for a long menu: it opens beside it, whole.
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1000, 680))
  await isWide(page, 1000)
  const { row: small } = await open(t)
  const more = small('rounding').getByRole('button', { name: 'More' })
  await more.click()
  await expect.poll(() => more.evaluate((button) => {
    const menu = document.getElementById(button.getAttribute('popovertarget')!)!.getBoundingClientRect()
    return [menu.top >= 0 && menu.bottom <= innerHeight, menu.right <= button.getBoundingClientRect().left, document.documentElement.scrollTop]
  })).toEqual([true, true, 0])
  await t.shot('tree-menu-small')
  expect(t.errors).toEqual([])
})

it('tells when two agents begin to change the same lines, though nobody looks at the list', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES }, prepare: (home) => project(home, ['cart', 'search']),
    programs: { claude: claude(`heard(async (text) => { fs.writeFileSync('a.txt', 'one\\n' + path.basename(process.cwd()) + '\\nthree\\n'); say('Working on it.'); await wait(60_000) })`) }
  })
  const { page, home } = t
  await page.getByTestId('project').waitFor()
  for (const name of ['cart', 'search']) await page.evaluate(([root, cwd]) => window.cosmo.call('sessions.start', [root, { title: 'Prices', prompt: 'Go.', placement: 'main', cwd }]), [path.join(home, 'shop'), path.join(home, 'trees', name)])
  await page.getByText(/(cart and search|search and cart) change the same lines in a\.txt/).waitFor({ timeout: 30_000 })
  await t.shot('worktrees-conflict')
  expect(t.errors).toEqual([])
})

it('says what a worktree is a copy of when the project is a folder inside a repository', async () => {
  await using t = await launch({
    trusted: true, projects: { 'shop/web': { 'index.html': '<p>\n' } },
    prepare(home) {
      fs.writeFileSync(path.join(home, 'shop/a.txt'), 'a\n')
      project(home, [])
    }
  })
  const { page } = t
  const { window } = await open(t)
  await window.getByText('web is a folder of the Git repository shop').waitFor({ timeout: 20_000 })
  await t.shot('worktrees-above')
  // One made here is of the whole repository, too.
  await page.getByTestId('tree-name').fill('first')
  await page.keyboard.press('Enter')
  await window.getByTestId('tree').filter({ hasText: 'first' }).waitFor({ timeout: 20_000 })
  await t.shot('worktrees-above-made')
  await window.getByRole('button', { name: 'Open shop' }).click()
  await expect.poll(() => page.getByTestId('project').innerText()).toContain('shop')
  expect(t.errors).toEqual([])
})

it('stops nobody for a deletion that is refused, and shows what came since', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES }, prepare: (home) => project(home, ['cart']),
    programs: { claude: claude(`heard(async () => { say('Working on it.'); await wait(60_000) })`) }
  })
  const { page, home } = t
  const { row } = await open(t)
  await row('cart').waitFor({ timeout: 20_000 })
  await page.evaluate(([root, cwd]) => window.cosmo.call('sessions.start', [root, { title: 'Prices', prompt: 'Go.', placement: 'main', cwd }]), [path.join(home, 'shop'), path.join(home, 'trees/cart')])
  await row('cart').getByText(/Working/).waitFor({ timeout: 20_000 })
  await row('cart').locator('[data-go]').focus()
  await page.keyboard.press('Delete')
  const question = page.getByRole('dialog', { name: /Delete worktree/ })
  await question.getByText(/Prices/).waitFor()
  fs.writeFileSync(path.join(home, 'trees/cart/late.txt'), 'just now')
  await question.getByRole('button', { name: /^Delete/ }).click()
  await question.getByText(/Nothing was deleted: there are new changes in cart/).waitFor()
  await question.getByText(/late\.txt/).waitFor()
  expect(await question.innerText()).toContain('1 running agent here: Prices')
  await t.shot('worktrees-changed-since')
  await t.shotOther('worktrees-changed-since')
  await row('cart').getByText(/Working/).waitFor()
  expect(fs.existsSync(path.join(home, 'trees/cart/late.txt'))).toBe(true)

  // Shown now, it can go; its agent is stopped with it.
  await question.getByRole('button', { name: 'Delete anyway' }).click()
  await row('cart').waitFor({ state: 'detached', timeout: 20_000 })
  expect(fs.existsSync(path.join(home, 'trees/cart'))).toBe(false)
  expect(t.errors).toEqual([])
})
