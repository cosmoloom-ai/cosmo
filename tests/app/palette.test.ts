import { execFileSync } from 'node:child_process'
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

  // Nothing has that name: what is left is to look for it in what was said.
  await open('zzqqxx')
  await option('Find “zzqqxx” in all conversations').waitFor()
  expect(await palette.getByRole('option').count()).toBe(1)
  await t.shot('palette-chats')
  await search.fill('zq')
  await palette.getByText('No results').waitFor()
  await t.shot('palette-none')
  await page.keyboard.press('Escape')
  await palette.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('goes to the views of a place and to terminals', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} } })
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
  await pick('diagr', /^Diagrams Diagrams & Screens/)
  await page.getByRole('radio', { name: 'Diagrams', checked: true }).waitFor()
  await pick('pull req', /^Pull requests/)
  await page.getByRole('radio', { name: 'Pull requests', checked: true }).waitFor()

  const root = path.join(t.home, 'shop')
  await page.evaluate(async (root) => {
    const id = ((await window.cosmo.call('terminals.open', [root, { folder: root }])) as { ok: string }).ok
    await window.cosmo.call('terminals.rename', [root, id, 'Stock count'])
  }, root)
  await pick('stock', /^Stock count/)
  await page.locator('[data-testid=terminal]').waitFor()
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

it('makes a diagram, and removes the session on screen after it asked', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: claude(`heard(async () => { say('Done.'); await endTurn() })`) } })
  const { page } = t
  const palette = page.getByRole('dialog', { name: 'Search' })
  const find = async (text: string): Promise<void> => {
    await page.keyboard.press(`${MOD}+k`)
    await page.getByTestId('palette-search').fill(`>${text}`)
  }
  await page.getByTestId('project').waitFor()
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
