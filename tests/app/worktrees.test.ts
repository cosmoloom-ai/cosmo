import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD } from './harness'
import { repository } from './repository'

const git = (folder: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: folder, encoding: 'utf8' })

it('makes, finds, tidies up and deletes worktrees, and never loses work silently', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n', 'docs/a.md': 'a\n', '.gitignore': '.cosmo/\n' } }, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) },
    prepare: (home) => {
      const shop = path.join(home, 'shop')
      repository(shop, 'release')
      const old = path.join(home, 'old/merged')
      git(shop, 'worktree', 'add', '-q', '-b', 'old-idea', old)
    }
  })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await page.getByTestId('project').click()
  await page.getByRole('menuitem', { name: 'Worktrees' }).click()
  const window = page.getByRole('dialog', { name: 'Worktrees' })
  const row = (name: string) => window.getByTestId('tree').filter({ hasText: name })
  await row('old-idea').waitFor()
  await window.getByTestId('tree-name').fill('Fix lane colours :rock')
  await window.getByRole('button', { name: /rocket/ }).click()
  await window.getByText('Branch fix-lane-colours-rocket').waitFor()
  await t.shot('worktrees-new')
  await page.keyboard.press('Enter')
  await row('Fix lane colours').getByText('No changes').waitFor({ timeout: 15_000 })
  const made = git(shop, 'worktree', 'list', '--porcelain').split('\n').find((line) => line.startsWith('worktree') && line.includes('fix-lane-colours'))!.slice('worktree '.length)

  fs.writeFileSync(path.join(made, 'new.ts'), 'export const a = 1\n')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+Shift+n`)
  await row('Fix lane colours').getByText('1 changed file').waitFor()
  await expect.poll(() => row('Fix lane colours').getByText(/\d+ (kB|MB)/).count()).toBe(1)
  await t.shot('worktrees-list')
  await t.shotOther('worktrees-list')

  // Deleting says what is lost first.
  await row('Fix lane colours').hover()
  await row('Fix lane colours').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete…' }).click()
  const ask = page.getByRole('dialog', { name: /Delete worktree/ })
  await ask.getByText(/1 uncommitted change.*new\.ts/).waitFor()
  await t.shot('worktrees-delete')
  await t.shotOther('worktrees-delete')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  expect(fs.existsSync(path.join(made, 'new.ts'))).toBe(true)

  // Only some folders.
  await row('old-idea').hover()
  await row('old-idea').getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: /Folders to check out/ }).click()
  await page.getByRole('textbox', { name: 'Folders' }).fill('src')
  await t.shot('worktrees-sparse')
  await t.shotOther('worktrees-sparse')
  await page.getByRole('button', { name: 'Check out these' }).click()
  await row('old-idea').waitFor()
  expect(fs.existsSync(path.join(home, 'old/merged/docs'))).toBe(false)

  await window.getByRole('button', { name: 'Clean up…' }).click()
  const cleanup = page.getByRole('dialog', { name: 'Workspace cleanup' })
  await cleanup.getByText('None of them would be deleted now').waitFor()
  await t.shot('worktrees-cleanup')
  await cleanup.getByRole('switch', { name: 'No changes' }).click()
  await cleanup.getByText(/Waiting \d+ of 3 days/).first().waitFor()
  await t.shot('worktrees-cleanup-rule')
  await t.shotOther('worktrees-cleanup-rule')
  await cleanup.getByRole('button', { name: 'All worktrees' }).click()

  await row('old-idea').hover()
  await page.keyboard.press(`${MOD}+Shift+Backspace`)
  await page.getByRole('dialog', { name: /Delete worktree/ }).getByRole('button', { name: 'Delete', exact: true }).click()
  await row('old-idea').waitFor({ state: 'detached' })
  expect(git(shop, 'branch', '--list', 'old-idea')).toBe('')
  expect(t.errors).toEqual([])
})
