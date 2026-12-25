import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { soon } from './menu_kit'

// Diagrams, screens and contracts that follow the code: turned on for one project in its settings, and what the user sees of it.

beforeEach(() => void (process.env.COSMO_UPDATE_QUIET_MS = '300'))
afterEach(() => void delete process.env.COSMO_UPDATE_QUIET_MS)

const CONTRACT = 'openapi: 3.1.0\ninfo: { title: Shop API, version: 1.0.0 }\npaths:\n  /orders:\n    get:\n      operationId: listOrders\n      responses: { "200": { description: ok } }\n'
const DIAGRAM = JSON.stringify({ version: 1, kind: 'uml-class', title: 'Order model', nodes: [{ id: 'Order', type: 'class', label: 'Order', position: { x: 60, y: 60 } }], edges: [] })
const ANSWER = `<<<<<<< contracts/shop.yaml
      operationId: listOrders
=======
      operationId: listOrders
      summary: Every order of the shop
>>>>>>>
<<<<<<< .cosmo/diagrams/orders.json
{"nodes":[{"id":"Refund","type":"class","label":"Refund"}],"edges":[{"source":"Order","target":"Refund","type":"association"}]}
>>>>>>>
`
/** Answers after a moment, and keeps what it was asked; not that Cosmo asks for its models too. */
const agent = claude(`
if (args.includes('-p') && !args.includes('stream-json')) {
  fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'asked.txt'), args.join(' ') + '\\n' + fs.readFileSync(0, 'utf8'))
  setTimeout(() => process.stdout.write(${JSON.stringify(ANSWER)}), 1500)
}`)
const shop = { trusted: true, projects: { shop: { 'src/orders.ts': 'export interface Order {\n  id: string\n}\n', 'contracts/shop.yaml': CONTRACT, '.cosmo/diagrams/orders.json': DIAGRAM } }, programs: { claude: agent } }

async function settings({ page }: TestApp): Promise<void> {
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-project').click()
}
const row = ({ page }: TestApp, name: string) => page.getByRole('switch', { name: new RegExp(`^Auto update ${name}`) })

it('is off at first, is turned on for this project, and then follows the code', async () => {
  await using t = await launch(shop)
  const { page, home } = t
  const file = (rel: string): string => path.join(home, 'shop', rel)
  await settings(t)
  for (const name of ['diagrams', 'screens', 'contracts']) expect(await row(t, name).getAttribute('aria-checked'), name).toBe('false')
  await row(t, 'diagrams').click()
  await row(t, 'contracts').click()
  await soon(() => row(t, 'contracts').getAttribute('aria-checked')).toBe('true')
  await page.getByRole('button', { name: 'Agent and model…' }).scrollIntoViewIfNeeded()
  await t.shot('updates-settings')
  await t.shotOther('updates-settings')
  await soon(() => Object.values(JSON.parse(fs.readFileSync(path.join(home, 'config/design-updates.json'), 'utf8')).projects))
    .toEqual([{ diagrams: true, screens: false, contracts: true }])
  // The one who writes, and its words, are behind the button.
  await page.getByRole('button', { name: 'Agent and model…' }).click()
  expect(await page.getByRole('option', { name: 'Diagrams, screens, contracts' }).getAttribute('aria-selected')).toBe('true')
  await t.shot('updates-recipe')
  await page.keyboard.press('Escape')
  await page.getByTestId('place-design').click()
  await page.getByRole('radio', { name: 'Contracts' }).or(page.getByRole('tab', { name: 'Contracts' })).first().click()
  await page.getByText('Shop API').first().waitFor()

  fs.writeFileSync(file('src/orders.ts'), "export interface Order {\n  id: string\n}\nexport class Refund {}\napp.get('/orders', listOrders)\n")
  await page.getByRole('status').filter({ hasText: 'Updating…' }).waitFor({ timeout: 10_000 })
  await t.shot('updates-running')
  await page.getByText('Cosmo updated this after the code changed.').waitFor({ timeout: 10_000 })
  expect(fs.readFileSync(file('contracts/shop.yaml'), 'utf8')).toContain('summary: Every order of the shop')
  await page.getByText('Every order of the shop').first().waitFor()
  await t.shot('updates-contract')
  await t.shotOther('updates-contract')
  const asked = fs.readFileSync(path.join(home, 'asked.txt'), 'utf8')
  expect(asked).toMatch(/--tools Read,Grep,Glob/)
  expect(asked).toContain('+export class Refund {}')

  // What it was before is one click away.
  await page.getByRole('status').filter({ hasText: 'Cosmo updated this' }).getByRole('button', { name: 'Undo' }).click()
  await soon(() => fs.readFileSync(file('contracts/shop.yaml'), 'utf8')).toBe(CONTRACT)
  await page.getByText('Cosmo updated this after the code changed.').waitFor({ state: 'detached' })

  await page.getByRole('radio', { name: 'Diagrams' }).or(page.getByRole('tab', { name: 'Diagrams' })).first().click()
  await soon(() => (JSON.parse(fs.readFileSync(file('.cosmo/diagrams/orders.json'), 'utf8')) as { nodes: { id: string }[] }).nodes.map(({ id }) => id)).toEqual(['Order', 'Refund'])
  await t.shot('updates-diagrams')
  expect(t.errors).toEqual([])
})

it.skipIf(process.platform === 'win32')('is turned on and off by a command too, which agents have as well', async () => {
  await using t = await launch(shop)
  const { page, home } = t
  await page.getByTestId('project').waitFor()
  const cosmo = (...args: string[]): Promise<string> => new Promise((done) => {
    execFile(path.join(home, 'config/bin/cosmo'), args, { cwd: path.join(home, 'shop'), env: { PATH: '/usr/bin:/bin', HOME: home, COSMO_HOME_DIR: home, COSMO_CONFIG_DIR: path.join(home, 'config') }, timeout: 20_000 }, (_error, out, err) => done((out || err).trim()))
  })
  expect(await cosmo('auto-update')).toBe('diagrams   off\nscreens    off\ncontracts  off')
  expect(await cosmo('auto-update', 'screens', 'on')).toBe('diagrams   off\nscreens    on\ncontracts  off')
  await settings(t)
  await soon(() => row(t, 'screens').getAttribute('aria-checked')).toBe('true')
  expect(await cosmo('auto-update', 'screens', 'off')).toContain('screens    off')
  await soon(() => row(t, 'screens').getAttribute('aria-checked')).toBe('false')
  expect(await cosmo('auto-update', 'colours', 'on')).toContain('use diagrams, screens, contracts')
})

it('cannot be turned on in a project the user does not trust, and says why', async () => {
  await using t = await launch({ ...shop, trusted: false })
  await t.page.getByRole('dialog', { name: 'Trust shop?' }).getByRole('button', { name: 'Not now' }).click()
  await settings(t)
  await t.page.getByText('Only in a project you trust, on this computer.').first().waitFor()
  expect(await row(t, 'contracts').isDisabled()).toBe(true)
})
