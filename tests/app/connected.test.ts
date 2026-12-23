import path from 'node:path'
import { expect, it } from 'vitest'
import { sessionPane } from '../../src/core/panes'
import { connectedScript } from '../core/orchestrator/connected_agent'
import { launch, MOD, type TestApp } from './harness'

const start = (t: TestApp, agent: string, title: string, prompt: string) =>
  t.page.evaluate(async ([root, agent, title, prompt]) => {
    const seat = { role: 'lead', agent, model: 'default', effort: 'default', permission: 'cli', instructions: '' }
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main', plain: true, seat }])
    if ('error' in result) throw new Error(result.error.message)
    return result.ok as string
  }, [path.join(t.home, 'shop'), agent, title, prompt] as const)

const programs = { claude: connectedScript(), codex: connectedScript(), agy: connectedScript() }
const AGENTS = [['claude_code', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity']] as const

/** What the terminal of a session shows. It is drawn, so the page has no text of it. */
const screenOf = (t: TestApp, id: string): Promise<string> => t.page.evaluate(async (key) => {
  const result = await window.cosmo.call('terminals.lines', [key, 200])
  return 'error' in result ? '' : (result.ok as string[]).join('\n')
}, { root: path.join(t.home, 'shop'), id: sessionPane(id) })

it.concurrent.each(AGENTS)('talks with %s directly: answers, questions, its terminal and back', async (agent, name) => {
  await using t = await launch({ connected: true, trusted: true, projects: { shop: {} }, programs })
  const { page } = t
  const id = await start(t, agent, 'Tidy the cart', 'hello there')
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Tidy the cart/ }).click()
  const chat = page.getByRole('log', { name: 'Tidy the cart' })
  await chat.getByText('heard hello there').waitFor({ timeout: 20_000 })

  const box = page.getByRole('textbox', { name: `Message to ${name}` })
  await box.fill('run npm test')
  await box.press('Enter')
  await page.getByText(`${name} wants to run a command`).waitFor()
  await t.shot(`connected-${agent}-asks`)
  await page.getByRole('button', { name: 'Allow Y' }).click()
  await chat.getByText('ran it').waitFor()

  await box.fill('question')
  await box.press('Enter')
  await page.getByRole('button', { name: /Blue/ }).first().click()
  await chat.getByText('you said Blue').waitFor()

  // The talk is all there is of it here. One that runs in a terminal can be connected from its menu.
  expect(await page.getByRole('radio', { name: 'Terminal' }).count()).toBe(0)
  await page.evaluate(([root, id]) => window.cosmo.call('sessions.switchWay', [{ root, id }, true]), [path.join(t.home, 'shop'), id] as const)
  await expect.poll(() => screenOf(t, id), { timeout: 15_000 }).toContain('IN TERMINAL')
  await box.waitFor()
  await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Connect directly' }).waitFor()
  await t.shot(`connected-${agent}-menu`)
  expect(t.errors).toEqual([])
})

it('says in the settings how an agent is run, and changes it', async () => {
  await using t = await launch({ connected: true, trusted: true, projects: { shop: {} }, programs })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-agents').click()
  await page.getByRole('button', { name: /^Codex/ }).click()
  const connect = page.getByRole('switch', { name: 'Connect directly' })
  expect(await connect.isChecked()).toBe(true)
  await t.shot('connected-settings')
  await connect.click()
  await page.getByText('Codex runs in its terminal, and Cosmo reads along.').waitFor()
  expect(await connect.isChecked()).toBe(false)
})
