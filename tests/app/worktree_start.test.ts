import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, MOD } from './harness'
import { repository } from './repository'

it('a new worktree shows its setup at work, then opens its terminals, each once', async () => {
  await using t = await launch({
    trusted: true, unixShell: true, projects: {
      shop: {
        '.gitignore': '.cosmo/\n',
        // In the words of every system's shell: on Windows each line is run on its own.
        'cosmo.yaml': "scripts:\n  setup: |\n    echo Fetching packages\n    node setup.cjs\ndefaultTabs:\n  - title: Server\n    command: cat setup.txt > served.txt\n    color: '#3b82f6'\n  - title: Notes\n",
        'setup.cjs': `
const fs = require('fs')
const wait = setInterval(() => {
  if (!fs.existsSync('go')) return console.log('Still fetching')
  clearInterval(wait)
  fs.writeFileSync('setup.txt', 'ready\\n')
}, 300)`
      }
    },
    prepare: (home) => repository(path.join(home, 'shop'))
  })
  const { page, home } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Shift+n`)
  const trees = page.getByRole('dialog', { name: 'Worktrees' })
  await trees.getByTestId('tree-name').fill('lanes')
  await page.keyboard.press('Enter')
  await trees.getByTestId('tree-job').getByText('Still fetching').waitFor({ timeout: 15_000 })
  await t.shot('worktree-setup')
  await t.shotOther('worktree-setup')

  const base = path.join(home, '.cosmo/worktrees')
  const folder = path.join(base, fs.readdirSync(base)[0]!, 'lanes')
  fs.writeFileSync(path.join(folder, 'go'), '')
  await expect.poll(() => fs.existsSync(path.join(folder, 'served.txt')) && fs.readFileSync(path.join(folder, 'served.txt'), 'utf8'), { timeout: 20_000 }).toBe('ready\n')
  await trees.getByTestId('tree-job').waitFor({ state: 'detached' })
  // The user stays where they are.
  expect(await trees.isVisible()).toBe(true)
  await page.keyboard.press('Escape')
  await page.getByRole('navigation').getByRole('button', { name: 'Terminals' }).click()
  const tabs = page.getByRole('tab')
  await expect.poll(() => tabs.allInnerTexts()).toEqual(['Server', 'Notes'])
  expect(await tabs.first().getAttribute('data-color')).toBe('blue')
  await t.shot('worktree-terminals')
  expect(t.errors).toEqual([])
}, 90_000)
