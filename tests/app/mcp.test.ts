import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { CLAUDE, CODEX } from './stand_ins'

/** Answers the first thing an agent says; without its variable it ends with a reason. */
const SERVER = `
if (!process.env.API_TOKEN) { console.error('API_TOKEN is not set'); process.exit(1) }
process.stdin.on('data', (line) => console.log(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(line).id, result: { serverInfo: { name: 'tickets', version: '1.2' } } })))`
const programs = { claude: CLAUDE, codex: CODEX, 'tickets-server': SERVER }
const servers = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'config/mcp-servers.json'), 'utf8')).servers

async function openMcp({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-mcp').click()
}

test('a server is pasted, checked, given to some agents and removed', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openMcp(t)
  await page.getByText('No servers yet').waitFor()
  await t.shot('mcp-empty')
  await page.getByRole('button', { name: 'Add a server…' }).click()
  await page.getByTestId('mcp-paste').fill('{ not json')
  await page.getByRole('button', { name: 'Add', exact: true }).first().click()
  await page.getByRole('alert').waitFor()
  await t.shot('mcp-add')
  await page.getByTestId('mcp-paste').fill('API_TOKEN=secret-one tickets-server --all')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Check' }).click()
  await page.getByText('tickets 1.2 answers').waitFor()
  await t.shot('mcp-server')
  // The value never comes back to the window, nor into the file.
  expect(await page.content()).not.toContain('secret-one')
  expect(JSON.stringify(servers(t))).not.toContain('secret-one')

  await page.getByRole('switch', { name: 'Codex' }).click()
  await expect.poll(() => servers(t)[0].agents_off).toEqual(['codex'])
  await page.getByRole('switch', { name: 'shop' }).click()
  await expect.poll(() => servers(t)[0].workspaces.except.length).toBe(1)

  // An empty value keeps the saved one: it still answers.
  await page.getByTestId('mcp-name').fill('tickets')
  await page.getByTestId('mcp-line').fill("tickets-server --mine 'two words'")
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => servers(t)[0]).toMatchObject({ name: 'tickets', args: ['--mine', 'two words'], env_keys: ['API_TOKEN'] })
  await page.getByRole('button', { name: 'Save changes' }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Check' }).click()
  await page.getByText('tickets 1.2 answers').waitFor()
  await page.getByRole('button', { name: 'Remove API_TOKEN' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => servers(t)[0].env_keys).toBeUndefined()
  await page.getByRole('button', { name: 'Save changes' }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Check' }).click()
  await page.getByText('No answer: API_TOKEN is not set').waitFor()

  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Tickets/ }).waitFor()
  // Of the agents that are on this computer.
  await page.getByText('Claude Code · Not in every project').waitFor()
  await t.shot('mcp-list')
  await page.getByRole('button', { name: /^Tickets/ }).click()
  await page.getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('dialog', { name: 'Remove Tickets?' }).getByRole('button', { name: 'Remove' }).click()
  await page.getByText('No servers yet').waitFor()
  expect(servers(t)).toEqual([])
  expect(t.errors).toEqual([])
})

test('a server an agent has is moved to Cosmo; what the project has is only shown', async () => {
  const listener = http.createServer((_request, response) => void response.writeHead(401).end()).listen(0, '127.0.0.1')
  await new Promise((done) => listener.once('listening', done))
  const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`
  await using t = await launch({
    projects: { shop: { '.mcp.json': JSON.stringify({ mcpServers: { catalog: { command: 'node', args: ['catalog.js'] } } }) } }, config: { trust_workspaces: false, locale: 'tr', theme: 'light' }, programs, size: [1000, 680],
    // Before the app starts.
    prepare: (home) => fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ kept: 1, mcpServers: { wiki: { type: 'http', url } } }))
  })
  const { page } = t
  try {
    await openMcp(t)
    await page.getByText('node catalog.js').waitFor()
    await t.shot('mcp-small')
    await page.getByRole('button', { name: 'Taşı…' }).click()
    await t.shot('mcp-move')
    await page.getByRole('dialog', { name: "Wiki Cosmo'ya taşınsın mı?" }).getByRole('button', { name: 'Taşı' }).click()
    await expect.poll(() => servers(t)).toMatchObject([{ name: 'wiki', url }])
    const file = path.join(t.home, '.claude.json')
    // It leaves the agent's file only once Cosmo has it.
    await expect.poll(() => fs.readFileSync(file, 'utf8')).not.toContain('wiki')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ kept: 1 })
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toContain('wiki')
    await page.getByRole('button', { name: /^Wiki/ }).click()
    await page.getByRole('button', { name: 'Dene' }).click()
    await page.getByText('Orada ve oturum açılmasını istiyor.').waitFor()
    await t.shot('mcp-sign-in')
    expect(t.errors).toEqual([])
  } finally {
    listener.close()
  }
})
