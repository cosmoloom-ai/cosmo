import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
function project(home: string, name: string, trees: readonly string[]): void {
  const root = path.join(home, name)
  git(root, 'init', '-qb', 'main')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'First')
  for (const tree of trees) git(root, 'worktree', 'add', '-q', '-b', tree, path.join(home, 'trees', name, tree))
}
const AGENT = claude(`heard(async () => {
  say(await cosmo(['worktree', 'set', '--worktree', process.cwd(), '--comment', 'Colours are done, tests next', '--workspace-status', 'in-review']))
  fs.writeFileSync('b.txt', 'b'); await endTurn()
})`)

const lane = ({ page }: TestApp, name: string) => page.getByRole('region', { name, exact: true })
const card = ({ page }: TestApp, name: string) => page.getByTestId('tree-card').filter({ has: page.getByText(name, { exact: true }) })
const openBoard = async ({ page }: TestApp): Promise<void> => {
  await page.getByTestId('project').waitFor()
  await page.getByRole('button', { name: 'Home' }).click()
  await page.getByRole('radio', { name: 'Board' }).click()
}
const saved = (t: TestApp, name: string, tree: string): unknown => {
  const all = JSON.parse(fs.readFileSync(path.join(t.home, name, '.cosmo/worktrees/meta.json'), 'utf8')) as { worktrees: Record<string, { status: string | null }> }
  return Object.entries(all.worktrees).find(([folder]) => path.basename(folder) === tree)?.[1].status
}

it('shows the worktrees of all projects by their status, and moves them with the pointer and the keyboard', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n' }, klinik: { 'a.txt': 'a\n' } }, programs: { claude: AGENT },
    prepare(home) {
      project(home, 'shop', ['lanes', 'cart', 'search'])
      project(home, 'klinik', ['login'])
    }
  })
  const { page, home } = t
  await openBoard(t)
  await lane(t, 'In progress').getByTestId('tree-card').nth(2).waitFor({ timeout: 20_000 })
  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(home, 'klinik'))
  await card(t, 'login').waitFor({ timeout: 20_000 })
  expect(await card(t, 'login').innerText()).toContain('klinik')
  await page.evaluate(([root, cwd]) => window.cosmo.call('sessions.start', [root, { title: 'Lane colours', prompt: 'Go.', placement: 'main', cwd }]), [path.join(home, 'shop'), path.join(home, 'trees/shop/lanes')])
  // What the agent says of its worktree moves its card.
  await lane(t, 'In review').getByText('Colours are done, tests next').waitFor({ timeout: 20_000 })
  expect(await card(t, 'lanes').innerText()).toContain('Lane colours')
  await t.shot('board')
  await t.shotOther('board')

  const from = (await card(t, 'cart').boundingBox())!
  const to = (await lane(t, 'Todo').boundingBox())!
  await page.mouse.move(from.x + 40, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 200, { steps: 8 })
  await t.shot('board-drag')
  // Let go with Escape: it stays where it was, and the click at the end opens nothing.
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  await page.mouse.up()
  expect(await lane(t, 'Todo').getByText('cart', { exact: true }).count()).toBe(0)
  expect(await page.locator('[data-dragged], [data-dragging]').count()).toBe(0)
  await card(t, 'cart').waitFor()

  await page.mouse.move(from.x + 40, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 200, { steps: 8 })
  await page.mouse.up()
  await lane(t, 'Todo').getByText('cart', { exact: true }).waitFor()
  await expect.poll(() => saved(t, 'shop', 'cart')).toBe('todo')

  await card(t, 'cart').focus()
  await page.keyboard.press('4')
  await lane(t, 'Done').getByText('cart', { exact: true }).waitFor()
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toContain('cart')
  await page.keyboard.press('Alt+ArrowLeft')
  await lane(t, 'In review').getByText('cart', { exact: true }).waitFor()
  await expect.poll(() => saved(t, 'shop', 'cart')).toBe('in-review')
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-column]')?.getAttribute('data-column'))).toBe('in-progress')

  // The Worktrees window says the same.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press(`${MOD}+Shift+n`)
  await page.getByRole('dialog', { name: 'Worktrees' }).getByTestId('tree').filter({ hasText: 'search' }).waitFor()
  await page.keyboard.press('Escape')

  await page.getByRole('textbox', { name: 'Search worktrees' }).fill('klinik')
  await page.getByText('1 of 4 worktrees').waitFor()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toContain('login')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'New terminal' }).first().waitFor({ timeout: 10_000 })
  expect(t.errors).toEqual([])
})

it('has statuses of the user\'s own, and asks where cards go when one is taken away', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, prepare: (home) => project(home, 'shop', ['cart', 'search']) })
  const { page } = t
  await openBoard(t)
  await card(t, 'cart').waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Statuses' }).click()
  const dialog = page.getByRole('dialog', { name: 'Statuses' })
  await dialog.getByRole('textbox', { name: 'New status' }).fill('Blocked')
  await page.keyboard.press('Enter')
  const row = dialog.getByRole('group', { name: 'Blocked' })
  await row.getByRole('button', { name: 'Icon and colour' }).click()
  await page.getByRole('radio', { name: 'Red' }).click()
  await page.getByRole('radio', { name: 'Flag' }).click()
  await t.shot('board-look')
  await page.keyboard.press('Escape')
  await row.getByRole('button', { name: 'Move up' }).click()
  await expect.poll(() => dialog.getByRole('group').evaluateAll((rows) => rows.map((one) => one.getAttribute('aria-label')))).toEqual(['Todo', 'In progress', 'In review', 'Blocked', 'Done'])
  await dialog.getByRole('group', { name: 'Todo' }).getByRole('textbox').fill('Ideas')
  await page.keyboard.press('Enter')
  await dialog.getByRole('group', { name: 'Ideas' }).waitFor()
  await t.shot('board-statuses')
  await t.shotOther('board-statuses')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  await card(t, 'cart').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Status', exact: true }).hover()
  await page.getByRole('menuitemradio', { name: 'Blocked' }).click()
  await lane(t, 'Blocked').getByText('cart', { exact: true }).waitFor()

  // The same status is in the Worktrees window.
  await page.keyboard.press(`${MOD}+Shift+n`)
  await page.getByRole('dialog', { name: 'Worktrees' }).getByTestId('tree').filter({ hasText: 'cart' }).getByText('Blocked').waitFor()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Statuses' }).click()
  await row.getByRole('button', { name: 'Remove status' }).click()
  const question = page.getByRole('dialog', { name: 'Remove “Blocked”?' })
  await question.getByText('One worktree has this status').waitFor()
  await question.getByRole('button', { name: 'Move them to' }).click()
  await page.getByRole('menuitemradio', { name: 'In review' }).click()
  await t.shot('board-remove')
  await question.getByRole('button', { name: 'Remove status' }).click()
  await row.waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await lane(t, 'In review').getByText('cart', { exact: true }).waitFor()
  await expect.poll(() => saved(t, 'shop', 'cart')).toBe('in-review')
  expect(t.errors).toEqual([])
})

it('says what to do when there is no worktree, and starts one in the lane it is asked for', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, prepare: (home) => project(home, 'shop', []) })
  const { page } = t
  await openBoard(t)
  await page.getByText('No worktrees yet').waitFor({ timeout: 20_000 })
  await t.shot('board-empty')
  await t.shotOther('board-empty')
  await page.getByRole('button', { name: 'New worktree' }).last().click()
  await page.getByTestId('tree-name').fill('first')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Worktrees' }).getByTestId('tree').filter({ hasText: 'first' }).waitFor({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  await card(t, 'first').waitFor()
  await lane(t, 'Todo').hover()
  await lane(t, 'Todo').getByRole('button', { name: 'New worktree in Todo' }).click()
  await page.getByTestId('tree-name').fill('second')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Worktrees' }).getByTestId('tree').filter({ hasText: 'second' }).waitFor({ timeout: 20_000 })
  await page.keyboard.press('Escape')
  await lane(t, 'Todo').getByText('second', { exact: true }).waitFor()
  expect(t.errors).toEqual([])
})

it('stays quick with two hundred worktrees', async () => {
  const names = Array.from({ length: 200 }, (_, n) => `tree-${n}`)
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, prepare: (home) => project(home, 'shop', names) })
  const { page } = t
  await openBoard(t)
  await card(t, 'tree-99').waitFor({ timeout: 40_000 })
  // Half of them are drawn; the rest is a click away.
  await page.getByRole('button', { name: '100 more' }).click()
  await card(t, 'tree-199').waitFor()
  const took = await page.evaluate(async () => {
    const painted = (): Promise<number> => new Promise((done) => requestAnimationFrame(() => setTimeout(() => done(performance.now()))))
    const cards = [...document.querySelectorAll<HTMLElement>('[data-task]')]
    cards[60]!.focus()
    const times: number[] = []
    for (const key of ['ArrowDown', 'ArrowUp', '1', '3', '2']) {
      const start = performance.now()
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      times.push((await painted()) - start)
      await new Promise((done) => setTimeout(done, 400))
    }
    const list = cards[0]!.parentElement!
    const start = performance.now()
    for (let n = 0; n < 20; n++) {
      list.scrollTop += 400
      await painted()
    }
    return { keys: times.map(Math.round), scroll: Math.round((performance.now() - start) / 20) }
  })
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'board-speed.txt'), JSON.stringify(took))
  await t.shot('board-many')
  expect(Math.max(...took.keys)).toBeLessThan(250)
  expect(took.scroll).toBeLessThan(60)
  expect(t.errors).toEqual([])
// Windows takes minutes to make so many.
}, 240_000)
