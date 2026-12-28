import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD, shownFolder, type TestApp } from './harness'

const file = ({ home }: TestApp, name: string) => JSON.parse(fs.readFileSync(path.join(home, name), 'utf8'))
const row = (page: Page, name: string) => page.locator(`[data-setting="${name}"]`)

async function openSettings(page: Page, section: string): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId(`settings-${section}`).click()
}

it('records shortcuts without running them', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  const keys = () => file(t, 'config/keybindings.json').keybindings
  await openSettings(page, 'shortcuts')
  const theme = row(page, 'shortcut.theme')
  const chord = (n = 0) => theme.locator('button[aria-label^="Light or dark: "]').nth(n)
  const mode = () => page.evaluate(() => document.documentElement.dataset.mode)
  const before = await mode()

  // The keys of the settings themselves: they are recorded, the settings stay open.
  await chord().click()
  await theme.getByText('Press the keys').waitFor()
  await page.keyboard.press('g')
  await theme.getByText(/^Add /).waitFor()
  await t.shot('settings-recording')
  await page.keyboard.press(`${MOD}+Comma`)
  await theme.getByText('Also used by “Settings”').waitFor()
  await t.shot('settings-conflict')
  expect(keys()).toEqual({ 'app.theme': ['Mod+Comma'] })

  // Escape ends the recording only.
  await chord().click()
  await page.keyboard.press('Escape')
  await theme.getByText('Press the keys').waitFor({ state: 'detached' })
  await page.getByTestId('settings-search').waitFor()

  await theme.getByRole('button', { name: 'Add a shortcut: Light or dark' }).click()
  await page.keyboard.press('F9')
  await expect.poll(keys).toEqual({ 'app.theme': ['Mod+Comma', 'F9'] })
  expect(await mode()).toBe(before)
  await chord(0).hover()
  await theme.getByRole('button', { name: 'Remove the shortcut' }).first().click()
  await expect.poll(keys).toEqual({ 'app.theme': ['F9'] })
  // Now it runs, inside the settings too.
  await page.keyboard.press('F9')
  await expect.poll(mode).not.toBe(before)

  await theme.getByRole('button', { name: 'Back to the default: Light or dark' }).click()
  await expect.poll(keys).toEqual({})
  expect(t.errors).toEqual([])
})

it('keeps commands of the user, and tells what is wrong in the file', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  const at = path.join(t.home, 'config/keybindings.json')
  await openSettings(page, 'shortcuts')
  await page.getByRole('button', { name: 'Add command' }).click()
  const form = page.getByTestId('command-form')
  await form.getByLabel('Command', { exact: true }).fill('npm run lint')
  await form.getByRole('button', { name: /^Shortcut/ }).click()
  await page.keyboard.press('F7')
  await t.shot('settings-command')
  await form.getByRole('button', { name: 'Save command' }).click()
  await form.waitFor({ state: 'detached' })
  expect(file(t, 'config/keybindings.json').commands).toEqual([{ key: 'F7', command: 'npm run lint', type: 'pane' }])

  await page.getByRole('button', { name: 'Edit command' }).click()
  await form.getByLabel('Name').fill('Lint')
  await page.keyboard.press('Enter')
  await expect.poll(() => row(page, 'keys.commands').innerText()).toContain('Lint\nnpm run lint')
  await page.getByRole('button', { name: 'Remove command' }).click()
  await expect.poll(() => file(t, 'config/keybindings.json').commands).toEqual([])

  fs.writeFileSync(at, JSON.stringify({ keybindings: { 'app.theme': 'Ctrl+Nope', 'app.nothing': 'F5' } }))
  await page.getByText('unknown key `Nope`').waitFor()
  await page.getByText('unknown key `Nope`').scrollIntoViewIfNeeded()
  await t.shot('settings-broken-keys')
  await page.getByRole('button', { name: 'Reset all' }).click()
  await page.getByText('unknown key').waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('keeps what a project is given', async () => {
  await using t = await launch({ projects: { shop: { 'cosmo.yaml': 'scripts:\n  setup: npm ci --ignore-scripts\nworktree:\n  sharedDirectories:\n    - .cache\n' } }, trusted: true })
  const { page } = t
  const root = path.join(t.home, 'shop')
  await openSettings(page, 'project')
  await page.getByText(shownFolder(t, 'shop'), { exact: true }).first().waitFor()
  await row(page, 'pset.name').getByRole('textbox').fill('Web shop')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Web shop' }).waitFor()
  await row(page, 'pset.look').getByRole('textbox').fill('🛒🛒')
  await page.keyboard.press('Enter')
  await row(page, 'pset.look').getByRole('radio').nth(2).click()
  await expect.poll(() => file(t, 'config/app.json').sidebar).toMatchObject({ ws_names: { [root]: 'Web shop' }, ws_icons: { [root]: '🛒' }, ws_colors: { [root]: '#3b82f6' } })

  const vars = row(page, 'project_env.vars')
  await vars.getByRole('textbox', { name: 'Name' }).fill('PORT')
  await vars.getByRole('textbox', { name: 'Value' }).fill('3000')
  await page.keyboard.press('Enter')
  await vars.getByText('PORT', { exact: true }).waitFor()
  await vars.getByRole('textbox', { name: 'Name' }).evaluate((field) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text', 'API_URL="https://example.com"\n# note\nexport DEBUG=1\n')
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await page.getByText('2 variables added').waitFor()
  await vars.getByText('DEBUG', { exact: true }).waitFor()
  await vars.getByRole('textbox', { name: 'Name' }).fill('2BAD')
  await page.keyboard.press('Enter')
  await vars.getByRole('alert').getByText('is not a valid variable name').waitFor()

  const secrets = row(page, 'project_env.secrets')
  await secrets.getByRole('button', { name: 'Add secret' }).click()
  const form = page.getByTestId('secret-form')
  await form.getByLabel('Name').fill('STRIPE_KEY')
  await form.getByLabel('Value').fill('sk_test_do_not_show')
  await page.keyboard.press('Enter')
  await form.waitFor({ state: 'detached' })
  await secrets.getByRole('button', { name: 'Add secret' }).click()
  await form.getByRole('radio', { name: '1Password' }).or(form.getByText('1Password')).first().click()
  await form.getByLabel('Name').fill('DB_URL')
  await form.getByLabel('Reference').fill('op://dev/db/url')
  await t.shot('settings-project-secret')
  await page.keyboard.press('Enter')
  await form.waitFor({ state: 'detached' })
  await secrets.getByRole('button', { name: 'Check' }).click()
  await secrets.getByText('Ready').waitFor()
  await secrets.getByText('Failed').waitFor()
  await t.shot('settings-project-full')
  const saved = fs.readFileSync(path.join(t.home, 'config/project-env.json'), 'utf8')
  expect(saved).toContain('STRIPE_KEY')
  expect(saved).not.toContain('sk_test_do_not_show')

  // What the repository says stands there until the user writes something else.
  const setup = row(page, 'pset.setup')
  expect(await setup.getByRole('textbox').getAttribute('placeholder')).toBe('npm ci --ignore-scripts')
  await setup.getByRole('textbox').fill('cd web\nnpm ci')
  await row(page, 'pset.include').getByRole('textbox').fill('.env\n.env.local\n.env\n')
  // Leaving the page saves what was written.
  await page.getByTestId('settings-general').click()
  await expect.poll(() => fs.existsSync(path.join(root, '.cosmo/worktree.json')) && file(t, 'shop/.cosmo/worktree.json').include).toEqual(['.env', '.env.local'])
  if (process.platform !== 'win32') expect(file(t, 'shop/.cosmo/worktree.json').setup).toEqual(['set -e\ncd web\nnpm ci'])
  await page.getByTestId('settings-project').click()
  await row(page, 'pset.shared').getByText('The repository adds: .cache').waitFor()
  await row(page, 'pset.shared').scrollIntoViewIfNeeded()
  await t.shot('settings-project-worktrees')
  expect(t.errors).toEqual([])
})

it('paints the window at once in the colours that are chosen', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, config: { theme: 'dark' } })
  const { page } = t
  const color = (name: string) => page.evaluate((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(), name)
  await openSettings(page, 'appearance')
  await row(page, 'settings.dark_theme').getByRole('radio', { name: 'Harbor' }).click()
  await expect.poll(() => color('--accent')).toBe('#4fcac0')
  await row(page, 'settings.accent').getByRole('radio').nth(2).click()
  await expect.poll(() => color('--accent')).toBe('#7552e0')
  await row(page, 'settings.own_colors').getByRole('button', { name: 'Change…' }).click()
  await row(page, 'settings.own_colors').locator('[data-role="canvas"] input').fill('#102030')
  await expect.poll(() => color('--sheet')).toBe('#102030')
  await t.shot('settings-own-colors')
  await row(page, 'settings.own_colors').getByRole('button', { name: 'Reset all' }).click()
  await expect.poll(() => file(t, 'config/app.json').look).toMatchObject({ dark_theme: 'harbor', accent: '#7552e0', custom: {} })
  expect(t.errors).toEqual([])
})

it('is quiet where nothing was used, and shows the terminal as it will be', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  await openSettings(page, 'usage')
  await page.getByText('No tokens used yet').waitFor()
  await t.shot('settings-usage-empty')

  await page.getByTestId('settings-terminal').click()
  await row(page, 'tset.theme').getByRole('button', { name: 'Theme' }).click()
  await page.locator('[popover=auto]:popover-open').getByText('Dracula').first().click()
  await row(page, 'tset.font_size').getByRole('button', { name: 'More' }).click()
  await expect.poll(() => file(t, 'config/terminal.json')).toMatchObject({ theme: 'Dracula', font_size: 14 })
  await t.shot('settings-terminal-theme')
  await row(page, 'tset.shell').getByRole('button', { name: 'Shell' }).click()
  await page.locator('[popover=auto]:popover-open').getByText('Another program').click()
  await row(page, 'tset.shell').getByRole('textbox', { name: 'Shell arguments' }).fill('--rc "my file"')
  await page.keyboard.press('Enter')
  await expect.poll(() => file(t, 'config/terminal.json').shell_args).toEqual(['--rc', 'my file'])
  await row(page, 'tset.max_terminals').getByRole('textbox').fill('99999')
  await page.keyboard.press('Enter')
  await expect.poll(() => file(t, 'config/terminal.json').max_terminals).toBe(10_000)
  expect(t.errors).toEqual([])
})

it('looks at this computer, and shows what Cosmo is made of', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, size: [1000, 680] })
  const { page } = t
  await openSettings(page, 'general')
  await row(page, 'settings.doctor').getByRole('button', { name: 'Check now' }).click()
  const checks = page.getByTestId('doctor').getByRole('listitem')
  await checks.first().waitFor({ timeout: 20_000 })
  // No agent is installed here: what is wrong comes first, and says what to do.
  expect(await checks.first().getAttribute('data-level')).not.toBe('pass')
  await t.shot('settings-doctor')

  await page.getByTestId('settings-about').click()
  await row(page, 'about.licences').click()
  await page.getByRole('heading', { name: 'Licences' }).waitFor()
  await expect.poll(() => page.getByRole('main').last().innerText()).toContain('MIT')
  await t.shot('settings-licences')
  // Escape leaves the page inside the page, not the settings.
  await page.keyboard.press('Escape')
  await row(page, 'about.licences').waitFor()
  expect(t.errors).toEqual([])
})

it('keeps quick commands, and says when there is nothing to import', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  await openSettings(page, 'terminal')
  await row(page, 'tset.import').getByRole('button', { name: 'Import from' }).click()
  await page.getByRole('menuitem', { name: 'Ghostty' }).click()
  await page.getByText('Ghostty').first().waitFor()
  await t.shot('settings-import-none')
  await page.getByRole('button', { name: 'Add command' }).first().click()
  const form = page.getByTestId('quick-command-form')
  await form.getByLabel('Command', { exact: true }).fill('git status')
  await form.getByLabel('Name').fill('Status')
  await t.shot('settings-quick-command')
  await page.keyboard.press('Enter')
  await form.waitFor({ state: 'detached' })
  await expect.poll(() => file(t, 'config/terminal.json').quick_commands).toMatchObject([{ label: 'Status', command: 'git status' }])
  expect(t.errors).toEqual([])
})

it('lists every project that is trusted, and takes the trust back also where it is not open', async () => {
  await using t = await launch({ projects: { shop: {}, other: {} }, trusted: true })
  const { page } = t
  const trusted = () => (file(t, 'config/workspace-trust.json').trusted as string[]).map((folder) => path.basename(folder))
  await openSettings(page, 'project')
  const list = row(page, 'pset.trusted')
  await list.getByText(shownFolder(t, 'other'), { exact: true }).waitFor()
  await list.getByRole('button', { name: 'Stop trusting: other' }).click()
  await page.getByText('other is no longer trusted').waitFor()
  await list.getByText(shownFolder(t, 'other'), { exact: true }).waitFor({ state: 'detached' })
  expect(trusted()).toEqual(['shop'])
  await list.scrollIntoViewIfNeeded()
  await t.shot('settings-project-trusted')
  await t.shotOther('settings-project-trusted')
  // The one on screen loses it too, and says so above.
  await list.getByRole('button', { name: 'Stop trusting: shop' }).click()
  await row(page, 'pset.trust').getByRole('button', { name: 'Trust' }).waitFor()
  expect(trusted()).toEqual([])
  // Nobody asks for it again right away.
  await page.waitForTimeout(300)
  expect(await page.locator('dialog[data-question]').count()).toBe(0)
  await row(page, 'settings.trust_workspaces').click()
  await expect.poll(() => file(t, 'config/config.json').trust_workspaces).toBe(false)
  expect(t.errors).toEqual([])
})

it('tells one tip on the start page, and never again', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, prefs: { tips_seen: ['palette', 'jump', 'cli'] } })
  const { page } = t
  const tip = page.getByTestId('tip')
  await tip.waitFor()
  await t.shot('tip')
  // It waits while something is over the page.
  await page.keyboard.press(`${MOD}+Comma`)
  await tip.waitFor({ state: 'detached' })
  await page.getByTestId('settings-search').waitFor()
  await page.keyboard.press('Escape')
  await tip.getByText('Find an old session').waitFor()
  await tip.getByRole('button', { name: 'Open' }).click()
  await tip.waitFor({ state: 'detached' })
  await page.getByRole('radio', { name: 'History', checked: true }).waitFor()
  await expect.poll(() => file(t, 'config/app.json').tips_seen).toEqual(['palette', 'jump', 'cli', 'history'])
  expect(t.errors).toEqual([])
})

it('gives what stands under a setting the whole line', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  const pages = page.getByRole('dialog', { name: 'Settings' }).getByRole('navigation').getByRole('button')
  await pages.first().waitFor()
  let seen = 0
  for (let i = 0; i < await pages.count(); i++) {
    await pages.nth(i).click()
    await page.waitForTimeout(250)
    const lines = await page.locator('[data-setting] > [data-fold]').evaluateAll((folds) => folds.map((fold) => {
      const { paddingLeft, paddingRight } = getComputedStyle(fold.parentElement!)
      return { of: (fold.parentElement as HTMLElement).dataset.setting, missing: Math.round(fold.parentElement!.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - (fold as HTMLElement).offsetWidth) }
    }))
    seen += lines.length
    expect(lines.filter(({ missing }) => missing !== 0)).toEqual([])
  }
  expect(seen).toBeGreaterThan(3)
  // The themes stand side by side.
  await page.getByTestId('settings-appearance').click()
  const themes = page.getByRole('radiogroup', { name: 'Dark theme' }).getByRole('radio')
  await themes.first().waitFor()
  await t.shot('settings-themes')
  expect(new Set(await themes.evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)))).size).toBeLessThan(3)
  expect(t.errors).toEqual([])
})
