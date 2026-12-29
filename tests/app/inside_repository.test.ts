import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD } from './harness'
import { repository } from './repository'

it('a project that is a folder of a larger repository has its git, and tasks work in that folder of their own worktree', async () => {
  await using t = await launch({
    trusted: true, projects: { 'mono/packages/web': { 'page.ts': 'export {}\n' } }, prepare: (home) => {
      fs.writeFileSync(path.join(home, 'mono/README.md'), 'All of it\n')
      repository(path.join(home, 'mono'))
    },
    programs: { claude: claude(`heard(async () => { fs.writeFileSync('banner.ts', 'export const banner = 1\\n'); say('In ' + process.cwd()); await endTurn() })`) }
  })
  const { page, home } = t
  const mono = path.join(home, 'mono')
  await page.getByTestId('project').waitFor()
  await page.getByTestId('new-task').click()
  const launcher = page.getByTestId('launcher')
  await launcher.getByRole('button', { name: /^Claude Code, [^.]*$/ }).waitFor()
  await launcher.getByTestId('brief').fill('Add a banner.')
  await expect.poll(() => launcher.getByTestId('launch-place').innerText()).toBe('New worktree')
  await launcher.getByTestId('start').click()
  await page.getByRole('log').getByText(/^In /).waitFor({ timeout: 20_000 })
  const cwd = (await page.getByRole('log').getByText(/^In /).innerText()).slice('In '.length)
  expect(path.relative(path.join(home, '.cosmo/worktrees'), cwd)).toMatch(/^[^\\/]+[\\/][^\\/]+[\\/]packages[\\/]web$/)
  expect(fs.existsSync(path.join(mono, 'packages/web/banner.ts'))).toBe(false)

  // Its change is the only one: nothing that Cosmo keeps in the project is.
  await page.getByRole('button', { name: 'Commit 1 file' }).waitFor()
  await t.shot('inside-task')
  expect(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: mono, encoding: 'utf8' })).toBe('')

  await page.keyboard.press(`${MOD}+Shift+n`)
  const trees = page.getByRole('dialog', { name: 'Worktrees' })
  await trees.getByTestId('tree').filter({ hasText: '1 changed file' }).waitFor()
  await trees.getByTestId('tree').filter({ hasText: 'Project folder' }).getByText('No changes').waitFor()
  await t.shot('inside-worktrees')
  await t.shotOther('inside-worktrees')
  await page.keyboard.press('Escape')
  await page.getByRole('navigation').getByRole('button', { name: 'Git' }).click()
  await page.getByRole('button', { name: 'Worktrees' }).waitFor()
  await t.shot('inside-git')
  expect(t.errors).toEqual([])
}, 60_000)
