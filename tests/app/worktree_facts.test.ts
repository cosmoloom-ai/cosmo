import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD } from './harness'

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })

it('shows what an agent said of a worktree, links work to it, silences it and opens it in an editor', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n', '.cosmo/worktree.json': JSON.stringify({ setup: ['echo ready'] }) } },
    prepare: (home) => {
      const shop = path.join(home, 'shop')
      git(shop, 'init', '-qb', 'main')
      git(shop, 'add', '.')
      git(shop, 'commit', '-qm', 'First')
      git(shop, 'worktree', 'add', '-q', '-b', 'lanes', path.join(home, 'old', 'lanes'))
    },
    programs: {
      claude: claude(`heard(async () => { say(await cosmo(['worktree', 'set', '--worktree', path.join(process.cwd(), '../old/lanes'), '--comment', 'Colours are done, tests next', '--workspace-status', 'in-review'])); await endTurn() })`),
      zed: `fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'opened.txt'), args.join(' '))`
    }
  })
  const { page, home } = t
  await page.getByTestId('project').waitFor()
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Report', prompt: 'Say where you are.', placement: 'main' }]), path.join(home, 'shop'))
  await page.keyboard.press(`${MOD}+Shift+n`)
  const trees = page.getByRole('dialog', { name: 'Worktrees' })
  const row = trees.getByTestId('tree').filter({ hasText: 'lanes' })
  await row.getByText('Colours are done, tests next').waitFor({ timeout: 20_000 })
  await row.getByText('In review').waitFor()

  const choose = async (item: string | RegExp): Promise<void> => {
    await row.hover()
    await row.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  await choose('Linked work…')
  const links = page.getByRole('dialog', { name: 'Linked work of lanes' })
  await links.getByRole('textbox').fill('shop 7')
  await page.keyboard.press('Enter')
  await links.getByText('Paste a full GitHub').waitFor()
  await links.getByRole('textbox').fill('https://linear.app/shop/issue/SHOP-7/lane-colours')
  await page.keyboard.press('Enter')
  await links.getByText('SHOP-7', { exact: true }).waitFor()
  await links.getByRole('textbox').fill('https://github.com/acme/shop/issues/12')
  await page.keyboard.press('Enter')
  await links.getByText('acme/shop#12', { exact: true }).waitFor()
  await t.shot('worktree-links')
  await t.shotOther('worktree-links')
  await links.getByRole('button', { name: 'Remove link' }).first().click()
  await links.getByText('SHOP-7', { exact: true }).waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await row.getByRole('button', { name: '#12' }).waitFor()

  await choose('Mute notifications')
  await row.hover()
  await row.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Unmute notifications' }).waitFor()
  await t.shot('worktree-menu')
  await page.getByRole('menuitem', { name: 'Open in', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Zed' }).click()
  await expect.poll(() => fs.existsSync(path.join(home, 'opened.txt')) && fs.readFileSync(path.join(home, 'opened.txt'), 'utf8')).toMatch(/old[\\/]lanes$/)
  await row.hover()
  await row.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Status', exact: true }).hover()
  await t.shot('worktree-status')
  await page.getByRole('menuitemradio', { name: 'Done' }).click()
  await row.getByText('Done', { exact: true }).waitFor()
  await choose('Clear status and comment')
  await row.getByText('Done', { exact: true }).waitFor({ state: 'detached' })
  await t.shotOther('worktree-facts')

  // Whether the setup runs is the project's to say, and what the form of a new worktree begins with.
  const box = trees.getByRole('checkbox', { name: 'Run the setup script' })
  await expect.poll(() => box.isChecked()).toBe(true)
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+,`)
  await page.getByTestId('settings-project').click()
  await page.getByRole('radio', { name: 'Ask each time' }).click()
  await expect.poll(() => page.getByRole('radio', { name: 'Ask each time' }).getAttribute('aria-checked')).toBe('true')
  await t.shot('worktree-setup-policy')
  await t.shotOther('worktree-setup-policy')
  await expect.poll(() => fs.readFileSync(path.join(home, 'shop/.cosmo/worktrees/meta.json'), 'utf8')).toContain('"ask"')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+Shift+n`)
  await expect.poll(() => box.isChecked()).toBe(false)

  // The folder a session works in is as near as the session.
  await page.keyboard.press('Escape')
  await page.locator('[data-row]').filter({ hasText: 'Report' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Its folder' }).hover()
  await page.getByRole('menuitem', { name: 'New terminal here' }).waitFor()
  await page.getByRole('menuitem', { name: 'Open in', exact: true }).hover()
  await t.shot('session-folder')
  await t.shotOther('session-folder')
  // The window had another size for the picture: the menu under the pointer is gone.
  await page.getByRole('menuitem', { name: 'Its folder' }).hover()
  await page.getByRole('menuitem', { name: 'Open in', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Zed' }).click()
  await expect.poll(() => fs.readFileSync(path.join(home, 'opened.txt'), 'utf8')).toMatch(/[\\/]shop$/)
  expect(t.errors).toEqual([])
}, 60_000)
