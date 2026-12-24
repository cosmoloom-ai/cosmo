import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { choose, item, soon } from './menu_kit'
import { repository } from './repository'
import { CLAUDE as WORKER, CODEX } from './stand_ins'

// Fields of the settings that take a text: what is written there is saved, and what cannot be right is said beside it.

const CLAUDE = `
if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }`
const saved = (t: TestApp, kind: string) => (JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')) as { providers: Record<string, unknown>[] }).providers.find((one) => one.kind === kind)
const openAgents = async ({ page }: TestApp): Promise<void> => {
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').getByRole('button', { name: 'Agents', exact: true }).click()
}

it('saves how an agent is started, and says what is no variable and no port', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, programs: { claude: CLAUDE, ollama: '' } })
  const { page } = t
  await openAgents(t)
  await page.locator('[data-setting="agent.claude_code"]').click()
  const field = (name: string) => page.getByRole('textbox', { name, exact: true })
  await field('Command').fill('/opt/claude/bin/claude')
  await page.keyboard.press('Enter')
  await soon(() => saved(t, 'claude_code')?.command).toBe('/opt/claude/bin/claude')
  await field('Command').fill('')
  await page.keyboard.press('Enter')
  await soon(() => saved(t, 'claude_code')?.command).toBe('claude')
  await field('Arguments').fill('--verbose --name "two words"')
  await field('Extra models').fill('claude-next, claude-other')
  await field('Environment variables').fill('PROXY=http://127.0.0.1:1\n1BAD')
  await soon(() => saved(t, 'claude_code')).toMatchObject({ extra_args: ['--verbose', '--name', 'two words'], extra_models: ['claude-next', 'claude-other'] })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('1BAD').last().waitFor()
  await t.shot('agent-launch')
  expect(saved(t, 'claude_code')).not.toHaveProperty('env.PROXY')
  await field('Environment variables').fill('PROXY=http://127.0.0.1:1\nMODE=fast=1')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await soon(() => saved(t, 'claude_code')?.env).toEqual({ PROXY: 'http://127.0.0.1:1', MODE: 'fast=1' })

  // Until it is saved Escape takes back what was written.
  await page.getByRole('button', { name: 'Save', exact: true }).waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await page.locator('[data-setting="agent.ollama"]').click()
  const port = page.getByRole('textbox', { name: 'Port', exact: false }).first()
  const config = () => JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')) as { ollama_port?: number | null }
  await port.fill('99999')
  await page.keyboard.press('Enter')
  await page.getByText('Enter a port between 1 and 65535.').waitFor()
  await t.shot('ollama-port')
  await port.fill('11500')
  await page.keyboard.press('Enter')
  await page.getByText('Enter a port between 1 and 65535.').waitFor({ state: 'detached' })
  await soon(() => config().ollama_port ?? (saved(t, 'ollama') as { ollama_port?: number } | undefined)?.ollama_port).toBe(11500)
  await port.fill('')
  await page.keyboard.press('Enter')
  await soon(() => port.inputValue()).toBe('11434')

  // Going on with another account is only turned on after its words were read.
  await page.keyboard.press('Escape')
  const auto = page.getByRole('switch', { name: 'Go on with another account at a usage limit' })
  await auto.click()
  await page.getByRole('dialog').last().getByRole('button', { name: 'Cancel' }).click()
  await soon(() => auto.getAttribute('aria-checked')).toBe('false')
  await auto.click()
  await t.shot('auto-switch')
  await page.getByRole('dialog').last().getByRole('button', { name: 'Turn on' }).click()
  await soon(() => auto.getAttribute('aria-checked')).toBe('true')
  await auto.click()
  await soon(() => auto.getAttribute('aria-checked')).toBe('false')

  // An agent of the user's own that is not there says so and keeps what was written.
  await page.getByRole('button', { name: 'Add an agent…' }).click()
  await page.getByTestId('own-agent-name').fill('Mine')
  await page.getByTestId('own-agent-command').fill('"broken')
  await page.getByRole('button', { name: 'Add an agent', exact: true }).click()
  await page.getByText('The command has an unclosed quote').waitFor()
  await t.shot('own-agent-refused')
  expect(await page.getByTestId('own-agent-name').inputValue()).toBe('Mine')
  expect(t.errors).toEqual([])
})

it('starts a task with what the settings let its agent do, until another choice is made for it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: WORKER, codex: CODEX }, prepare: (home) => repository(path.join(home, 'shop')) })
  const { page } = t
  const window = page.getByTestId('launcher')
  const may = window.getByRole('button', { name: /^What it may do/ })
  const pick = (name: string) => window.locator(`[data-card][aria-label^="${name}, "]`).click({ position: { x: 8, y: 8 } })
  await openAgents(t)
  await page.locator('[data-setting="agent.claude_code"]').click()
  await choose(t, 'Permission', /^Plans only/)
  await soon(() => saved(t, 'claude_code')?.default_permission).toBe('plan')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await page.keyboard.press(`${MOD}+n`)
  await pick('Claude Code')
  await soon(() => may.innerText()).toBe('Plans only')
  await pick('Codex')
  await soon(() => may.innerText()).toBe('Asks when risky')
  await may.click()
  await item(t, /^Never asks/).click()
  await window.getByTestId('brief').fill('Look around')
  await window.getByTestId('start').click()
  await window.waitFor({ state: 'detached' })
  await page.getByRole('main').getByRole('button', { name: /^What it may do/ }).getByText('Never asks').waitFor()

  // The last choice is there for the agents the settings say nothing of.
  await page.keyboard.press(`${MOD}+n`)
  await soon(() => may.innerText()).toBe('Never asks')
  await pick('Claude Code')
  await soon(() => may.innerText()).toBe('Plans only')
  await t.shot('launcher-may')
  expect(t.errors).toEqual([])
})
