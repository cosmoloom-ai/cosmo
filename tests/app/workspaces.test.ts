import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, MOD, shownFolder } from './harness'

const saved = (home: string) => JSON.parse(fs.readFileSync(path.join(home, 'config/app.json'), 'utf8'))

it('opens a project, asks once whether to trust it, and shows its places', async () => {
  await using t = await launch({ projects: { shop: { 'cosmo.yaml': 'scripts:\n  setup: npm ci --ignore-scripts\n', '.git/HEAD': 'ref: refs/heads/main\n' } } })
  const { page } = t
  const question = page.locator('dialog[data-question]')
  await question.waitFor()
  await t.shot('trust')
  expect(await question.innerText()).toMatch(/Trust shop\?[^]*npm ci --ignore-scripts/)
  expect(await question.innerText()).toContain(shownFolder(t, 'shop'))
  // It came by itself: a key meant for something else must not trust the project.
  await page.keyboard.press('Enter')
  await question.waitFor({ state: 'detached' })
  await page.getByText('Not trusted').waitFor()
  await t.shot('untrusted')

  await page.getByRole('button', { name: 'Trust…' }).click()
  await question.getByRole('button', { name: 'Trust project' }).click()
  await page.getByText('Not trusted').waitFor({ state: 'detached' })
  expect(JSON.parse(fs.readFileSync(path.join(t.home, 'config/workspace-trust.json'), 'utf8'))).toMatchObject({ trusted: [path.join(t.home, 'shop')] })
  await t.shot('home')

  await page.getByTestId('place-git').click()
  expect(await page.locator('main h1').innerText()).toBe('Git')
  const mode = () => page.evaluate(() => document.documentElement.dataset.mode)
  expect(await mode()).toBe('dark')
  await page.keyboard.press('Control+Shift+L')
  await expect.poll(mode).toBe('light')
  await t.shot('light')
  expect(JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')).theme).toBe('light')
  expect(t.errors).toEqual([])
})

it('keeps the projects that were open, in their order, and the one that was on screen', async () => {
  const names = ['one', 'two', 'three']
  await using t = await launch({ config: { trust_workspaces: false }, projects: { one: {}, two: {}, three: {} } })
  const { page, home } = t
  const project = page.getByTestId('project')
  await project.waitFor()
  await page.evaluate((folders) => (window as unknown as { cosmo: { call(name: string, args: unknown[]): Promise<unknown> } }).cosmo.call('workspaces.open', [folders[0]]).then(() => (window as unknown as { cosmo: { call(name: string, args: unknown[]): Promise<unknown> } }).cosmo.call('workspaces.open', [folders[1]])), ['two', 'three'].map((name) => path.join(home, name)))
  await project.click()
  expect(await page.getByRole('menuitemradio').allInnerTexts()).toHaveLength(3)
  await t.shot('switcher')
  await page.keyboard.press('Escape')

  await page.keyboard.press(`${MOD}+2`)
  await expect.poll(() => project.innerText()).toContain('two')
  await expect.poll(() => saved(home)).toMatchObject({ open_workspaces: names.map((name) => path.join(home, name)), active_workspace: path.join(home, 'two') })

  // Closing one puts its neighbour on screen; the folder is in the menu for the next time.
  await project.click()
  await page.getByRole('menuitem', { name: 'Close two' }).click()
  await expect.poll(() => project.innerText()).toContain('three')
  await project.click()
  await page.getByRole('menuitem', { name: shownFolder(t, 'two') }).click()
  await expect.poll(() => project.innerText()).toContain('two')
  expect(t.errors).toEqual([])
})

it('says what it cannot open, and opens the rest', async () => {
  await using t = await launch({ config: { theme: 'dark', locale: 'tr', trust_workspaces: false }, prefs: { open_workspaces: ['/no/such/folder'], sound: 'loud' }, projects: { shop: {} } })
  const { page } = t
  await page.getByText('/no/such/folder bulunamadı').waitFor()
  await page.getByText('app.json: sound').waitFor()
  await page.getByText('Yeni görev').first().waitFor()
  await t.shot('turkish')
  expect(t.errors).toEqual([])
})

/** A folder every computer has. */
const SYSTEM = process.platform === 'win32' ? process.env.SystemRoot! : '/usr'

/** Claude worked in these folders of the home folder, the first one last. */
const worked = (home: string, ...names: string[]): void => names.forEach((name, i) => {
  const [cwd, file] = [path.join(home, name), path.join(home, '.claude/projects', name.replaceAll('/', '-'), 's.jsonl')]
  for (const dir of [cwd, path.dirname(file)]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'Do it' } })}\n`)
  fs.utimesSync(file, Date.now() / 1000 - i * 3600, Date.now() / 1000 - i * 3600)
})

it('starts with a welcome when nothing is open: the projects opened before, and those where agents worked', async () => {
  await using t = await launch({ config: { recent: [SYSTEM, '/no/such/folder'] }, prefs: { open_workspaces: [] }, prepare: (home) => worked(home, 'code/shop', 'code/payments') })
  const { page, home } = t
  await page.getByTestId('open-folder').waitFor()
  const before = page.getByRole('region', { name: 'Opened before' }).getByRole('button')
  const agents = page.getByRole('region', { name: 'Where your agents worked before' }).getByRole('button')
  await agents.first().waitFor()
  expect(await before.allInnerTexts()).toEqual([expect.stringContaining(SYSTEM)])
  expect(await agents.allInnerTexts()).toEqual([expect.stringContaining(shownFolder(t, 'code/shop')), expect.stringContaining(shownFolder(t, 'code/payments'))])
  await t.shot('welcome')
  await t.shotOther('welcome')

  await agents.first().click()
  await page.getByTestId('project').getByText('shop').waitFor()
  await expect.poll(() => (JSON.parse(fs.readFileSync(path.join(home, 'config/config.json'), 'utf8')) as { recent: string[] }).recent[0]).toBe(path.join(home, 'code/shop'))
  expect(t.errors).toEqual([])
})

it('keeps the welcome whole with many projects in the smallest window', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `code/a-project-with-quite-a-long-name-for-a-list-${i}`)
  await using t = await launch({ config: { locale: 'tr', recent: [SYSTEM, path.join(SYSTEM, process.platform === 'win32' ? 'System32' : 'lib')] }, prefs: { open_workspaces: [] }, size: [1000, 680], prepare: (home) => worked(home, ...names) })
  const { page } = t
  const agents = page.getByRole('region', { name: 'Ajanlarınızın daha önce çalıştığı yerler' }).getByRole('button')
  await agents.first().waitFor()
  expect(await agents.count()).toBe(6)
  await t.shot('welcome-many')
  await agents.last().scrollIntoViewIfNeeded()
  const [row, height] = [(await agents.last().boundingBox())!, await page.evaluate(() => innerHeight)]
  expect(row.y + row.height).toBeLessThanOrEqual(height)
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0)
  expect(t.errors).toEqual([])
})
