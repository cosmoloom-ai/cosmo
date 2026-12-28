import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp, writeProgram } from './harness'
import { CLAUDE, CODEX, CURSOR, opencode } from './stand_ins'

const programs = { claude: CLAUDE, codex: CODEX, opencode: opencode(400), 'cursor-agent': CURSOR }
const config = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8'))
const saved = (t: TestApp, kind: string) => config(t).providers.find((agent: { kind: string }) => agent.kind === kind)

async function openAgents({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-agents').click()
  await page.getByText('On this computer', { exact: true }).waitFor()
}

test('the page of agents shows who is here, and the picker chooses the default one', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  await page.getByText('Signed in as ada@example.com').first().waitFor()
  await page.getByText('Not signed in').first().waitFor()
  await t.shot('agents-list')

  const picker = page.getByTestId('agent-picker')
  await picker.click()
  await page.getByRole('radio', { name: 'Opus 5.6' }).waitFor()
  await t.shot('agents-picker')
  await page.getByRole('radio', { name: 'Opus 5.6' }).click()
  await page.getByRole('radio', { name: 'Extra high' }).click()
  await page.getByRole('radio', { name: 'Never asks' }).click()
  await expect.poll(() => saved(t, 'claude_code')).toMatchObject({ default_model: 'claude-opus-5-6', default_effort: 'xhigh', default_permission: 'full' })
  // Another model keeps the effort only where it takes it.
  await page.getByRole('radio', { name: 'Sonnet 5.6' }).click()
  await expect.poll(() => saved(t, 'claude_code').default_effort).toBe('high')

  await page.keyboard.press('g')
  await page.keyboard.type('pt-6 mini')
  await page.getByRole('button', { name: /GPT-6 Astra Mini/ }).waitFor()
  await t.shot('agents-picker-search')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect.poll(() => config(t).default_agent).toBe('codex')
  // The model that was chosen comes along; what the other one may do without asking does not.
  expect(saved(t, 'codex')).toMatchObject({ default_model: 'gpt-6-astra-mini', default_permission: 'cli' })
  await t.shot('agents-picker-codex')
  await page.keyboard.press('Escape')
  // The keyboard is back where it was before the press on the picker.
  await expect.poll(() => page.getByTestId('settings-search').evaluate((field) => field === document.activeElement)).toBe(true)
  expect(t.errors).toEqual([])
})

test('signing in shows the code and the link, and says when it is done', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  await page.getByRole('button', { name: /^Codex/ }).click()
  await page.getByRole('button', { name: 'Sign in…' }).waitFor()
  await t.shot('agent-page')
  await page.getByRole('button', { name: 'Sign in…' }).click()
  await page.getByText('WXYZ-12345', { exact: true }).first().waitFor()
  await page.locator('.xterm-rows').getByText('one-time code').waitFor()
  await t.shot('agent-sign-in')
  await t.shotOther('agent-sign-in')
  fs.writeFileSync(path.join(t.home, 'signed-in-in-the-browser'), '')
  await page.getByText('Signed in (ChatGPT)').first().waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Check again' }).last().click()
  await t.shot('agent-signed-in')
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Sign out…' }).waitFor()
  await page.getByRole('button', { name: 'New task with it' }).click()
  await page.getByRole('dialog').getByText('Codex').first().waitFor()
  await t.shot('agent-new-task')
  expect(t.errors).toEqual([])
})

test('models and efforts are what the CLI says, in a small window and in Turkish', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, default_agent: 'codex', theme: 'light', locale: 'tr' }, programs, size: [1000, 680] })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-agents').click()
  const picker = page.getByTestId('agent-picker')
  await picker.getByText('Varsayılan · GPT-6 Astra').waitFor()
  await t.shot('agents-small')
  await picker.click()
  // The level that is used when none is chosen has its name, and one Cosmo has no word for is called what its CLI calls it.
  const efforts = page.getByRole('radiogroup', { name: 'Efor' }).getByRole('radio')
  await expect.poll(() => efforts.allTextContents()).toEqual(['Varsayılan · Orta', 'Düşük', 'Orta', 'Yüksek', 'Çok yüksek', 'Very deep'])
  await t.shot('agents-picker-small')
  await efforts.last().click()
  await expect.poll(() => saved(t, 'codex')?.default_effort).toBe('very-deep')
  const box = await page.getByRole('radiogroup', { name: 'Efor' }).evaluate((group) => group.scrollWidth <= group.clientWidth)
  expect(box).toBe(true)
  expect(t.errors).toEqual([])
})

test('an agent installed while Cosmo is open is there with its models when one comes back to the window', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  await page.getByText('Signed in as ada@example.com').first().waitFor()
  const back = (): Promise<unknown> => t.app.evaluate(({ app }) => app.emit('browser-window-focus'))
  writeProgram(path.join(t.home, 'bin'), 'grok', `
    require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      const model = { type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'grok-9', options: [{ value: 'grok-9', name: 'Grok 9' }, { value: 'grok-8', name: 'Grok 8' }] }
      const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : { sessionId: 's', configOptions: [model] }
      if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })`)
  // Not before Cosmo is through with what it asks after its start.
  await expect.poll(async () => { await back(); return saved(t, 'grok')?.listed?.models.length }, { timeout: 15_000 }).toBe(2)
  await page.getByRole('button', { name: /^Grok/ }).click()
  await page.getByText('2 models, as the agent lists them').waitFor()
  await t.shot('agent-installed-meanwhile')
  expect(await page.getByText('Effort', { exact: true }).count(), 'it names no levels').toBe(0)
  expect(t.errors).toEqual([])
})

test('an agent whose command is not there stays in the list, and goes back to the usual one', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openAgents(t)
  const row = page.locator('[data-setting="agent.claude_code"]')
  await row.click()
  // As somebody who has a function of their shell with this name.
  const command = page.getByRole('textbox', { name: 'Command', exact: true })
  await command.fill('claude-work')
  await command.press('Enter')
  await page.getByText('Claude Code was not found').waitFor()
  await page.getByRole('alert').getByText('“claude-work” not found').waitFor()
  await t.shotOther('agent-lost')
  await page.getByRole('dialog').getByRole('button', { name: 'Back' }).click()
  await row.getByText('“claude-work” not found').waitFor()
  await t.shot('agents-lost')
  await row.click()
  await page.getByRole('button', { name: 'Use “claude” again' }).click()
  await page.getByText('Claude Code was not found').waitFor({ state: 'detached' })
  expect(saved(t, 'claude_code').command).toBe('claude')
  expect(t.errors).toEqual([])
})

test('without any agent the page says how to get one', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false } })
  const { page } = t
  await openAgents(t)
  await page.getByRole('button', { name: 'Install…' }).first().waitFor()
  await t.shot('agents-none')
  await page.getByRole('button', { name: 'Install…' }).first().click()
  await page.getByRole('dialog').last().waitFor()
  await t.shot('agent-install')
  expect(t.errors).toEqual([])
})

test('the picker stays quick with very many models', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, default_agent: 'opencode' }, programs: { ...programs, opencode: opencode(1500) } })
  const { page } = t
  await openAgents(t)
  await page.getByTestId('agent-picker').click()
  await page.getByRole('radio', { name: 'Anthropic Claude Sonnet 1', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  /** From the press or the letter until the row is drawn. */
  const took = (query: string | null, row: string): Promise<number> => page.evaluate(async ([what, wanted]) => {
    const drawn = (): boolean => [...document.querySelectorAll<HTMLElement>('[role=dialog][popover]:popover-open [data-row]')].some((each) => each.textContent!.includes(wanted!) && each.checkVisibility())
    const from = performance.now()
    if (what === null) document.querySelector<HTMLElement>('[data-testid=agent-picker]')!.click()
    else {
      const field = document.querySelector<HTMLInputElement>('[role=dialog][popover] input')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, what)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    do await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
    while (!drawn() && performance.now() - from < 4000)
    return performance.now() - from
  }, [query, row] as const)
  const open = await took(null, 'Openai GPT 2')
  // Far down in the list, so it was not drawn before.
  const search = await took('gemini 1499', 'Google Gemini 1499')
  if (process.env.COSMO_SHOTS) console.log(`1500 models: opens in ${open.toFixed(0)} ms, searches in ${search.toFixed(0)} ms`)
  expect(open).toBeLessThan(150)
  expect(search).toBeLessThan(150)
  expect(t.errors).toEqual([])
})

/** Speaks the Agent Client Protocol: two models, and an answer to each message. */
const SPEAKER = `
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const say = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
  if (method === 'initialize') return say({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  if (method === 'session/new') return say({ id, result: { sessionId: 's', configOptions: [{ type: 'select', id: 'model', category: 'model', name: 'Model', currentValue: 'tiny', options: [{ value: 'tiny', name: 'Tiny One' }, { value: 'huge', name: 'Huge One' }] }] } })
  if (method === 'session/prompt') {
    say({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'The speaker heard you' } } } })
    return say({ id, result: { stopReason: 'end_turn' } })
  }
  if (id !== undefined) say({ id, result: {} })
})`

test('an agent of the user’s own is added by its command, answers in a chat, and is removed', async () => {
  process.env.COSMO_AGENT_REGISTRY = 'http://127.0.0.1:1/none.json'
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs: { ...programs, speaker: SPEAKER } })
  const { page } = t
  await openAgents(t)
  await page.getByRole('button', { name: 'Add an agent…' }).click()
  await page.getByText('The registry did not answer').waitFor()
  await page.getByTestId('own-agent-name').fill('Speaker')
  await page.getByTestId('own-agent-command').fill('speaker --acp')
  await t.shot('agents-add-own')
  await page.keyboard.press('Enter')
  // Its page opens, and its models were asked for at once.
  await page.getByRole('heading', { name: 'Speaker' }).waitFor()
  await page.getByText('2 models').waitFor()
  await t.shot('agents-own')

  await page.getByRole('button', { name: 'New task with it' }).click()
  await page.getByTestId('brief').fill('Say something')
  await page.getByTestId('start').click()
  await page.getByText('The speaker heard you').first().waitFor()
  await t.shot('agents-own-chat')

  await openAgents(t)
  // The one used last is the default agent now, so its name stands in the picker as well.
  await page.getByRole('button', { name: /^Speaker .*signed in/ }).click()
  await page.getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByText('On this computer', { exact: true }).waitFor()
  await expect.poll(() => page.getByRole('button', { name: /^Speaker/ }).count()).toBe(0)
  expect(saved(t, 'own:speaker')).toBeUndefined()
  expect(t.errors).toEqual([])
})

test('an agent of the registry is found and added; what cannot be checked is only shown', async () => {
  const agents = [
    { id: 'packed', name: 'Packed', version: '0.3.1', description: 'An agent that comes as a package', license: 'Apache-2.0', distribution: { npx: { package: '@example/packed@0.3.1', args: ['--acp'] } } },
    { id: 'snake', name: 'Snake', version: '2.1.0', description: 'One whose runner is not here', license: 'MIT', distribution: { uvx: { package: 'snake' } } },
    { id: 'closed', name: 'Closed', version: '2.0.0', description: 'One that has no download', website: 'https://closed.example', distribution: {} }
  ]
  const server = http.createServer((_request, response) => response.end(JSON.stringify({ version: '1.0.0', agents })))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  process.env.COSMO_AGENT_REGISTRY = `http://127.0.0.1:${(server.address() as AddressInfo).port}/list.json`
  try {
    await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs: { ...programs, npx: SPEAKER } })
    const { page } = t
    await openAgents(t)
    await page.getByRole('button', { name: 'Add an agent…' }).click()
    await page.getByText('An agent that comes as a package').waitFor()
    await page.getByText('Needs uvx, which is not on this computer').waitFor()
    expect(await page.getByTestId('agent-add-closed').count()).toBe(0)
    await t.shot('agents-registry')
    await t.shotOther('agents-registry')
    await page.getByRole('textbox', { name: 'Search agents' }).fill('package')
    await expect.poll(() => page.getByText('One that has no download').count()).toBe(0)
    await page.getByTestId('agent-add-packed').click()
    await page.getByRole('button', { name: 'Added' }).click()
    await page.getByRole('heading', { name: 'Packed' }).waitFor()
    await page.getByText('2 models').waitFor()
    expect(saved(t, 'own:packed')).toMatchObject({ command: 'npx' })
    expect(t.errors).toEqual([])
  } finally {
    delete process.env.COSMO_AGENT_REGISTRY
    server.close()
  }
})
