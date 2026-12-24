import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { choose, item, soon } from './menu_kit'
import { writeUsage } from './records'
import { CLAUDE, CODEX } from './stand_ins'

// What the settings do beside the usual: each button once, as a person reaches it.

const file = ({ home }: TestApp, name: string) => JSON.parse(fs.readFileSync(path.join(home, name), 'utf8'))
const row = ({ page }: TestApp, name: string) => page.locator(`[data-setting="${name}"]`)
async function openSettings({ page }: TestApp, section: string): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId(`settings-${section}`).click()
}
/** A sound file of a tenth of a second, in which nothing is heard. */
function silence(): Buffer {
  const head = Buffer.alloc(44)
  const bytes = 1600
  head.write('RIFF')
  head.writeUInt32LE(36 + bytes, 4)
  head.write('WAVEfmt ', 8)
  for (const [value, size, at] of [[16, 4, 16], [1, 2, 20], [1, 2, 22], [8000, 4, 24], [16_000, 4, 28], [2, 2, 32], [16, 2, 34]] as const) head.writeUIntLE(value, at, size)
  head.write('data', 36)
  head.writeUInt32LE(bytes, 40)
  return Buffer.concat([head, Buffer.alloc(bytes)])
}
/** What the system's own window for files answers. */
const picks = ({ app }: TestApp, ...files: string[]): Promise<void> =>
  app.evaluate(({ dialog }, filePaths) => void (dialog.showOpenDialog = async () => ({ canceled: filePaths.length === 0, filePaths })), files)

it('has several accounts of an agent, and the one in use is chosen where a task starts', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, programs: { claude: CLAUDE, codex: CODEX } })
  const { page, home } = t
  await openSettings(t, 'agents')
  await page.getByRole('button', { name: /^Codex/ }).click()
  await page.getByRole('button', { name: 'Add account…' }).click()
  const ask = page.getByRole('dialog', { name: 'Add an account for Codex' })
  await ask.getByLabel('Name').fill('Work')
  await t.shot('account-add')
  await page.keyboard.press('Enter')
  await page.getByText('WXYZ-12345', { exact: true }).first().waitFor()
  fs.writeFileSync(path.join(home, 'signed-in-in-the-browser'), '')
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()
  await page.getByRole('button', { name: 'More for Work' }).click()
  await t.shot('account-menu')
  await item(t, 'Rename').click()
  await page.getByRole('dialog', { name: 'Rename' }).getByLabel('Name').fill('Office')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'More for Office' }).waitFor()
  // The first one was not signed in: it is, from here on.
  const use = page.getByRole('button', { name: 'Use', exact: true })
  await use.waitFor()
  await use.click()
  await page.getByText('In use', { exact: true }).waitFor()
  await t.shot('accounts')
  // Back on the page of all agents, whose picker offers the accounts too.
  await page.keyboard.press('Escape')
  await page.getByTestId('agent-picker').click()
  await page.locator('[data-column]').first().getByText('Codex').first().click()
  const accounts = page.getByRole('radiogroup', { name: 'Account' })
  await accounts.waitFor()
  await t.shot('accounts-picker')
  const chosen = () => accounts.getByRole('radio', { checked: true }).innerText()
  const before = await chosen()
  await accounts.getByRole('radio', { checked: false }).click()
  await soon(chosen).not.toBe(before)
  await page.keyboard.press('Escape')
  await row(t, 'agent.codex').click()
  await page.getByRole('button', { name: 'More for Office' }).click()
  await item(t, 'Remove').click()
  await page.getByRole('dialog', { name: 'Remove Office?' }).getByRole('button', { name: 'Remove account' }).click()
  await page.getByRole('button', { name: 'More for Office' }).waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('keeps an agent’s key, puts its integration in and out, and looks for agents again', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, programs: { claude: CLAUDE, pi: '' }, prepare: (home) => fs.mkdirSync(path.join(home, '.pi/agent'), { recursive: true }) })
  const { page, home } = t
  const agent = () => file(t, 'config/config.json').providers.find(({ kind }: { kind: string }) => kind === 'claude_code')
  await openSettings(t, 'agents')
  await page.getByRole('button', { name: 'Check again' }).click()
  await row(t, 'agent.claude_code').click()
  await page.getByText('No key saved').waitFor()
  await page.getByTestId('api-key').fill('sk-not-shown')
  await page.keyboard.press('Enter')
  await page.getByText('A key is saved').waitFor()
  await page.getByRole('radiogroup', { name: 'New sessions use' }).getByRole('radio', { name: 'API key' }).click()
  await page.getByText('The key is billed by the vendor').waitFor()
  await soon(() => agent().auth).toBe('api_key')
  await t.shot('agent-key')
  await page.getByRole('button', { name: 'Replace' }).click()
  await page.getByTestId('api-key').fill('sk-another')
  await page.getByRole('button', { name: 'Save key' }).click()
  await page.getByTestId('api-key').waitFor({ state: 'detached' })
  expect(fs.readFileSync(path.join(home, 'config/config.json'), 'utf8')).not.toContain('sk-')
  await page.getByRole('button', { name: 'Forget key' }).click()
  const forget = page.getByRole('dialog', { name: /^Forget the key/ })
  await forget.getByRole('button', { name: 'Forget key' }).click()
  await page.getByText('No key saved').waitFor()
  await forget.waitFor({ state: 'detached' })

  await page.keyboard.press('Escape')
  await row(t, 'agent.pi').click()
  const files = () => fs.readdirSync(path.join(home, '.pi/agent'), { recursive: true }).map(String).filter((name) => /cosmo/i.test(name))
  await page.getByRole('button', { name: 'Install', exact: true }).click()
  await page.getByText('Installed', { exact: true }).waitFor()
  expect(files()).toHaveLength(1)
  await t.shot('agent-integration')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByText('Not installed', { exact: true }).waitFor()
  expect(files()).toEqual([])
  expect(t.errors).toEqual([])
})

it('adds a well-known server, one that needs a token, and one an agent has', async () => {
  await using t = await launch({
    projects: { shop: {} }, trusted: true, programs: { claude: CLAUDE },
    prepare: (home) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { wiki: { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }))
  })
  const { page } = t
  const servers = () => file(t, 'config/mcp-servers.json').servers
  await openSettings(t, 'mcp')
  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await page.getByText("Wiki is in Cosmo's list, too").waitFor()
  expect(fs.readFileSync(path.join(t.home, '.claude.json'), 'utf8')).toContain('wiki')
  await page.getByRole('button', { name: 'Add a server…' }).click()
  await page.getByRole('textbox', { name: 'Search servers' }).fill('neon')
  await page.getByTestId('mcp-add-neon').click()
  await page.getByText('Neon was added').waitFor()
  await page.getByTestId('mcp-add-neon').waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Search servers' }).fill('github')
  await page.getByTestId('mcp-add-github').click()
  const ask = page.getByRole('dialog', { name: 'GitHub needs a token' })
  await ask.getByTestId('mcp-token').fill('ghp_not_shown')
  await t.shot('mcp-token')
  await page.keyboard.press('Enter')
  await ask.waitFor({ state: 'detached' })
  await soon(() => servers().map(({ name }: { name: string }) => name)).toEqual(['wiki', 'neon', 'github'])
  expect(JSON.stringify(servers())).not.toContain('ghp_not_shown')
  expect(t.errors).toEqual([])
})

it('takes a project’s variables from a file, changes a secret, and keeps commands in the project', async () => {
  await using t = await launch({ projects: { shop: { '.env': 'PORT=3000\nMODE="dev"\n' } }, trusted: true })
  const { page, home } = t
  await picks(t, path.join(home, 'shop/.env'))
  await openSettings(t, 'project')
  await row(t, 'project_env.vars').getByRole('button', { name: 'Import .env' }).click()
  await page.getByText('2 variables added').waitFor()
  const port = row(t, 'project_env.vars').getByRole('textbox', { name: 'PORT' })
  await port.fill('4000')
  await page.keyboard.press('Enter')
  await soon(() => fs.readFileSync(path.join(home, 'config/project-env.json'), 'utf8')).toContain('4000')
  await row(t, 'project_env.vars').getByRole('button', { name: 'Remove MODE' }).click()
  await row(t, 'project_env.vars').getByText('MODE', { exact: true }).waitFor({ state: 'detached' })

  const secrets = row(t, 'project_env.secrets')
  await secrets.getByRole('button', { name: 'Add secret' }).click()
  await page.getByTestId('secret-form').getByLabel('Name').fill('KEY')
  await page.getByTestId('secret-form').getByLabel('Value').fill('hidden')
  await page.keyboard.press('Enter')
  await secrets.getByRole('button', { name: 'Edit KEY' }).click()
  await page.getByTestId('secret-form').getByText('AWS', { exact: true }).click()
  await page.getByTestId('secret-form').getByLabel('Reference').fill('prod/key')
  await page.getByTestId('secret-form').getByLabel('Region (optional)').fill('eu-central-1')
  await page.keyboard.press('Enter')
  await secrets.getByText(/AWS · prod\/key/).waitFor()
  await secrets.getByRole('button', { name: 'Remove KEY' }).click()
  await secrets.getByText('KEY', { exact: true }).waitFor({ state: 'detached' })

  await page.getByTestId('settings-terminal').click()
  const kept = page.getByRole('group', { name: 'Quick commands of shop' }).or(page.locator('section').filter({ hasText: 'Quick commands of shop' })).last()
  await kept.getByRole('button', { name: 'Add command' }).click()
  const form = page.getByTestId('quick-command-form')
  await form.getByLabel('Command', { exact: true }).fill('npm test')
  await form.getByText('Run at once').click()
  await form.getByRole('button', { name: 'Save command' }).click()
  await kept.getByText('Only typed').waitFor()
  await t.shot('settings-project-commands')
  // In the project's own files, for everyone who works on it.
  const saved = () => fs.readdirSync(path.join(home, 'shop'), { recursive: true }).map((name) => path.join(home, 'shop', String(name)))
    .filter((name) => fs.statSync(name).isFile() && fs.readFileSync(name, 'utf8').includes('npm test'))
  await soon(() => saved().length).toBe(1)
  await kept.getByRole('button', { name: 'Edit command' }).click()
  await form.getByLabel('Name').fill('All tests')
  await page.keyboard.press('Enter')
  await kept.getByText('All tests').waitFor()
  // It is offered where a terminal is opened, and only typed there.
  await page.keyboard.press('Escape')
  await page.getByTestId('place-terminals').click()
  await page.getByRole('button', { name: 'Other ways' }).click()
  await item(t, 'All tests').click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await openSettings(t, 'terminal')
  await kept.getByRole('button', { name: 'Remove command' }).click()
  await kept.getByText('All tests').waitFor({ state: 'detached' })
  await soon(() => saved().length).toBe(0)
  expect(t.errors).toEqual([])
})

it('keeps a folder for worktrees and a sound, copies its version, and shows its first start again', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, prepare: (home) => {
    fs.mkdirSync(path.join(home, 'trees'))
    fs.writeFileSync(path.join(home, 'ding.wav'), silence())
  } })
  const { page, home } = t
  await picks(t, path.join(home, 'trees'))
  await openSettings(t, 'general')
  const folder = row(t, 'settings.worktree_folder')
  await folder.getByRole('button', { name: /^Choose/ }).click()
  await folder.getByText('~/trees').waitFor()
  await soon(() => file(t, 'config/config.json').worktree_dir).toBe(path.join(home, 'trees'))
  await folder.getByRole('button').first().click()
  await folder.getByText('~/trees').waitFor({ state: 'detached' })

  await picks(t, path.join(home, 'ding.wav'))
  await page.getByTestId('settings-notifications').click()
  const sound = row(t, 'notify.sound_done')
  await sound.getByRole('button', { name: /Choose/ }).click()
  await sound.getByText('ding.wav').waitFor()
  await t.shot('settings-sound')
  await sound.getByRole('button', { name: /built-in/ }).click()
  await sound.getByText('ding.wav').waitFor({ state: 'detached' })

  await page.getByTestId('settings-about').click()
  await page.getByRole('button', { name: 'Copy for a bug report' }).click()
  await page.getByText('Version copied').waitFor()
  expect(await t.copied()).toMatch(/^Cosmo \d/)

  // The list of pages is gone through with the keys.
  const at = () => page.locator('[data-testid^="settings-"][aria-current]').getAttribute('data-testid')
  const about = await at()
  await page.getByTestId('settings-search').focus()
  await page.keyboard.press('ArrowUp')
  await soon(at).not.toBe(about)
  await page.keyboard.press('ArrowDown')
  await soon(at).toBe(about)
  // So is the size of the window.
  const width = async (): Promise<number> => Math.round((await page.locator('dialog').last().boundingBox())!.width)
  const before = await width()
  await page.getByTestId('settings-corner').focus()
  for (let n = 0; n < 3; n++) await page.keyboard.press('ArrowLeft')
  await soon(width).toBeLessThan(before)

  await page.getByTestId('settings-general').click()
  await row(t, 'onboarding.reopen').getByRole('button').click()
  await page.getByText('Welcome to Cosmo').first().waitFor()
  expect(t.errors).toEqual([])
})

it('reads the use of a day with the keys, and brings the colours of another terminal', async () => {
  const theme = 'name: Night\naccent: "#00c2ff"\nbackground: "#101820"\nforeground: "#f0f0f0"\ndetails: darker\nterminal_colors:\n' +
    ['normal', 'bright'].map((kind) => `  ${kind}:\n${['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].map((name, i) => `    ${name}: "#${String(i).repeat(6)}"\n`).join('')}`).join('')
  await using t = await launch({ projects: { shop: {} }, trusted: true, prepare: (home) => {
    writeUsage(home, 3)
    fs.writeFileSync(path.join(home, 'night.yaml'), theme)
  } })
  const { page, home } = t
  await openSettings(t, 'usage')
  const chart = page.getByTestId('usage-chart')
  await chart.focus()
  const says = () => page.locator('figcaption').first().innerText()
  const before = await says()
  await page.keyboard.press('ArrowLeft')
  await soon(says).not.toBe(before)
  const day = await says()
  await page.keyboard.press('ArrowLeft')
  await soon(says).not.toBe(day)
  await page.keyboard.press('ArrowRight')
  await soon(says).toBe(day)
  await t.shot('settings-usage-keys')

  await picks(t, path.join(home, 'night.yaml'))
  await page.getByTestId('settings-terminal').click()
  await row(t, 'tset.import').getByRole('button', { name: 'Import from' }).click()
  await item(t, 'Theme file').click()
  await page.getByText(/theme.? imported|Now using/).waitFor()
  await choose(t, 'Theme', 'Night')
  await soon(() => file(t, 'config/terminal.json').theme).toBe('Night')
  await t.shot('settings-own-theme')
  await page.getByRole('button', { name: 'Remove Night' }).click()
  await soon(() => file(t, 'config/terminal.json').theme).toBe('')
  expect(t.errors).toEqual([])
})

it('waits with a version that is very new, and says why one could not be read', async () => {
  let answer = (): [number, string] => [200, JSON.stringify({ schema: 3, version: '99.1.0', notes: 'New.', published: new Date().toISOString(), downloads: [] })]
  const server = http.createServer((request, reply) => {
    const [status, text] = request.url === '/latest/download/latest.json' ? answer() : [404, '']
    reply.writeHead(status).end(text)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  process.env.COSMO_RELEASES_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  onTestFinished(() => {
    delete process.env.COSMO_RELEASES_URL
    server.close()
  })
  await using t = await launch({ projects: { shop: {} }, trusted: true, prefs: { updates: { mode: 'check', channel: 'stable', delay_days: 7 } } })
  await openSettings(t, 'general')
  const update = row(t, 'update.title')
  await update.getByRole('button', { name: 'Check now' }).click()
  await update.getByText('Cosmo 99.1.0 is held').waitFor()
  await t.shot('settings-update-held')
  await update.getByRole('button', { name: 'Do not wait' }).click()
  await update.getByText('Cosmo 99.1.0 is out').waitFor()
  answer = () => [200, '{ not json']
  await update.getByRole('button', { name: 'Check now' }).click()
  await update.getByText('The update failed').waitFor()
  await t.shot('settings-update-failed')
  expect(t.errors).toEqual([])
})
