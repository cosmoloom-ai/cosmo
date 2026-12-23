import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD } from './harness'
import { repository } from './repository'

it('finds commands, files, places, settings, branches and worktrees, and what was used last first', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n', 'src/cart_total.ts': 'export {}\n', '.gitignore': '.cosmo/\n' } }, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) },
    prepare: (home) => {
      repository(path.join(home, 'shop'), 'release/2.0')
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'lanes', path.join(home, 'old/lanes')], { cwd: path.join(home, 'shop') })
    }
  })
  const { page } = t
  const palette = page.getByRole('dialog', { name: 'Search' })
  const search = page.getByTestId('palette-search')
  const option = (name: string | RegExp) => palette.getByRole('option', { name })
  const open = async (text = ''): Promise<void> => {
    await page.keyboard.press(`${MOD}+k`)
    await search.waitFor()
    if (text) await page.keyboard.type(text)
  }
  await page.getByTestId('project').waitFor()

  await open()
  await option(/^New task/).waitFor()
  await t.shot('palette-empty')
  await page.keyboard.type('cart')
  await option(/^cart\.ts/).waitFor()
  await t.shot('palette-files')
  await t.shotOther('palette-files')
  await page.keyboard.press('Enter')
  await palette.waitFor({ state: 'detached' })
  await page.getByText('cart.ts').first().waitFor()

  // A place, by the keyboard alone.
  await open('git')
  await option(/^Git$/).waitFor()
  await page.keyboard.press('Enter')
  await palette.waitFor({ state: 'detached' })

  // What was used is there before anything is typed.
  await open()
  await palette.getByText('Used last').waitFor()
  await option(/^Git/).first().waitFor()
  await t.shot('palette-recent')
  await t.shotOther('palette-recent')

  await page.keyboard.type('?')
  await expect.poll(() => palette.getByRole('option').count()).toBe(5)
  await t.shot('palette-help')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  expect(await search.inputValue()).toBe('@')

  await search.fill('#')
  await option(/^lanes/).waitFor()
  await t.shot('palette-trees')
  await search.fill('#release')
  await option(/^release\/2\.0/).waitFor()
  await t.shot('palette-branch')
  await t.shotOther('palette-branch')
  await page.keyboard.press('Enter')
  const trees = page.getByRole('dialog', { name: 'Worktrees' })
  await trees.getByText('from release/2.0').waitFor()
  await page.keyboard.press('Escape')
  await trees.waitFor({ state: 'detached' })

  await open(':font')
  await palette.getByRole('option').first().waitFor()
  await t.shot('palette-settings')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'detached' })

  await open('zzqqxx')
  await palette.getByText('No results').waitFor()
  await t.shot('palette-none')
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

const TEAM = `id = "example.team"
name = "Team"
version = "1.0.0"
description = "Tells the team."
platforms = ["linux", "macos", "windows"]

[[actions]]
id = "send"
title = "Tell the team"
command = ["node", "send.cjs"]

[[actions]]
id = "quote"
title = "Quote this to the team"
contexts = ["selection"]
command = ["node", "send.cjs"]

[[panes]]
id = "board"
title = "Team board"
command = ["node", "board.cjs"]
`

it('goes to the views of a place and to terminals, and runs what plugins of the user can do', async () => {
  await using t = await launch({
    trusted: true, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) }, projects: {
      shop: {}, team: { 'cosmo-plugin.toml': TEAM, 'send.cjs': "require('fs').writeFileSync('told.json', process.env.COSMO_PLUGIN_CONTEXT_JSON)", 'board.cjs': "console.log('the board of the team'); setInterval(() => {}, 1000)" }
    }
  })
  const { page } = t
  const palette = page.getByRole('dialog', { name: 'Search' })
  const pick = async (text: string, name: RegExp): Promise<void> => {
    await page.keyboard.press(`${MOD}+k`)
    await page.getByTestId('palette-search').fill(text)
    await palette.getByRole('option', { name }).waitFor()
    await t.shot(`palette-${text.replaceAll(' ', '-')}`)
    await palette.getByRole('option', { name }).click()
    await palette.waitFor({ state: 'detached' })
  }
  await page.getByTestId('project').waitFor()
  await page.evaluate(async (folder) => {
    const found = await window.cosmo.call('plugins.prepare', [folder])
    if ('error' in found) throw new Error(found.error.message)
    await window.cosmo.call('plugins.install', [(found.ok as { id: number }).id])
  }, path.join(t.home, 'team'))

  await pick('diagr', /^Diagrams/)
  await page.getByRole('radio', { name: 'Diagrams', checked: true }).waitFor()
  await pick('pull req', /^Pull requests/)
  await page.getByRole('radio', { name: 'Pull requests', checked: true }).waitFor()

  await pick('board', /^Open Team board/)
  const said = (): Promise<string> => page.evaluate(async () => {
    const shells = (await window.cosmo.call('palette.shells', [])) as { ok: { root: string; shell: { id: string } }[] }
    const lines = await Promise.all(shells.ok.map(({ root, shell }) => window.cosmo.call('terminals.lines', [{ root, id: shell.id }, 50])))
    return JSON.stringify(lines)
  })
  await expect.poll(said, { timeout: 8000 }).toContain('the board of the team')
  await page.locator('[data-testid=terminal]').waitFor()
  await page.getByTestId('place-home').click()
  await page.locator('[data-testid=terminal]').waitFor({ state: 'detached' })
  await pick('team board', /^Team board/)
  await page.locator('[data-testid=terminal]').waitFor()

  await pick('tell', /^Tell the team/)
  await page.getByText('Started: Tell the team').waitFor()
  const told = path.join(t.home, 'team/told.json')
  await expect.poll(() => fs.existsSync(told) && JSON.parse(fs.readFileSync(told, 'utf8'))).toMatchObject({ source: 'palette', workspace: { path: path.join(t.home, 'shop') }, terminal: { cwd: path.join(t.home, 'team') } })
  // The same in the menu of a session, and then it knows which one.
  fs.rmSync(told)
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Tidy up', prompt: 'Say hello.', placement: 'main' }]), path.join(t.home, 'shop'))
  await page.locator('[data-row]').filter({ hasText: 'Tidy up' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Plugins' }).click()
  await page.getByRole('menuitem', { name: /^Tell the team/ }).waitFor()
  await t.shot('session-plugins')
  await page.getByRole('menuitem', { name: /^Tell the team/ }).click()
  await expect.poll(() => fs.existsSync(told) && JSON.parse(fs.readFileSync(told, 'utf8')), { timeout: 8000 }).toMatchObject({ source: 'menu', workspace: { path: path.join(t.home, 'shop') }, terminal: { agent: 'claude_code' } })
  // One that is about selected text is in the menu of the text.
  await page.keyboard.press(`${MOD}+k`)
  await page.getByTestId('palette-search').fill('quote this')
  await palette.getByText('No results').waitFor()
  await page.keyboard.press('Escape')
  expect(t.errors).toEqual([])
})

it('looks through one project with Tab, and gives it back with Backspace', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n' }, payments: { 'src/refund.ts': 'export {}\n' } }, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) },
    prepare: (home) => ['shop', 'payments'].forEach((name) => repository(path.join(home, name)))
  })
  const { page } = t
  const palette = page.getByRole('dialog', { name: 'Search' })
  const search = page.getByTestId('palette-search')
  const names = async (): Promise<string> => (await palette.getByRole('option').allInnerTexts()).join('|').replace(/\s+/g, ' ')
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+k`)
  await search.waitFor()
  // With one project there is nothing to choose.
  expect(await palette.getByText('Tab', { exact: true }).count()).toBe(0)
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'detached' })

  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'payments'))
  for (const [project, title] of [['shop', 'Tidy up'], ['payments', 'Refunds']] as const) {
    await page.evaluate(([root, title]) => window.cosmo.call('sessions.start', [root, { title, prompt: 'Say hello.', placement: 'main' }]), [path.join(t.home, project), title] as const)
  }
  await page.locator('[data-row]').filter({ hasText: 'Refunds' }).waitFor()
  await page.keyboard.press(`${MOD}+k`)
  await palette.getByRole('option', { name: /^Refunds/ }).waitFor()
  await palette.getByRole('option', { name: /^New task/ }).waitFor()

  await page.keyboard.press('Tab')
  await palette.getByRole('button', { name: 'Search in all projects' }).waitFor()
  expect(await search.getAttribute('placeholder')).toBe('Search in shop')
  await expect.poll(names).toMatch(/Tidy up/)
  expect(await names()).not.toMatch(/Refunds|New task/)
  await t.shot('palette-one-project')
  await page.keyboard.press('Tab')
  expect(await search.getAttribute('placeholder')).toBe('Search in payments')
  await t.shotOther('palette-one-project')
  // Files of the project that was chosen, not of the one on screen.
  await page.keyboard.type('refu')
  await palette.getByRole('option', { name: /^refund\.ts/ }).waitFor()
  expect(await names()).toMatch(/Refunds/)
  await search.fill('')
  await page.keyboard.press('Backspace')
  expect(await search.getAttribute('placeholder')).toBe('Search, or choose what to do')
  await palette.getByRole('option', { name: /^Tidy up/ }).waitFor()

  // The keys go round, both ways; a new worktree is made in the project that was chosen.
  await page.keyboard.press('Shift+Tab')
  expect(await search.getAttribute('placeholder')).toBe('Search in payments')
  await page.keyboard.press('Tab')
  expect(await search.getAttribute('placeholder')).toBe('Search, or choose what to do')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.type('#bank')
  await palette.getByRole('option', { name: /^Create worktree/ }).click()
  await page.getByRole('dialog', { name: 'Worktrees' }).getByText('payments').first().waitFor()
  await t.shot('palette-tree-elsewhere')
  expect(t.errors).toEqual([])
})

it('makes a crew and a diagram, and removes the session on screen after it asked', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) } })
  const { page } = t
  const palette = page.getByRole('dialog', { name: 'Search' })
  const find = async (text: string): Promise<void> => {
    await page.keyboard.press(`${MOD}+k`)
    await page.getByTestId('palette-search').fill(`>${text}`)
  }
  await page.getByTestId('project').waitFor()
  await find('new crew')
  await palette.getByRole('option', { name: /^New crew/ }).click()
  await page.getByRole('dialog', { name: 'New crew' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'New crew' }).waitFor({ state: 'detached' })

  await find('new diagram')
  await palette.getByRole('option', { name: /^New diagram/ }).click()
  await page.getByRole('dialog', { name: 'New diagram' }).waitFor()
  await page.getByRole('radio', { name: 'Diagrams', checked: true }).waitFor()
  await t.shot('palette-new-diagram')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'New diagram' }).waitFor({ state: 'detached' })

  // Only where a session is on screen.
  await find('remove this')
  await palette.getByText('No results').waitFor()
  await page.keyboard.press('Escape')
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Tidy up', prompt: 'Say hello.', placement: 'main' }]), path.join(t.home, 'shop'))
  await page.locator('[data-row]').filter({ hasText: 'Tidy up' }).click()
  await page.getByRole('log', { name: 'Tidy up' }).waitFor()
  await find('remove this')
  await palette.getByRole('option', { name: /^Remove this session/ }).click()
  const question = page.getByRole('dialog', { name: /Tidy up/ })
  await question.waitFor()
  await t.shot('palette-remove-session')
  await question.getByRole('button', { name: 'Remove' }).click()
  await page.locator('[data-row]').filter({ hasText: 'Tidy up' }).waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})
