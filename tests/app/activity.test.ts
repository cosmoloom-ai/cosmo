import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

/** Works a little, reports, and says so; a task with "broken" in it ends with an error. */
const AGENT = claude(`heard(async (text) => {
  if (text.includes('broken')) { say('I cannot find the module.'); console.error('\\nYou are not signed in.'); process.exit(3) }
  say('I will look at the cart first.')
  for (const file of ['src/cart.ts', 'src/cart.test.ts', 'src/total.ts']) used('Read', { file_path: file }, 'export {}')
  used('Bash', { command: 'npm test' }, '12 passed')
  say('Discount codes work at checkout. All 12 tests pass.')
  await endTurn()
})`)

const start = (t: TestApp, project: string, title: string, prompt: string): Promise<unknown> =>
  t.page.evaluate(([root, title, prompt]) => window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }]), [path.join(t.home, project), title, prompt] as const)

it('shows what agents did in every workspace, narrowed to what the user looks for, and leads to the session', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT } })
  const { page } = t
  await page.getByRole('radio', { name: 'Activity' }).click()
  await page.getByText('No activity yet').waitFor()
  await t.shot('activity-empty')
  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'payments'))
  await page.evaluate((root) => window.cosmo.call('workspaces.activate', [root]), path.join(t.home, 'shop'))
  await start(t, 'shop', 'Discount codes at checkout', 'Add coupon codes to the cart')
  await start(t, 'payments', 'Refunds in the webhook', 'The import is broken')
  await page.getByRole('radio', { name: 'Activity' }).click()
  const log = page.getByRole('group', { name: 'Activity' })
  await log.getByText('All 12 tests pass').waitFor({ timeout: 20_000 })
  await log.getByText('Failed · Claude Code exited with an error: You are not signed in.').waitFor({ timeout: 20_000 })
  // Tools used in a row are one line.
  await log.getByText(/^4 tools/).waitFor()
  await t.shot('activity')
  await t.shotOther('activity')

  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'Tools and edits' }).click()
  await expect.poll(() => log.getByText('All 12 tests pass').count()).toBe(0)
  await log.getByText(/^4 tools/).click()
  await page.getByRole('main').getByRole('heading', { name: 'Discount codes at checkout' }).waitFor()
  expect(t.errors).toEqual([])
})
