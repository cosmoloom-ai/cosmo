import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD } from './harness'
import { repository } from './repository'

const git = (folder: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: folder, encoding: 'utf8' })
const AGENT = claude(`heard(async () => { say('Done.'); await endTurn() })`)

it('tells what a setup script said when it fails, renames, pins, and knows a folder that is gone', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.ts': 'export {}\n', '.gitignore': '.cosmo/\n', '.cosmo/worktree.json': JSON.stringify({ setup: ['echo looking for packages', 'echo no such package: left-pad >&2 && exit 3'] }) } }, programs: { claude: AGENT },
    prepare: (home) => {
      const shop = path.join(home, 'shop')
      repository(shop)
      for (const name of ['lost', 'kept']) git(shop, 'worktree', 'add', '-q', '-b', name, path.join(home, 'old', name))
      fs.writeFileSync(path.join(home, 'old/kept/b.ts'), 'export {}\n')
      git(path.join(home, 'old/kept'), 'add', '.')
      git(path.join(home, 'old/kept'), 'commit', '-qm', 'Work')
      fs.rmSync(path.join(home, 'old/lost'), { recursive: true })
    }
  })
  const { page, home } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Shift+n`)
  const window = page.getByRole('dialog', { name: 'Worktrees' })
  const row = (name: string) => window.getByTestId('tree').filter({ hasText: name })
  await row('lost').getByText('Its folder is gone').waitFor()
  await row('kept').getByText('1 ahead').waitFor()
  await window.getByRole('checkbox', { name: 'Run the setup script' }).waitFor()
  await page.keyboard.type('Cart badge')
  await page.keyboard.press('Enter')
  const failed = window.getByTestId('tree-job').filter({ hasText: 'its setup failed' })
  await failed.getByText('no such package: left-pad').waitFor({ timeout: 20_000 })
  await t.shot('worktrees-setup-failed')
  await t.shotOther('worktrees-setup-failed')
  await failed.getByRole('button').last().click()
  await failed.waitFor({ state: 'detached' })
  await row('Cart badge').waitFor()

  const choose = async (name: string, item: string | RegExp): Promise<void> => {
    await row(name).hover()
    await row(name).getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  await choose('kept', 'Rename')
  await window.getByRole('textbox', { name: 'Rename' }).fill('Kept for later')
  await page.keyboard.press('Enter')
  await row('Kept for later').waitFor()
  await choose('Kept for later', /^Pin/)
  await expect.poll(() => window.getByTestId('tree').nth(1).textContent()).toContain('Kept for later')
  expect(git(path.join(home, 'shop'), 'branch', '--list', 'kept')).toContain('kept')

  await choose('lost', 'Delete…')
  await page.getByRole('dialog', { name: /Delete worktree/ }).getByRole('button', { name: /^Delete/ }).click()
  await row('lost').waitFor({ state: 'detached' })

  // Its branch has work of its own: it stays, and that is said with a way to delete it.
  await choose('Kept for later', 'Delete…')
  await page.getByRole('dialog', { name: /Delete worktree/ }).getByRole('button', { name: /^Delete/ }).click()
  await page.getByRole('button', { name: 'Delete the branch too' }).waitFor()
  await t.shot('worktrees-branch-kept')
  expect(git(path.join(home, 'shop'), 'branch', '--list', 'kept')).toContain('kept')
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Delete the branch too' }).click()
  await expect.poll(() => git(path.join(home, 'shop'), 'branch', '--list', 'kept')).toBe('')

  // A task there: the New task window opens with that folder.
  await choose('Cart badge', 'New task here')
  await page.getByTestId('launcher').getByRole('button', { name: /^Where it runs: cart-badge/ }).waitFor()
  expect(t.errors).toEqual([])
})

it('says that a folder without git has none', async () => {
  await using t = await launch({ trusted: true, projects: { notes: { 'a.md': 'a\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await page.getByTestId('project').click()
  expect(await page.getByRole('menuitem', { name: 'Worktrees' }).count()).toBe(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+Shift+n`)
  await page.getByRole('dialog', { name: 'Worktrees' }).getByText('Agents work in this folder itself').waitFor()
  await t.shot('worktrees-no-git')
  expect(t.errors).toEqual([])
})
