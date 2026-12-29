import path from 'node:path'
import { expect, test } from 'vitest'
import { claude } from './agents'
import { call } from './git_tools'
import { launch, MOD, type TestApp, toFront } from './harness'

/** Uses a good part of one processor, in waves, and some memory. */
const BUSY = `
const held = Buffer.alloc(180 << 20, 1)
let n = 0
setInterval(() => { const until = Date.now() + (Math.sin(n++ / 6) + 1) * 45; while (Date.now() < until) Math.sqrt(held[0]) }, 100)`
const AGENT = claude(`heard(async (text) => {
  say('On it.')
  if (text.includes('BUNDLE')) return void starts('bundler', [], { stdio: 'ignore' })
  await endTurn()
})`)

const start = (t: TestApp, project: string, title: string, prompt: string): Promise<string> => call(t, 'sessions.start', path.join(t.home, project), { title, prompt, placement: 'main' })
const openResources = async (t: TestApp): Promise<void> => {
  const { page } = t
  await toFront(t)
  await page.keyboard.press(`${MOD}+k`)
  await page.getByTestId('palette-search').fill('resources')
  await page.getByRole('option', { name: /^Resources/ }).first().click()
  await page.getByTestId('resources').waitFor()
}

test('shows what each agent and terminal takes, and ends what is not needed', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT, bundler: BUSY } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await openResources(t)
  // The first look at the programs of Windows takes a while: the window says that it looks.
  await page.getByText('Nothing runs').waitFor({ timeout: 20_000 })
  await t.shot('resources-empty')
  await page.keyboard.press('Escape')

  const root = path.join(t.home, 'shop')
  await call(t, 'workspaces.open', path.join(t.home, 'payments'))
  const busy = await start(t, 'shop', 'Bundle the shop for production', 'BUNDLE it')
  const idle = await start(t, 'shop', 'Discount codes at checkout', 'Add discount codes')
  const other = await start(t, 'payments', 'Webhook for refunds', 'Handle refund events')
  const terminal = await call<string>(t, 'terminals.open', root, { folder: root })
  await openResources(t)
  const row = (id: string) => page.getByTestId(`use-${id}`)
  await row(idle).getByRole('button', { name: 'Put to sleep' }).waitFor({ timeout: 20_000 })
  await page.waitForTimeout(process.env.COSMO_SHOTS ? 24_000 : 3_000)
  await row(idle).hover()
  await t.shot('resources-full')
  await page.getByRole('img', { name: /^Processor/ }).hover({ position: { x: 250, y: 20 } })
  await t.shot('resources-moment')
  await t.shotOther('resources-full')

  await row(idle).getByRole('button', { name: 'Put to sleep' }).click()
  await page.getByText('Discount codes at checkout sleeps').waitFor()
  await row(idle).waitFor({ state: 'detached' })

  await row(busy).getByRole('button', { name: 'Stop…' }).click()
  await t.shot('resources-ask')
  await page.keyboard.press('Escape')
  await row(busy).waitFor()
  await row(busy).getByRole('button', { name: 'Stop…' }).click()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await row(busy).waitFor({ state: 'detached' })

  await row(terminal).getByRole('button', { name: 'Close the terminal' }).click()
  await page.getByText('Terminal closed').waitFor()
  await row(terminal).waitFor({ state: 'detached' })

  await page.getByRole('button', { name: 'Put 1 idle agent to sleep' }).click()
  await page.getByText('1 agent put to sleep').waitFor()
  await row(other).waitFor({ state: 'detached' })

  await start(t, 'shop', 'One more', 'BUNDLE it')
  await page.getByText('One more').first().waitFor()
  await page.getByTestId('resources').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'End everything…' }).click()
  await t.shot('resources-end-all')
  await page.getByRole('button', { name: 'End everything', exact: true }).click()
  await page.getByText('Nothing runs').waitFor()
  expect(t.errors).toEqual([])
}, 90_000)
